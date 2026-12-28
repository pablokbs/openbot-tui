import test from "node:test";
import assert from "node:assert/strict";
import {
  aggregateRoot,
  blockingRequest,
  blockedMessage,
  dashboardRecords,
  displayStatus,
  formatElapsed,
  oscAgentState,
  recordIdForAgent,
  singleAgentRecords,
  statusDetail,
} from "../src/status.mjs";

const agent = (overrides = {}) => ({
  id: "agent-00f4bae9-3633-4e30-902c-b31be5603e60",
  name: "Desarrollador",
  status: "ready",
  turnStartedAt: null,
  queuedMessages: 0,
  ...overrides,
});

const empty = () => ({ prompts: [], approvals: [], browserTakeovers: [] });

test("recordIdForAgent is short, stable and follows the id rules", () => {
  const id = recordIdForAgent("agent-00f4bae9-3633-4e30-902c-b31be5603e60");
  assert.match(id, /^ag-[0-9a-f]{10}$/u);
  assert.ok(id.length <= 32);
  assert.equal(id, recordIdForAgent("agent-00f4bae9-3633-4e30-902c-b31be5603e60"));
  assert.notEqual(id, recordIdForAgent("agent-96f29a47-1f17-4496-808a-081171a26c9d"));
});

test("formatElapsed covers seconds, minutes, hours and days", () => {
  assert.equal(formatElapsed(0), "0s");
  assert.equal(formatElapsed(59_999), "59s");
  assert.equal(formatElapsed(60_000), "1m");
  assert.equal(formatElapsed(3_599_000), "59m");
  assert.equal(formatElapsed(3_600_000), "1h 0m");
  assert.equal(formatElapsed(90_000_000), "1d 1h");
  assert.equal(formatElapsed(NaN), "");
  assert.equal(formatElapsed(-5), "");
});

test("blockingRequest picks approvals first, then prompts, then takeovers", () => {
  const approval = { requestId: "a1", command: "rm -rf build" };
  const prompt = { requestId: "p1", questions: [{ id: "q", question: "¿Sigo?" }] };
  const takeover = { requestId: "t1", requiresOpenBot: true };
  assert.equal(blockingRequest(empty()), null);
  assert.equal(blockingRequest(null), null);
  assert.equal(blockingRequest({ prompts: [prompt], approvals: [approval], browserTakeovers: [takeover] }).request, approval);
  assert.equal(blockingRequest({ prompts: [prompt], approvals: [], browserTakeovers: [takeover] }).kind, "question");
  assert.equal(blockingRequest({ prompts: [], approvals: [], browserTakeovers: [takeover] }).kind, "permission");
  assert.equal(blockingRequest({ prompts: [{ ...prompt, detached: true }], approvals: [], browserTakeovers: [] }), null);
});

test("blockedMessage describes approvals, questions and takeovers", () => {
  assert.match(blockedMessage({ prompts: [], approvals: [{ command: "npm test\x1b[31m" }], browserTakeovers: [] }), /Permiso: npm test/);
  assert.match(
    blockedMessage({ prompts: [{ questions: [{ id: "q", question: "¿Qué build?" }] }], approvals: [], browserTakeovers: [] }),
    /Pregunta: ¿Qué build\?/,
  );
  assert.match(
    blockedMessage({ prompts: [{ requiresOpenBot: true, questions: [] }], approvals: [], browserTakeovers: [] }),
    /Requiere abrir OpenBot/,
  );
  assert.match(blockedMessage({ prompts: [], approvals: [], browserTakeovers: [{ requestId: "t" }] }), /navegador/);
});

test("displayStatus treats detached questions as not blocking", () => {
  assert.equal(displayStatus(agent(), empty(), 0), "ready");
  assert.equal(displayStatus(agent({ status: "working" }), empty(), 0), "working");
  assert.equal(displayStatus(agent({ status: "queued" }), empty(), 0), "queued");
  assert.equal(displayStatus(agent({ status: "needs-person" }), { ...empty(), approvals: [{ requestId: "a" }] }, 0), "needs-person");
  assert.equal(
    displayStatus(agent({ status: "needs-person" }), { ...empty(), prompts: [{ requestId: "p", detached: true, questions: [] }] }, 0),
    "ready",
  );
  assert.equal(displayStatus(agent({ status: "needs-person" }), null, 0), "needs-person");
});

test("statusDetail shows elapsed time, queue size and blocked reason", () => {
  const now = Date.parse("2026-12-27T12:00:30.000Z");
  assert.equal(statusDetail(agent({ status: "working", turnStartedAt: "2026-12-27T11:59:00.000Z" }), "working", empty(), now), "trabajando 1m");
  assert.equal(statusDetail(agent({ status: "working", turnStartedAt: null }), "working", empty(), now), "trabajando");
  assert.equal(statusDetail(agent({ queuedMessages: 3 }), "queued", empty(), now), "en cola (3)");
  assert.equal(statusDetail(agent({ queuedMessages: 0 }), "queued", empty(), now), "en cola");
  assert.equal(statusDetail(agent(), "ready", empty(), now), "listo");
  assert.match(
    statusDetail(agent(), "needs-person", { ...empty(), approvals: [{ command: "git push" }] }, now),
    /^Permiso: git push/u,
  );
});

test("oscAgentState maps each OpenBot state to OSC 7501", () => {
  assert.deepEqual(oscAgentState(agent(), empty(), {}), { state: "idle", msg: "Listo para trabajar" });
  assert.deepEqual(oscAgentState(agent({ status: "working", turnStartedAt: "2026-12-27T11:00:00Z" }), empty(), { now: 0 }), {
    state: "working",
    msg: "Trabajando",
  });
  assert.deepEqual(oscAgentState(agent({ status: "working", queuedMessages: 2 }), empty(), {}), {
    state: "working",
    msg: "Trabajando · 2 en cola",
  });
  assert.deepEqual(oscAgentState(agent({ status: "queued", queuedMessages: 2 }), empty(), {}), {
    state: "working",
    msg: "En cola (2)",
  });
  assert.deepEqual(oscAgentState(agent({ status: "queued", queuedMessages: 0 }), empty(), {}), {
    state: "working",
    msg: "En cola",
  });
});

test("oscAgentState maps approvals and questions to blocked kinds", () => {
  const approval = oscAgentState(
    agent({ status: "needs-person" }),
    { ...empty(), approvals: [{ requestId: "a", command: "npm test" }] },
    {},
  );
  assert.equal(approval.state, "blocked");
  assert.equal(approval.kind, "permission");
  assert.match(approval.msg, /npm test/);

  const question = oscAgentState(
    agent({ status: "needs-person" }),
    { ...empty(), prompts: [{ requestId: "p", questions: [{ id: "q", question: "¿Cuál build?" }] }] },
    {},
  );
  assert.deepEqual(question, { state: "blocked", kind: "question", msg: "Pregunta: ¿Cuál build?" });

  const secret = oscAgentState(
    agent({ status: "needs-person" }),
    { ...empty(), prompts: [{ requestId: "p", requiresOpenBot: true, questions: [] }] },
    {},
  );
  assert.equal(secret.state, "blocked");
  assert.equal(secret.kind, "question");

  const takeover = oscAgentState(
    agent({ status: "needs-person", pending: { prompts: [], approvals: [], browserTakeovers: [{ requestId: "t" }] } }),
    { prompts: [], approvals: [], browserTakeovers: [{ requestId: "t" }] },
    {},
  );
  assert.equal(takeover.state, "blocked");
  assert.equal(takeover.kind, "permission");
});

test("oscAgentState shows done after work and error for failed deliveries", () => {
  assert.deepEqual(oscAgentState(agent(), empty(), { completed: true, doneMessage: "Tests OK" }), {
    state: "done",
    msg: "Tests OK",
  });
  assert.deepEqual(oscAgentState(agent(), empty(), { completed: true }, { showDone: false }), {
    state: "idle",
    msg: "Listo para trabajar",
  });
  assert.deepEqual(oscAgentState(agent(), empty(), { error: "Falló la tarea" }), { state: "error", msg: "Falló la tarea" });
  // A running turn wins over an old error or completion flag.
  assert.equal(oscAgentState(agent({ status: "working" }), empty(), { error: "x", completed: true }).state, "working");
  // A blocked agent stays blocked, not done.
  assert.equal(
    oscAgentState(agent({ status: "needs-person" }), { ...empty(), approvals: [{ requestId: "a" }] }, { completed: true }).state,
    "blocked",
  );
});

test("singleAgentRecords builds one root record with the agent title", () => {
  const records = singleAgentRecords(agent({ status: "working" }), empty(), {}, {}, { app: "openbot" });
  assert.equal(records.length, 1);
  assert.equal(records[0].state, "working");
  assert.equal(records[0].app, "openbot");
  assert.equal(records[0].title, "OpenBot · Desarrollador");
  assert.equal(records[0].msg, "Trabajando");
  const titled = singleAgentRecords(agent(), empty(), {}, {}, { app: "myapp", title: "Mi agente" });
  assert.equal(titled[0].title, "Mi agente");
  assert.equal(titled[0].app, "myapp");
});

test("dashboardRecords creates a root record and one child per agent", () => {
  const first = agent({ status: "working" });
  const second = agent({ id: "agent-2", name: "Diseñador", status: "ready" });
  const pending = new Map([[first.id, empty()], [second.id, empty()]]);
  const records = dashboardRecords([first, second], pending, new Map(), { app: "openbot", title: "OpenBot" });
  assert.equal(records.length, 3);
  assert.deepEqual(records[0], { state: "working", msg: "1 trabajando", app: "openbot", title: "OpenBot" });
  assert.equal(records[1].id, recordIdForAgent(first.id));
  assert.equal(records[1].title, "Desarrollador");
  assert.equal(records[1].state, "working");
  assert.equal(records[1].app, undefined);
  assert.equal(records[2].id, recordIdForAgent(second.id));
  assert.equal(records[2].title, "Diseñador");
  assert.equal(records[2].state, "idle");
});

test("dashboard root priority is blocked > working > error > done > idle", () => {
  const a = agent({ id: "a", name: "A", status: "working" });
  const b = agent({ id: "b", name: "B", status: "ready" });
  const pending = new Map([["a", empty()], ["b", empty()]]);
  const metas = new Map();
  let records = dashboardRecords([a, b], pending, metas);
  assert.equal(records[0].state, "working");

  metas.set("b", { error: "falló" });
  records = dashboardRecords([a, b], pending, metas);
  assert.equal(records[0].state, "working");
  assert.equal(records[2].state, "error");

  a.status = "ready";
  records = dashboardRecords([a, b], pending, metas);
  assert.deepEqual(records[0], { state: "error", msg: "B: falló", app: undefined, title: "OpenBot" });

  metas.set("b", {});
  metas.set("a", { completed: true });
  records = dashboardRecords([a, b], pending, metas);
  assert.deepEqual(records[0], { state: "done", msg: "1 terminaron", app: undefined, title: "OpenBot" });

  a.status = "needs-person";
  pending.set("a", { ...empty(), approvals: [{ requestId: "a1", command: "make" }] });
  records = dashboardRecords([a, b], pending, metas);
  assert.deepEqual(records[0], {
    state: "blocked",
    kind: "permission",
    msg: "A: Permiso: make",
    app: undefined,
    title: "OpenBot",
  });

  pending.set("a", empty());
  a.status = "ready";
  metas.set("a", {});
  records = dashboardRecords([a, b], pending, metas);
  assert.deepEqual(records[0], { state: "idle", msg: "2 agentes listos", app: undefined, title: "OpenBot" });

  records = dashboardRecords([], new Map(), new Map());
  assert.deepEqual(records, [{ state: "idle", msg: "Sin agentes con Local scripts activados", app: undefined, title: "OpenBot" }]);
});

test("aggregateRoot counts a mix of states", () => {
  const root = aggregateRoot(
    [
      { agent: { name: "A" }, state: "blocked", kind: "question", msg: "Pregunta: ¿Sí?" },
      { agent: { name: "B" }, state: "working", msg: "Trabajando" },
      { agent: { name: "C" }, state: "idle", msg: "Listo" },
    ],
    3,
    { app: "app", title: "Título" },
  );
  assert.deepEqual(root, { state: "blocked", kind: "question", msg: "A: Pregunta: ¿Sí?", app: "app", title: "Título" });
});
