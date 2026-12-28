// Remote backend for the terminal: the Team API through Signal and the
// encrypted team-relay-v1, with the same methods as the Local scripts API.
import { ApiError, agentPath } from "./api.mjs";
import {
  accountFetch,
  listRemoteHosts,
  readOrCreateRemoteIdentity,
  requireAccountToken,
  selectRemoteHost,
} from "./remote/account.mjs";
import { requestRelayGrant } from "./remote/signal.mjs";
import { TeamRelayClient, TeamSession } from "./remote/transport.mjs";
import { createTranslator, localeFromEnv } from "./i18n.mjs";

// Team protocol 10. An empty `absent` list makes the host treat the client as
// compatible with every baseline capability up to protocol 9, plus the v10
// capabilities listed here. The terminal only calls routes it understands.
export const REMOTE_CAPABILITIES = Object.freeze([
  "capability-baseline-v1",
  "pending-prompts-v1",
  "pending-approval-v1",
]);

function rpcError(method, path, status, body, t) {
  let message = t("api.httpError", { status, method, path });
  if (typeof body?.error === "string") message = body.error;
  else if (body?.error && typeof body.error === "object") {
    message = body.error.message || body.error.code || message;
  } else if (typeof body?.message === "string") message = body.message;
  return new ApiError(message, {
    status,
    code: status === 401 || status === 403 ? "unreachable" : "http",
    stale: status === 401 || status === 403,
  });
}

export class RemoteOpenBotApi {
  constructor({ session, signalSocket = null, endSession = async () => {}, debug = () => {}, t } = {}) {
    this.session = session;
    this.signalSocket = signalSocket;
    this.endSession = endSession;
    this.debug = debug;
    this.t = t ?? createTranslator(localeFromEnv());
    this.connection = null;
    this.supportsDelivery = false;
    this.server = null;
    this.#closed = false;
    this.#snapshot = null;
    this.#snapshotAt = 0;
    this.#snapshotPromise = null;
    this.#snapshotFailedAt = 0;
  }

  #closed;
  #snapshot;
  #snapshotAt;
  #snapshotPromise;
  #snapshotFailedAt;

  async #rpc(method, path, { body = null, timeoutMs = 30_000, ...options } = {}) {
    let response;
    try {
      response = await this.session.request(method, path, body, timeoutMs, options);
    } catch (error) {
      throw new ApiError(error instanceof Error ? error.message : String(error), {
        code: error?.code ?? "remote",
        status: error?.status ?? 0,
      });
    }
    const status = response?.status;
    if (typeof status !== "number") {
      throw new ApiError(this.t("remote.invalidResponse", { method, path }), {
        code: "protocol",
      });
    }
    if (status >= 200 && status < 300) return response.body;
    throw rpcError(method, path, status, response.body, this.t);
  }

  async #latestSnapshot({ maxAgeMs = 750, timeoutMs = 8_000 } = {}) {
    const now = Date.now();
    if (this.#snapshot && now - this.#snapshotAt < maxAgeMs) return this.#snapshot;
    if (this.#snapshotFailedAt && now - this.#snapshotFailedAt < 2_000) return null;
    if (!this.#snapshotPromise) {
      this.#snapshotPromise = this.session
        .requestRuntimeSnapshot(timeoutMs)
        .then((snapshot) => {
          this.#snapshot = snapshot;
          this.#snapshotAt = Date.now();
          this.#snapshotFailedAt = 0;
          return snapshot;
        })
        .catch((error) => {
          this.#snapshotFailedAt = Date.now();
          this.debug(`remote: runtime snapshot failed: ${error instanceof Error ? error.message : String(error)}`);
          // Keep showing the last known state while the next refresh retries.
          return this.#snapshot;
        })
        .finally(() => {
          this.#snapshotPromise = null;
        });
    }
    return this.#snapshotPromise;
  }

  async listAgents() {
    const body = await this.#rpc("GET", "/v1/agents");
    const agents = Array.isArray(body) ? body : Array.isArray(body?.agents) ? body.agents : [];
    const snapshot = await this.#latestSnapshot();
    if (!snapshot) return agents;
    const working = new Set(
      (Array.isArray(snapshot.activeTurns) ? snapshot.activeTurns : [])
        .map((turn) => turn?.agentId)
        .filter(Boolean),
    );
    const blocked = new Set();
    for (const key of ["pendingPrompts", "pendingApprovals", "pendingBrowserTakeovers"]) {
      for (const item of Array.isArray(snapshot[key]) ? snapshot[key] : []) {
        if (item?.agentId) blocked.add(item.agentId);
      }
    }
    return agents.map((agent) => ({
      ...agent,
      status: working.has(agent.id) ? "working" : blocked.has(agent.id) ? "needs-person" : "ready",
    }));
  }

  async getPending(agentId) {
    const snapshot = await this.#latestSnapshot();
    if (snapshot) return this.#pendingFromSnapshot(snapshot, agentId);
    // Fallback for a host that did not send a runtime snapshot. Approvals
    // need a request id, so only prompts can be listed through HTTP.
    try {
      const body = await this.#rpc("POST", "/v1/agent-prompts/list", { body: {} });
      return {
        prompts: (Array.isArray(body?.prompts) ? body.prompts : []).filter((prompt) => prompt.agentId === agentId),
        approvals: [],
        browserTakeovers: [],
      };
    } catch {
      return { prompts: [], approvals: [], browserTakeovers: [] };
    }
  }

  #pendingFromSnapshot(snapshot, agentId) {
    const filter = (key) =>
      (Array.isArray(snapshot[key]) ? snapshot[key] : []).filter((item) => item?.agentId === agentId);
    return {
      prompts: filter("pendingPrompts"),
      approvals: filter("pendingApprovals"),
      browserTakeovers: filter("pendingBrowserTakeovers"),
    };
  }

  async getConversation(agentId, { limit = 200 } = {}) {
    const requested = Math.max(1, Math.min(500, Number(limit) || 200));
    let response;
    try {
      response = await this.#rpc(
        "GET",
        `${agentPath(agentId)}/conversation-page?limit=${Math.min(100, requested)}`,
        { timeoutMs: 15_000 },
      );
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 405 || error.status === 501)) return null;
      throw error;
    }
    if (!response || !Array.isArray(response.messages)) return null;
    if (requested <= response.messages.length || !response.pageInfo?.hasOlder || !response.pageInfo?.olderCursor) {
      return response;
    }
    const pages = [response];
    let total = response.messages.length;
    let cursor = response.pageInfo.olderCursor;
    for (let round = 0; round < 4 && total < requested && cursor; round += 1) {
      const pageLimit = Math.min(100, requested - total);
      let older;
      try {
        older = await this.#rpc(
          "GET",
          `${agentPath(agentId)}/conversation-page?limit=${pageLimit}&before=${encodeURIComponent(cursor)}`,
          { timeoutMs: 15_000 },
        );
      } catch {
        break;
      }
      if (!older || !Array.isArray(older.messages) || older.messages.length === 0) break;
      pages.unshift(older);
      total += older.messages.length;
      cursor = older.pageInfo?.hasOlder ? older.pageInfo.olderCursor : null;
    }
    const seen = new Set();
    const messages = [];
    for (const page of pages) {
      for (const message of page.messages) {
        const key = message?.id ?? JSON.stringify(message);
        if (seen.has(key)) continue;
        seen.add(key);
        messages.push(message);
      }
    }
    return { ...response, messages };
  }

  async sendMessage(agentId, text, clientMessageId, { attachmentDraftIds } = {}) {
    const body = { text };
    if (Array.isArray(attachmentDraftIds) && attachmentDraftIds.length > 0) body.attachmentDraftIds = attachmentDraftIds;
    const receipt = await this.#rpc("POST", `${agentPath(agentId)}/messages`, {
      body,
      timeoutMs: 30_000,
    });
    const deliveries = Array.isArray(receipt?.deliveries)
      ? receipt.deliveries.map((delivery) => ({
          ...delivery,
          recipientAgentId: delivery.recipientAgentId ?? delivery.recipientBotId,
        }))
      : [];
    return { ...receipt, deliveries };
  }

  async uploadAttachment({ name, mimeType = "application/octet-stream", bytes }) {
    if (!this.session || typeof this.session.uploadFile !== "function") {
      throw new ApiError(this.t("api.attachmentsUnsupported"), { status: 400, code: "unsupported" });
    }
    let transferId;
    try {
      transferId = await this.session.uploadFile({ name, mimeType, bytes });
    } catch (error) {
      throw new ApiError(error instanceof Error ? error.message : String(error), {
        code: error?.code ?? "remote",
      });
    }
    const query = `?name=${encodeURIComponent(name)}&mime=${encodeURIComponent(mimeType)}`;
    const attachment = await this.#rpc("POST", `/v1/attachments${query}`, {
      bodyTransferId: transferId,
      contentType: mimeType,
      timeoutMs: 60_000,
    });
    if (!attachment || typeof attachment.id !== "string" || !attachment.id) {
      throw new ApiError(this.t("api.remoteAttachmentInvalid"), { code: "protocol" });
    }
    return attachment;
  }

  async getDelivery() {
    throw new ApiError(this.t("remote.deliveryUnsupported"), {
      status: 404,
      code: "unsupported",
    });
  }

  async answerPrompt(agentId, requestId, answers) {
    return this.#rpc("POST", "/v1/prompts/respond", {
      body: { requestId, answers },
      timeoutMs: 30_000,
    });
  }

  async respondApproval(agentId, requestId, decision) {
    return this.#rpc("POST", "/v1/approvals/respond", {
      body: { requestId, decision },
      timeoutMs: 30_000,
    });
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.session.close();
    } catch {
      // ignore
    }
    try {
      this.signalSocket?.close();
    } catch {
      // ignore
    }
    try {
      await this.endSession();
    } catch (error) {
      this.debug(`remote: end session failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

export async function connectRemoteApi({
  serverRef,
  env = process.env,
  platform = process.platform,
  fetchImpl = globalThis.fetch,
  debug = () => {},
  t: providedT,
} = {}) {
  const t = providedT ?? createTranslator(localeFromEnv(env));
  const options = { env, platform, fetchImpl, t };
  const token = await requireAccountToken(options);
  const hosts = await listRemoteHosts(options);
  const host = selectRemoteHost(hosts, serverRef, t);
  const identity = await readOrCreateRemoteIdentity({ env, platform, t });
  debug(`remote: server ${host.name} (${host.hostId})`);
  const started = await accountFetch("/v2/remote/sessions/", {
    ...options,
    token,
    method: "POST",
    body: { hostId: host.hostId, clientPublicKey: identity.publicKeyPem },
  });
  const sessionId = started?.sessionId;
  if (typeof sessionId !== "string") {
    const error = new Error(t("remote.invalidSession"));
    error.code = "session_failed";
    throw error;
  }
  let signalTicket = started.sessionTicket;
  if (!signalTicket) {
    signalTicket = await accountFetch(`/v2/remote/sessions/${encodeURIComponent(sessionId)}/ticket`, {
      ...options,
      token,
      method: "POST",
      body: { clientPublicKey: identity.publicKeyPem },
    });
  }
  if (!signalTicket || typeof signalTicket.ticket !== "string" || typeof signalTicket.signalUrl !== "string") {
    await accountFetch(`/v2/remote/sessions/${encodeURIComponent(sessionId)}/end`, {
      ...options,
      token,
      method: "POST",
    }).catch(() => {});
    throw new Error(t("remote.invalidTicket"));
  }

  let signalSocket = null;
  let relay = null;
  let session = null;
  try {
    const grant = await requestRelayGrant({
      signalUrl: signalTicket.signalUrl,
      ticket: signalTicket.ticket,
      debug,
      t,
    });
    signalSocket = grant.socket;
    relay = new TeamRelayClient({
      signalUrl: signalTicket.signalUrl,
      connectionId: grant.connectionId,
      grant: grant.grant,
      debug,
    });
    session = new TeamSession({
      relay,
      hostId: host.hostId,
      sessionId,
      ticket: signalTicket.ticket,
      hostPublicKey: host.devicePublicKey,
      identity,
      capabilities: REMOTE_CAPABILITIES,
      absent: [],
      debug,
    });
    await relay.connect();
    await session.authenticate();
    debug("remote: relay and Team API authentication ready");
    const api = new RemoteOpenBotApi({
      session,
      signalSocket,
      debug,
      t,
      endSession: () =>
        accountFetch(`/v2/remote/sessions/${encodeURIComponent(sessionId)}/end`, {
          ...options,
          token,
          method: "POST",
        }),
    });
    api.connection = { ok: true, error: null };
    api.server = host;
    return api;
  } catch (error) {
    try {
      session?.close();
    } catch {
      // ignore
    }
    try {
      signalSocket?.close();
    } catch {
      // ignore
    }
    try {
      await accountFetch(`/v2/remote/sessions/${encodeURIComponent(sessionId)}/end`, {
        ...options,
        token,
        method: "POST",
      });
    } catch {
      // ignore cleanup failure; the original error matters more
    }
    throw error;
  }
}
