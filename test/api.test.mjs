import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError, OpenBotApi, agentPath, findAgent, normalizeTranscript } from "../src/api.mjs";
import { startFakeOpenBot } from "./fake-openbot.mjs";

test("agentPath encodes the agent id", () => {
  assert.equal(agentPath("agent-1"), "/v1/agents/agent-1");
  assert.equal(agentPath("a/b c"), "/v1/agents/a%2Fb%20c");
});

test("findAgent matches exact id or unique name ignoring case", () => {
  const agents = [
    { id: "agent-1", name: "Ada" },
    { id: "agent-2", name: "Rex" },
    { id: "agent-3", name: "Rex" },
  ];
  assert.equal(findAgent(agents, "agent-2").id, "agent-2");
  assert.equal(findAgent(agents, "ada").id, "agent-1");
  assert.equal(findAgent(agents, "  ADA ").id, "agent-1");
  assert.equal(findAgent(agents, "rex"), null);
  assert.equal(findAgent(agents, "nobody"), null);
  assert.equal(findAgent(agents, ""), null);
});

test("normalizeTranscript maps authors and skips unusable rows", () => {
  const payload = {
    messages: [
      { id: "m1", author: "user", text: "hola", createdAt: "2026-01-01T00:00:00Z", status: "completed" },
      { id: "m2", author: "assistant", text: "respuesta\nen dos líneas", createdAt: "2026-01-01T00:00:01Z", status: "streaming" },
      { id: "m3", author: "agent", text: "de otro agente", status: "failed" },
      { id: "m4", author: "system", text: "nota", status: "interrupted" },
      { id: "m5", author: "tool", text: "ignorado" },
      { id: "m6", author: "assistant", text: "   " },
      { author: "assistant", text: "sin id" },
      { id: "m7", author: "assistant", text: 42 },
      null,
      "texto",
    ],
  };
  const rows = normalizeTranscript(payload, { agentName: "Ada" });
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], {
    id: "m1",
    role: "user",
    label: "You",
    text: "hola",
    createdAt: "2026-01-01T00:00:00Z",
    streaming: false,
    failed: false,
  });
  assert.equal(rows[1].label, "Ada");
  assert.equal(rows[1].role, "assistant");
  assert.equal(rows[1].streaming, true);
  assert.equal(rows[1].createdAt, "2026-01-01T00:00:01Z");
  assert.equal(rows[2].label, "Another agent");
  assert.equal(rows[2].failed, true);
  assert.equal(rows[3].label, "System");
  assert.equal(rows[3].failed, true);
  assert.equal(rows[3].createdAt, "");
  assert.deepEqual(normalizeTranscript([{ id: "x", author: "assistant", text: "hola" }]), [
    { id: "x", role: "assistant", label: "Agent", text: "hola", createdAt: "", streaming: false, failed: false },
  ]);
  assert.deepEqual(normalizeTranscript(null), []);
  assert.deepEqual(normalizeTranscript({ messages: "no" }), []);
});

test("OpenBotApi talks to the fake server for agents, pending and receipts", async (t) => {
  const fake = await startFakeOpenBot({ conversation: true });
  t.after(() => fake.stop());
  const agent = fake.addAgent({ id: "agent-1", name: "Ada", status: "needs-person" });
  fake.queueApproval(agent.id, { requestId: "req-1", agentId: agent.id, kind: "command", command: "npm test" });
  const api = new OpenBotApi({ directory: fake.directory });

  const agents = await api.listAgents();
  assert.equal(agents.length, 1);
  assert.deepEqual(agents[0], {
    id: "agent-1",
    name: "Ada",
    status: "needs-person",
    turnStartedAt: null,
    queuedMessages: 0,
    routines: [],
  });
  const pending = await api.getPending(agent.id);
  assert.equal(pending.approvals.length, 1);
  assert.deepEqual(pending.prompts, []);
  assert.deepEqual(pending.browserTakeovers, []);
  assert.equal(fake.requests[0].path, "/v1/agents");

  fake.startConversationMessage(agent.id, { id: "m1", author: "assistant", text: "Listo" });
  const conversation = await api.getConversation(agent.id, { limit: 50 });
  assert.equal(conversation.messages.length, 1);
  assert.equal(fake.requests.at(-1).path, "/v1/agents/agent-1/conversation");
  assert.equal(fake.requests.at(-1).query.limit, "50");

  const receipt = await api.sendMessage(agent.id, "Hola", "client-1");
  assert.equal(receipt.messageId, "message-1");
  assert.equal(receipt.deliveries[0].recipientAgentId, agent.id);
  assert.equal(fake.requests.at(-1).body.clientMessageId, "client-1");
  assert.equal(fake.requests.at(-1).body.text, "Hola");
  const delivery = await api.getDelivery(agent.id, receipt.deliveries[0].id);
  assert.equal(delivery.status, "running");

  const answered = await api.respondApproval(agent.id, "req-1", "accept");
  assert.deepEqual(answered, { ok: true });
  assert.deepEqual(fake.agent(agent.id).decisions, [{ requestId: "req-1", decision: "accept" }]);
});

test("OpenBotApi answers prompts and reports API errors", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const agent = fake.addAgent({ id: "agent-2", name: "Rex" });
  fake.queuePrompt(agent.id, {
    requestId: "req-9",
    questions: [{ id: "build", header: "Build", question: "¿Cuál?", options: [{ label: "Debug" }, { label: "Release" }] }],
  });
  const api = new OpenBotApi({ directory: fake.directory });
  assert.deepEqual(await api.answerPrompt(agent.id, "req-9", { build: ["Debug"] }), { ok: true });
  assert.deepEqual(fake.agent(agent.id).answers, [{ requestId: "req-9", answers: { build: ["Debug"] } }]);
  await assert.rejects(
    () => api.answerPrompt(agent.id, "req-9", { build: ["Debug"] }),
    (error) => error instanceof ApiError && error.status === 409 && /expired/.test(error.message),
  );
  await assert.rejects(
    () => api.sendMessage("missing", "hola", "c1"),
    (error) => error instanceof ApiError && error.status === 404,
  );
  await assert.rejects(
    () => api.respondApproval(agent.id, "nope", "accept"),
    (error) => error instanceof ApiError && error.status === 409,
  );
});

test("getConversation returns null when the route is not implemented", async (t) => {
  const fake = await startFakeOpenBot({ conversation: false });
  t.after(() => fake.stop());
  const agent = fake.addAgent({ id: "agent-3", name: "Sin historial" });
  const api = new OpenBotApi({ directory: fake.directory });
  assert.equal(await api.getConversation(agent.id), null);
  assert.equal(api.connection.url, `http://127.0.0.1:${fake.port}`);
});

test("missing automation files give an unreachable ApiError", async () => {
  const api = new OpenBotApi({ directory: "/definitely/missing-openbot-automation" });
  await assert.rejects(
    () => api.listAgents(),
    (error) => error instanceof ApiError && error.code === "unreachable" && /Local scripts/.test(error.message),
  );
});

test("unreachable server gives an unreachable ApiError", async () => {
  const dir = await mkdtemp(join(tmpdir(), "openbot-terminal-dead-"));
  try {
    await writeFile(join(dir, "url"), "http://127.0.0.1:9\n");
    await writeFile(join(dir, "token"), "x\n");
    const api = new OpenBotApi({ directory: dir });
    await assert.rejects(
      () => api.listAgents(),
      (error) => error instanceof ApiError && error.code === "unreachable",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("client re-reads url and token after a 401 or a connection error", async () => {
  const dir = await mkdtemp(join(tmpdir(), "openbot-terminal-refresh-"));
  try {
    await writeFile(join(dir, "url"), "http://127.0.0.1:1111\n");
    await writeFile(join(dir, "token"), "old-token\n");
    const calls = [];
    let rotate = true;
    const fetchImpl = async (url, options) => {
      calls.push({ url, auth: options.headers.Authorization });
      if (rotate) {
        rotate = false;
        await writeFile(join(dir, "url"), "http://127.0.0.1:2222\n");
        await writeFile(join(dir, "token"), "new-token\n");
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      }
      return new Response(JSON.stringify([{ id: "agent-1", name: "Ada" }]), { status: 200 });
    };
    const api = new OpenBotApi({ directory: dir, fetchImpl });
    const agents = await api.listAgents();
    assert.equal(agents[0].name, "Ada");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "http://127.0.0.1:1111/v1/agents");
    assert.equal(calls[0].auth, "Bearer old-token");
    assert.equal(calls[1].url, "http://127.0.0.1:2222/v1/agents");
    assert.equal(calls[1].auth, "Bearer new-token");

    // Network failure after the token rotated: retry once with the new files.
    let attempt = 0;
    const flaky = async () => {
      attempt += 1;
      if (attempt === 1) {
        await writeFile(join(dir, "url"), "http://127.0.0.1:3333\n");
        await writeFile(join(dir, "token"), "third-token\n");
        throw new TypeError("fetch failed");
      }
      return new Response(JSON.stringify([]), { status: 200 });
    };
    const second = new OpenBotApi({ directory: dir, fetchImpl: flaky });
    assert.deepEqual(await second.listAgents(), []);
    assert.equal(attempt, 2);
    assert.equal(second.connection.url, "http://127.0.0.1:3333");
    assert.equal(second.connection.token, "third-token");

    // No rotation: one attempt, then an unreachable error.
    const dead = new OpenBotApi({
      directory: dir,
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await assert.rejects(
      () => dead.listAgents(),
      (error) => error instanceof ApiError && error.code === "unreachable" && error.stale === true,
    );
    // A non-JSON 500 body falls back to a generic message.
    const broken = new OpenBotApi({
      directory: dir,
      fetchImpl: async () => new Response("<html>", { status: 500 }),
    });
    await assert.rejects(() => broken.listAgents(), (error) => error instanceof ApiError && error.status === 500);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("403 responses use the unreachable code", async () => {
  const dir = await mkdtemp(join(tmpdir(), "openbot-terminal-403-"));
  try {
    await writeFile(join(dir, "url"), "http://127.0.0.1:1\n");
    await writeFile(join(dir, "token"), "t\n");
    const api = new OpenBotApi({
      directory: dir,
      fetchImpl: async () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }),
    });
    await assert.rejects(
      () => api.listAgents(),
      (error) => error instanceof ApiError && error.code === "unreachable" && error.message === "forbidden",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});


test("normalizeTranscript folds assistant commentary per turn into one thinking row", () => {
  const payload = {
    messages: [
      {
        id: "c1",
        author: "assistant",
        itemType: "commentary",
        turnId: "turn-1",
        text: "First thought",
        createdAt: "2026-01-01T00:00:00Z",
        status: "streaming",
      },
      {
        id: "c2",
        author: "assistant",
        itemType: "commentary",
        turnId: "turn-1",
        text: "Second thought",
        status: "completed",
      },
      {
        id: "c3",
        author: "assistant",
        itemType: "commentary",
        turnId: "turn-2",
        text: "Another turn",
        status: "completed",
      },
      {
        id: "a1",
        author: "assistant",
        itemType: "final_answer",
        turnId: "turn-1",
        text: "Final answer",
        status: "completed",
      },
      {
        id: "w1",
        author: "assistant",
        itemType: "agent_welcome",
        turnId: "turn-1",
        text: "Welcome",
      },
      {
        id: "q1",
        author: "assistant",
        itemType: "commentary",
        turnId: "turn-3",
        text: "Queued thought",
        delivery: { status: "queued" },
      },
    ],
  };
  const rows = normalizeTranscript(payload, { agentName: "Ada" });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].kind, "thinking");
  assert.equal(rows[0].id, "thinking:turn-1");
  assert.equal(rows[0].text, "First thought\nSecond thought");
  assert.deepEqual(rows[0].items, ["First thought", "Second thought"]);
  assert.deepEqual(rows[0].itemIds, ["c1", "c2"]);
  assert.equal(rows[0].streaming, true);
  assert.equal(rows[1].kind, "thinking");
  assert.equal(rows[1].text, "Another turn");
  assert.equal(rows[1].streaming, false);
  assert.equal(rows[2].role, "assistant");
  assert.equal(rows[2].kind, undefined);
  assert.equal(rows[2].text, "Final answer");
});

test("normalizeTranscript keeps attachment-only messages and names", () => {
  const rows = normalizeTranscript({
    messages: [
      {
        id: "a1",
        author: "user",
        text: "",
        status: "completed",
        attachments: [{ id: "att-1", name: "screenshot.png", mimeType: "image/png", size: 2048, kind: "image" }],
      },
    ],
  });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].attachments, [
    { id: "att-1", name: "screenshot.png", mimeType: "image/png", size: 2048, kind: "image" },
  ]);
});

test("OpenBotApi rejects local attachment uploads with a clear error", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const api = new OpenBotApi({ directory: fake.directory });
  await assert.rejects(
    () => api.uploadAttachment({ name: "shot.png", mimeType: "image/png", bytes: Buffer.from([1]) }),
    (error) => error.code === "unsupported" && /remote mode/u.test(error.message),
  );
});
