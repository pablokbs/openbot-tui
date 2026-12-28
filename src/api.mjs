// Client for the OpenBot Local scripts API (127.0.0.1) plus one proposed read route.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { automationDirectory } from "./config.mjs";
import { createTranslator, localeFromEnv, resolveLocale } from "./i18n.mjs";

export class ApiError extends Error {
  constructor(message, { status = 0, code = "http", stale = false } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.stale = stale;
  }
}

export function agentPath(agentId) {
  return `/v1/agents/${encodeURIComponent(agentId)}`;
}

export class OpenBotApi {
  constructor({ directory, env = process.env, platform = process.platform, fetchImpl = globalThis.fetch, t } = {}) {
    this.directory = directory || automationDirectory(env, platform);
    this.fetchImpl = fetchImpl;
    this.t = t ?? createTranslator(localeFromEnv(env));
    this.connection = null;
    this.supportsDelivery = true;
  }

  async readConnection() {
    try {
      const [url, token] = await Promise.all([
        readFile(join(this.directory, "url"), "utf8"),
        readFile(join(this.directory, "token"), "utf8"),
      ]);
      const connection = { url: url.trim().replace(/\/+$/u, ""), token: token.trim() };
      if (!connection.url || !connection.token) throw new Error("archivos vacíos");
      this.connection = connection;
      return connection;
    } catch {
      this.connection = null;
      throw new ApiError(this.t("api.notRunning", { directory: this.directory }), { code: "unreachable" });
    }
  }

  async request(method, path, { body, timeoutMs = 15000 } = {}) {
    let refreshed = false;
    for (;;) {
      const connection = this.connection ?? (await this.readConnection());
      const headers = { Authorization: `Bearer ${connection.token}`, Accept: "application/json" };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      let response;
      try {
        response = await this.fetchImpl(`${connection.url}${path}`, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        if (!refreshed) {
          refreshed = true;
          const next = await this.readConnection().catch(() => null);
          if (next && (next.url !== connection.url || next.token !== connection.token)) continue;
        }
        const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
        throw new ApiError(
          timedOut
            ? this.t("api.timeout", { method, path })
            : this.t("api.unreachable", { url: connection.url }),
          { code: "unreachable", stale: true },
        );
      }
      let data = null;
      try {
        const text = await response.text();
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      if (response.ok) return data;
      if (response.status === 401 && !refreshed) {
        refreshed = true;
        const next = await this.readConnection().catch(() => null);
        if (next && (next.url !== connection.url || next.token !== connection.token)) continue;
      }
      const message =
        typeof data?.error === "string"
          ? data.error
          : this.t("api.httpError", { status: response.status, method, path });
      throw new ApiError(message, {
        status: response.status,
        code: response.status === 401 || response.status === 403 ? "unreachable" : "http",
        stale: response.status === 401 || response.status === 403,
      });
    }
  }

  async listAgents() {
    const agents = await this.request("GET", "/v1/agents");
    return Array.isArray(agents) ? agents : [];
  }

  async getPending(agentId) {
    const pending = await this.request("GET", `${agentPath(agentId)}/pending`);
    return {
      prompts: Array.isArray(pending?.prompts) ? pending.prompts : [],
      approvals: Array.isArray(pending?.approvals) ? pending.approvals : [],
      browserTakeovers: Array.isArray(pending?.browserTakeovers) ? pending.browserTakeovers : [],
    };
  }

  /** The local automation API has no agent waits route. */
  async getAgentWaits(_agentId) {
    return { waits: [], supported: false };
  }

  /**
   * Proposed route: GET /v1/agents/:id/conversation?limit=N
   * Returns the raw payload, or null when the host does not serve the route.
   */
  async getConversation(agentId, { limit = 200 } = {}) {
    try {
      return await this.request("GET", `${agentPath(agentId)}/conversation?limit=${encodeURIComponent(limit)}`, {
        timeoutMs: 10000,
      });
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 405 || error.status === 501)) return null;
      throw error;
    }
  }

  async sendMessage(agentId, text, clientMessageId, { attachmentDraftIds } = {}) {
    const body = { text, clientMessageId };
    if (Array.isArray(attachmentDraftIds) && attachmentDraftIds.length > 0) body.attachmentDraftIds = attachmentDraftIds;
    return this.request("POST", `${agentPath(agentId)}/messages`, {
      body,
      timeoutMs: 30000,
    });
  }

  async uploadAttachment() {
    throw new ApiError(this.t("api.attachmentsUnsupported"), { status: 400, code: "unsupported" });
  }

  async getDelivery(agentId, deliveryId) {
    return this.request("GET", `${agentPath(agentId)}/deliveries/${encodeURIComponent(deliveryId)}`, {
      timeoutMs: 10000,
    });
  }

  async answerPrompt(agentId, requestId, answers) {
    return this.request("POST", `${agentPath(agentId)}/prompts/${encodeURIComponent(requestId)}/answer`, {
      body: { answers },
      timeoutMs: 30000,
    });
  }

  async respondApproval(agentId, requestId, decision) {
    return this.request("POST", `${agentPath(agentId)}/approvals/${encodeURIComponent(requestId)}/respond`, {
      body: { decision },
      timeoutMs: 30000,
    });
  }
}

export function findAgent(agents, reference) {
  if (!reference) return null;
  const text = String(reference).trim();
  const exactId = agents.find((agent) => agent.id === text);
  if (exactId) return exactId;
  const lower = text.toLocaleLowerCase();
  const named = agents.filter((agent) => agent.name.trim().toLocaleLowerCase() === lower);
  return named.length === 1 ? named[0] : null;
}

function normalizeAttachments(value) {
  if (!Array.isArray(value)) return [];
  const attachments = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.id !== "string" || !item.id) continue;
    const name = typeof item.name === "string" && item.name ? item.name : item.id;
    attachments.push({
      id: item.id,
      name,
      mimeType: typeof item.mimeType === "string" ? item.mimeType : "",
      size: Number.isFinite(item.size) ? item.size : 0,
      kind: item.kind === "image" ? "image" : "file",
    });
  }
  return attachments;
}

/**
 * Convert the conversation payload into transcript rows.
 * Assistant commentary items are folded per turn into a single thinking row,
 * like the desktop app does. Unknown fields are ignored; text is plain text.
 */
export function normalizeTranscript(payload, { agentName, locale, t } = {}) {
  const tr = t ?? createTranslator(resolveLocale(locale, localeFromEnv()));
  const label = agentName || tr("common.agent");
  const messages = Array.isArray(payload?.messages) ? payload.messages : Array.isArray(payload) ? payload : [];
  const rows = [];
  const thinkingByTurn = new Map();
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    if (message.delivery?.status === "queued" || message.delivery?.status === "cancelled") continue;
    if (message.itemType === "agent_welcome" || message.itemType === "channel_resume") continue;
    const id = typeof message.id === "string" ? message.id : null;
    if (!id) continue;
    const text = typeof message.text === "string" ? message.text : "";
    const attachments = normalizeAttachments(message.attachments);
    if (text.trim() === "" && attachments.length === 0) continue;
    const author = message.author;
    let role;
    let messageLabel;
    if (author === "user") {
      role = "user";
      messageLabel = tr("common.you");
    } else if (author === "assistant") {
      role = "assistant";
      messageLabel = label;
    } else if (author === "agent") {
      role = "assistant";
      messageLabel = tr("common.otherAgent");
    } else if (author === "system") {
      role = "system";
      messageLabel = tr("common.system");
    } else {
      continue;
    }
    const createdAt = typeof message.createdAt === "string" ? message.createdAt : "";
    const streaming = message.status === "streaming";
    const failed = message.status === "failed" || message.status === "interrupted";

    if (role === "assistant" && message.itemType === "commentary") {
      const key = typeof message.turnId === "string" && message.turnId ? message.turnId : id;
      const existing = thinkingByTurn.get(key);
      if (existing) {
        if (text.trim() !== "") {
          existing.items.push(text);
          existing.itemIds.push(id);
        }
        existing.streaming = existing.streaming || streaming;
        existing.failed = existing.failed || failed;
        continue;
      }
      if (text.trim() === "") continue;
      const thinking = {
        id: `thinking:${key}`,
        kind: "thinking",
        role: "assistant",
        label,
        text: "",
        items: [text],
        itemIds: [id],
        createdAt,
        streaming,
        failed,
      };
      thinkingByTurn.set(key, thinking);
      rows.push(thinking);
      continue;
    }

    const row = {
      id,
      role,
      label: messageLabel,
      text,
      createdAt,
      streaming,
      failed,
    };
    if (attachments.length > 0) row.attachments = attachments;
    rows.push(row);
  }
  for (const row of thinkingByTurn.values()) {
    row.text = row.items.filter((item) => item.trim() !== "").join("\n");
  }
  return rows;
}
