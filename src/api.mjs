// Client for the OpenBot Local scripts API (127.0.0.1) plus one proposed read route.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { automationDirectory } from "./config.mjs";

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
  constructor({ directory, env = process.env, platform = process.platform, fetchImpl = globalThis.fetch } = {}) {
    this.directory = directory || automationDirectory(env, platform);
    this.fetchImpl = fetchImpl;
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
      throw new ApiError(
        `OpenBot no está corriendo, o ningún agente tiene "Local scripts" activado (faltan archivos en ${this.directory}).`,
        { code: "unreachable" },
      );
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
          timedOut ? `OpenBot no respondió a tiempo (${method} ${path}).` : `OpenBot no responde en ${connection.url}.`,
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
        typeof data?.error === "string" ? data.error : `OpenBot respondió HTTP ${response.status} para ${method} ${path}.`;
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

  async sendMessage(agentId, text, clientMessageId) {
    return this.request("POST", `${agentPath(agentId)}/messages`, {
      body: { text, clientMessageId },
      timeoutMs: 30000,
    });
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

/**
 * Convert the proposed conversation payload into transcript rows.
 * Unknown fields are ignored; text is always shown as plain text.
 */
export function normalizeTranscript(payload, { agentName = "Agente" } = {}) {
  const messages = Array.isArray(payload?.messages) ? payload.messages : Array.isArray(payload) ? payload : [];
  const rows = [];
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const id = typeof message.id === "string" ? message.id : null;
    const text = typeof message.text === "string" ? message.text : "";
    if (!id || text.trim() === "") continue;
    const author = message.author;
    let role;
    let label;
    if (author === "user") {
      role = "user";
      label = "Tú";
    } else if (author === "assistant") {
      role = "assistant";
      label = agentName;
    } else if (author === "agent") {
      role = "assistant";
      label = "Otro agente";
    } else if (author === "system") {
      role = "system";
      label = "Sistema";
    } else {
      continue;
    }
    rows.push({
      id,
      role,
      label,
      text,
      createdAt: typeof message.createdAt === "string" ? message.createdAt : "",
      streaming: message.status === "streaming",
      failed: message.status === "failed" || message.status === "interrupted",
    });
  }
  return rows;
}
