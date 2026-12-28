// Small in-process fake of the OpenBot Local scripts API for tests and demos.
import { createServer } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenBotApi } from "../src/api.mjs";

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function makeAgent(overrides = {}) {
  const id = overrides.id ?? "agent-00000000-0000-4000-8000-000000000001";
  return {
    id,
    name: overrides.name ?? "Ada",
    status: overrides.status ?? "ready",
    turnStartedAt: overrides.turnStartedAt ?? null,
    queuedMessages: overrides.queuedMessages ?? 0,
    pending: overrides.pending ?? { prompts: [], approvals: [], browserTakeovers: [] },
    messages: overrides.messages ?? [],
    deliveries: overrides.deliveries ?? [],
    ...overrides,
  };
}

export class FakeOpenBot {
  constructor({ conversation = true, token = "test-token" } = {}) {
    this.agents = new Map();
    this.requests = [];
    this.conversationEnabled = conversation;
    this.token = token;
    this.server = null;
    this.port = 0;
    this.directory = null;
    this.counters = { message: 0, delivery: 0, request: 0 };
    this.failAgents = false;
    this.delayAgentsMs = 0;
    this.onMessage = null;
    this.promptAnswerFailures = 0;
    this.approvalFailures = 0;
  }

  addAgent(agent) {
    const full = makeAgent(agent);
    this.agents.set(full.id, full);
    return full;
  }

  agent(id) {
    return this.agents.get(id);
  }

  /** An API client that talks to this fake server. */
  api() {
    return new OpenBotApi({ directory: this.directory, fetchImpl: this.fetchImpl });
  }

  publicAgent(agent) {
    return {
      id: agent.id,
      name: agent.name,
      status: agent.status,
      turnStartedAt: agent.turnStartedAt,
      queuedMessages: agent.queuedMessages,
      routines: agent.routines ?? [],
    };
  }

  queuePrompt(agentId, prompt) {
    const agent = this.agent(agentId);
    agent.pending.prompts.push({ requiresOpenBot: false, ...prompt });
    if (!prompt.detached) agent.status = "needs-person";
  }

  queueApproval(agentId, approval) {
    const agent = this.agent(agentId);
    agent.pending.approvals.push(approval);
    agent.status = "needs-person";
  }

  startConversationMessage(agentId, message) {
    this.agent(agentId).messages.push({
      id: message.id ?? `server-${++this.counters.message}`,
      turnId: "turn-1",
      author: message.author ?? "assistant",
      text: message.text,
      createdAt: message.createdAt ?? new Date().toISOString(),
      status: message.status ?? "completed",
      itemType: "text",
    });
  }

  async start() {
    this.server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      let body = null;
      const raw = Buffer.concat(chunks).toString("utf8");
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          this.send(res, 400, { error: "invalid json" });
          return;
        }
      }
      const url = new URL(req.url, "http://127.0.0.1");
      const record = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body };
      this.requests.push(record);
      if (req.headers.authorization !== `Bearer ${this.token}`) {
        this.send(res, 401, { error: "unauthorized" });
        return;
      }
      try {
        await this.route(req.method, url, body, res);
      } catch (error) {
        this.send(res, 500, { error: String(error?.message ?? error) });
      }
    });
    await new Promise((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = this.server.address().port;
    this.directory = await mkdtemp(join(tmpdir(), "openbot-terminal-test-"));
    await writeFile(join(this.directory, "url"), `http://127.0.0.1:${this.port}\n`);
    await writeFile(join(this.directory, "token"), `${this.token}\n`);
    return this;
  }

  send(res, status, value) {
    const text = JSON.stringify(value);
    res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
    res.end(text);
  }

  async route(method, url, body, res) {
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (parts[0] !== "v1") return this.send(res, 404, { error: "not found" });
    if (parts[1] === "agents" && parts.length === 2 && method === "GET") {
      if (this.delayAgentsMs) await new Promise((resolve) => setTimeout(resolve, this.delayAgentsMs));
      if (this.failAgents) return this.send(res, 500, { error: "agents unavailable" });
      return this.send(res, 200, [...this.agents.values()].map((agent) => this.publicAgent(agent)));
    }
    if (parts[1] !== "agents" || parts.length < 3) return this.send(res, 404, { error: "not found" });
    const agent = this.agent(parts[2]);
    if (!agent) return this.send(res, 404, { error: "agent not found" });
    const resource = parts[3];
    if (resource === "pending" && parts.length === 4 && method === "GET") {
      return this.send(res, 200, clone(agent.pending));
    }
    if (resource === "conversation" && parts.length === 4 && method === "GET") {
      if (!this.conversationEnabled) return this.send(res, 404, { error: "not found" });
      const limit = Number(url.searchParams.get("limit") ?? 200);
      const messages = agent.messages.slice(-Math.max(1, limit));
      return this.send(res, 200, { messages: clone(messages), cursor: null, hasMore: false });
    }
    if (resource === "messages" && parts.length === 4 && method === "POST") {
      if (!body || typeof body.text !== "string" || !body.text.trim()) {
        return this.send(res, 400, { error: "text is required" });
      }
      if (this.onMessage) {
        const handled = await this.onMessage(agent, body);
        if (handled) return this.send(res, handled.status ?? 202, handled.body);
      }
      const messageId = `message-${++this.counters.message}`;
      const deliveryId = `delivery-${++this.counters.delivery}`;
      agent.messages.push({
        id: `user-${messageId}`,
        turnId: `turn-${messageId}`,
        author: "user",
        text: body.text,
        createdAt: new Date().toISOString(),
        status: "completed",
        itemType: "text",
      });
      agent.deliveries.push({ id: deliveryId, status: "running", answer: null, error: null, turnId: `turn-${messageId}` });
      agent.status = "working";
      agent.turnStartedAt = new Date().toISOString();
      return this.send(res, 202, {
        messageId,
        deliveries: [{ id: deliveryId, recipientAgentId: agent.id, status: "queued", position: null }],
      });
    }
    if (resource === "deliveries" && parts.length === 5 && method === "GET") {
      const delivery = agent.deliveries.find((item) => item.id === parts[4]);
      if (!delivery) return this.send(res, 404, { error: "delivery not found" });
      return this.send(res, 200, clone(delivery));
    }
    if (resource === "prompts" && parts.length === 6 && parts[5] === "answer" && method === "POST") {
      const requestId = parts[4];
      const index = agent.pending.prompts.findIndex((item) => item.requestId === requestId);
      if (index < 0) return this.send(res, 409, { error: "request expired" });
      if (!body || typeof body.answers !== "object" || body.answers === null) {
        return this.send(res, 400, { error: "answers is required" });
      }
      if (this.promptAnswerFailures > 0) {
        this.promptAnswerFailures -= 1;
        return this.send(res, 500, { error: "prompt answer failed" });
      }
      const wasDetached = Boolean(agent.pending.prompts[index].detached);
      agent.pending.prompts.splice(index, 1);
      agent.answers = [...(agent.answers ?? []), { requestId, answers: body.answers }];
      const stillBlocked = agent.pending.prompts.some((item) => !item.detached) || agent.pending.approvals.length > 0;
      if (!wasDetached && !stillBlocked) {
        agent.status = "working";
      }
      return this.send(res, 200, { ok: true });
    }
    if (resource === "approvals" && parts.length === 6 && parts[5] === "respond" && method === "POST") {
      const requestId = parts[4];
      const index = agent.pending.approvals.findIndex((item) => item.requestId === requestId);
      if (index < 0) return this.send(res, 409, { error: "request expired" });
      if (!body || !["accept", "decline"].includes(body.decision)) {
        return this.send(res, 400, { error: "decision must be accept or decline" });
      }
      if (this.approvalFailures > 0) {
        this.approvalFailures -= 1;
        return this.send(res, 500, { error: "approval failed" });
      }
      agent.pending.approvals.splice(index, 1);
      agent.decisions = [...(agent.decisions ?? []), { requestId, decision: body.decision }];
      agent.status = "working";
      agent.turnStartedAt = new Date().toISOString();
      return this.send(res, 200, { ok: true });
    }
    return this.send(res, 404, { error: "not found" });
  }

  requestsTo(method, pattern) {
    return this.requests.filter((item) => item.method === method && pattern.test(item.path));
  }

  async stop() {
    if (this.server) {
      await new Promise((resolve) => this.server.close(resolve));
      this.server = null;
    }
    if (this.directory) {
      await rm(this.directory, { recursive: true, force: true });
      this.directory = null;
    }
  }
}

export async function startFakeOpenBot(options) {
  return new FakeOpenBot(options).start();
}
