import test from "node:test";
import assert from "node:assert/strict";
import { OpenBotApi } from "../src/api.mjs";
import { TerminalApp } from "../src/app.mjs";
import { normalizeConfig, resolveColors } from "../src/config.mjs";
import { OSC_INTRO, Osc7501Reporter, ST } from "../src/osc7501.mjs";
import { renderFrame } from "../src/render.mjs";
import { recordIdForAgent } from "../src/status.mjs";
import { stripAnsi } from "../src/text.mjs";
import { startFakeOpenBot } from "./fake-openbot.mjs";

const AGENT_A = { id: "agent-aaaa", name: "Ada", status: "ready" };
const AGENT_B = { id: "agent-bbbb", name: "Rex", status: "ready" };
const AGENT_C = { id: "agent-cccc", name: "Zoe", status: "ready" };

function decodeFrame(frame) {
  assert.ok(frame.startsWith(OSC_INTRO), `frame starts with OSC 7501: ${JSON.stringify(frame)}`);
  assert.ok(frame.endsWith(ST), `frame ends with ST: ${JSON.stringify(frame)}`);
  const record = {};
  for (const part of frame.slice(OSC_INTRO.length, -ST.length).split(":")) {
    const index = part.indexOf("=");
    const key = part.slice(0, index);
    let value = part.slice(index + 1);
    if (key === "msg" || key === "title") value = Buffer.from(value, "base64").toString("utf8");
    record[key] = value;
  }
  return record;
}

const decoded = (frames) => frames.map(decodeFrame);

function makeHarness(t, fake, options = {}) {
  const config = normalizeConfig({
    theme: "mono",
    intervalMs: 60000,
    ...(options.config ?? {}),
  }).config;
  const colors = resolveColors(config, {});
  const frames = [];
  const reporter = new Osc7501Reporter({
    write: (frame) => frames.push(frame),
    enabled: options.osc !== false,
    app: config.osc.app,
  });
  const api = options.api ?? new OpenBotApi({ directory: fake.directory });
  let updates = 0;
  const app = new TerminalApp({
    api,
    config,
    colors,
    reporter,
    agentRef: options.agentRef ?? null,
    intervalMs: config.intervalMs,
    columns: options.columns ?? 100,
    keepAlive: false,
    readonly: options.readonly ?? null,
  });
  app.onUpdate = () => {
    updates += 1;
  };
  t.after(() => app.stop());
  return { app, config, colors, frames, reporter, api, updates: () => updates };
}

async function settle(app) {
  for (let i = 0; i < 50; i += 1) {
    if (app.tickPromise) await app.tickPromise;
    await new Promise((resolve) => setImmediate(resolve));
    if (!app.tickPromise) return;
  }
  throw new Error("app did not settle");
}

async function waitFor(check, message = "condition", timeoutMs = 2000) {
  const start = Date.now();
  for (;;) {
    if (check()) return;
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${message}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const ch = (value) => ({ name: "char", ch: value });
const key = (name) => ({ name });

function type(app, text) {
  for (const value of String(text)) {
    assert.equal(app.handleKey(ch(value)), true);
  }
}

function makeConversationMessage(author, text, extra = {}) {
  return { author, text, ...extra };
}

test("initial poll builds the dashboard, reads history and emits root plus child records", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent({ ...AGENT_A, status: "working", turnStartedAt: new Date(Date.now() - 5000).toISOString() });
  const rex = fake.addAgent(AGENT_B);
  fake.addAgent(AGENT_C);
  fake.startConversationMessage(ada.id, makeConversationMessage("user", "Revisá los tests", { id: "m1" }));
  fake.startConversationMessage(ada.id, makeConversationMessage("assistant", "Los reviso", { id: "m2", status: "streaming" }));
  fake.queueApproval(rex.id, {
    requestId: "req-approval",
    agentId: rex.id,
    kind: "command",
    command: "npm test",
    cwd: "/tmp/proyecto",
  });

  const { app, frames, reporter, updates } = makeHarness(t, fake);
  await app.start();

  assert.equal(app.connection.ok, true);
  assert.equal(app.loadedOnce, true);
  assert.deepEqual(app.agents.map((agent) => agent.name), ["Ada", "Rex", "Zoe"]);
  assert.equal(app.selectedId, ada.id);
  assert.equal(app.derived.get(ada.id), "working");
  assert.equal(app.derived.get(rex.id), "needs-person");
  assert.equal(app.derived.get(rex.id), "needs-person");
  assert.equal(app.pendingByAgent.get(rex.id).approvals.length, 1);
  assert.equal(app.historySupported.get(ada.id), true);
  assert.ok(updates() >= 1);

  const view = app.view();
  assert.equal(view.mode, "dashboard");
  assert.equal(view.historySupported, true);
  assert.equal(view.messages.length, 2);
  assert.equal(view.messages[0].role, "user");
  assert.equal(view.messages[0].label, "You");
  assert.equal(view.messages[1].role, "assistant");
  assert.equal(view.messages[1].label, "Ada");
  assert.equal(view.messages[1].streaming, true);
  assert.equal(view.approval, null);
  assert.equal(view.prompt, null);
  assert.equal(view.oscEnabled, true);

  const records = decoded(frames);
  assert.equal(records.length, 4);
  assert.deepEqual(records[0], {
    state: "blocked",
    kind: "permission",
    msg: "Rex: Permission: npm test",
    app: "openbot",
    title: "OpenBot",
  });
  assert.deepEqual(records[1], {
    state: "working",
    id: recordIdForAgent(ada.id),
    title: "Ada",
    msg: "Working",
  });
  // Child records inherit `app` from the root record, so they do not repeat it.
  assert.equal(records[1].app, undefined);
  assert.equal(records[2].state, "blocked");
  assert.equal(records[2].kind, "permission");
  assert.equal(records[2].title, "Rex");
  assert.equal(records[3].state, "idle");
  assert.equal(records[3].title, "Zoe");
  assert.equal(reporter.framesSent, 4);

  // No changes: no new frames.
  await app.pollOnce();
  assert.equal(frames.length, 4);

  // The working agent finishes; its record becomes done with the last answer.
  ada.status = "ready";
  ada.turnStartedAt = null;
  fake.startConversationMessage(ada.id, makeConversationMessage("assistant", "Tests OK, todo verde", { id: "m3" }));
  await app.pollOnce();
  assert.equal(app.derived.get(ada.id), "ready");
  assert.equal(app.metas.get(ada.id).completed, true);
  assert.equal(frames.length, 5);
  let last = decodeFrame(frames.at(-1));
  assert.equal(last.id, recordIdForAgent(ada.id));
  assert.equal(last.state, "done");
  assert.equal(last.msg, "Tests OK, todo verde");
  // The root stays blocked by Rex.
  assert.equal(decoded(frames).filter((record) => record.id === undefined).at(-1).state, "blocked");

  // Rex answers in the app: now both finished, root becomes done.
  rex.pending.approvals = [];
  rex.status = "ready";
  await app.pollOnce();
  const tail = decoded(frames.slice(5));
  assert.equal(tail.length, 2);
  assert.equal(tail[0].id, undefined);
  assert.equal(tail[0].state, "done");
  assert.equal(tail[0].msg, "2 finished");
  assert.equal(tail[1].id, recordIdForAgent(rex.id));
  assert.equal(tail[1].state, "done");
  assert.equal(tail[1].msg, "Task finished");
});

test("sending a message echoes it, reconciles with server history and does not duplicate", async (t) => {
  const fake = await startFakeOpenBot({ conversation: true });
  t.after(() => fake.stop());
  const ada = fake.addAgent(AGENT_A);
  const { app, frames } = makeHarness(t, fake, { config: { layout: "single" } });
  await app.start();
  assert.equal(decoded(frames).at(-1).state, "idle");

  app.insertText("Hola\nmundo");
  await app.submitMessage();
  assert.equal(app.input.text, "");
  assert.equal(app.input.cursor, 0);
  assert.deepEqual(app.input.history, ["Hola\nmundo"]);
  assert.equal(app.sending, false);
  assert.equal(app.scrollOffset, 0);
  const post = fake.requestsTo("POST", /\/messages$/u);
  assert.equal(post.length, 1);
  assert.equal(post[0].body.text, "Hola\nmundo");
  assert.match(post[0].body.clientMessageId, /^terminal-/u);
  assert.equal(app.deliveries.length, 1);

  await settle(app);
  const view = app.view();
  assert.equal(view.messages.filter((row) => row.role === "user" && row.text === "Hola\nmundo").length, 1);
  assert.equal(view.messages[0].pending, undefined);
  assert.equal(view.historySupported, true);
  assert.equal(app.localRows.get(ada.id).filter((row) => row.role === "user").length, 1);
  assert.equal(app.localRows.get(ada.id)[0].matched, true);
  assert.equal(app.derived.get(ada.id), "working");
  assert.equal(decoded(frames).at(-1).state, "working");

  // The server adds the answer and the delivery completes.
  fake.startConversationMessage(ada.id, makeConversationMessage("assistant", "Listo: 3 tests pasan", { id: "answer-1" }));
  ada.deliveries[0].status = "completed";
  ada.deliveries[0].answer = "Listo: 3 tests pasan";
  ada.status = "ready";
  ada.turnStartedAt = null;
  const localBefore = app.localRows.get(ada.id).length;
  await app.pollOnce();
  assert.equal(app.localRows.get(ada.id).length, localBefore, "server history mode does not add local answers");
  assert.equal(app.deliveries.length, 0);
  assert.equal(app.metas.get(ada.id).completed, true);
  assert.equal(app.metas.get(ada.id).doneMessage, "Listo: 3 tests pasan");
  const after = app.view();
  assert.equal(after.messages.filter((row) => row.role === "user").length, 1);
  assert.equal(after.messages.at(-1).text, "Listo: 3 tests pasan");
  assert.equal(after.messages.at(-1).label, "Ada");
  const done = decodeFrame(frames.at(-1));
  assert.equal(done.state, "done");
  assert.equal(done.msg, "Listo: 3 tests pasan");
  const count = frames.length;
  await app.pollOnce();
  assert.equal(frames.length, count);
});

test("a failed send restores the text, shows a failed echo, and a retry replaces it", async (t) => {
  const fake = await startFakeOpenBot({ conversation: true });
  t.after(() => fake.stop());
  const ada = fake.addAgent(AGENT_A);
  const { app } = makeHarness(t, fake, { config: { layout: "single" } });
  await app.start();
  fake.onMessage = async () => ({ status: 500, body: { error: "provider down" } });
  app.insertText("Fallará");
  await app.submitMessage();
  assert.equal(app.sending, false);
  assert.equal(app.input.text, "Fallará");
  assert.equal(app.input.cursor, "Fallará".length);
  assert.match(app.toast.text, /Could not send: provider down/u);
  assert.equal(app.toast.tone, "error");
  const failedView = app.view();
  const failed = failedView.messages.find((row) => row.role === "user");
  assert.equal(failed.failed, true);
  assert.equal(failed.text, "Fallará");
  assert.equal(fake.requestsTo("POST", /\/messages$/u).length, 1);
  assert.equal(fake.agent(ada.id).messages.length, 0);

  fake.onMessage = null;
  await app.submitMessage();
  assert.equal(app.input.text, "");
  await settle(app);
  const view = app.view();
  const echoes = view.messages.filter((row) => row.role === "user" && row.text === "Fallará");
  assert.equal(echoes.length, 1);
  assert.equal(echoes[0].failed, false);
  assert.equal(fake.agent(ada.id).messages.filter((message) => message.author === "user").length, 1);
  assert.equal(app.localRows.get(ada.id).filter((row) => row.role === "user").length, 1);
});

test("empty, whitespace and readonly sends do nothing", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent(AGENT_A);
  const { app } = makeHarness(t, fake, { config: { layout: "single" } });
  await app.start();
  await app.submitMessage();
  assert.equal(fake.requestsTo("POST", /\/messages$/u).length, 0);
  app.insertText("   ");
  await app.submitMessage();
  assert.equal(app.input.text, "   ");
  assert.equal(fake.requestsTo("POST", /\/messages$/u).length, 0);
  assert.deepEqual(app.input.history, []);

  const second = makeHarness(t, fake, { config: { layout: "single" }, readonly: true });
  await second.app.start();
  second.app.insertText("no se envía");
  await second.app.submitMessage();
  assert.equal(second.app.input.text, "no se envía");
  assert.match(second.app.toast.text, /Read-only mode/u);
  assert.equal(fake.requestsTo("POST", /\/messages$/u).length, 0);
});

test("without the conversation route, completed and failed deliveries fill the local transcript", async (t) => {
  const fake = await startFakeOpenBot({ conversation: false });
  t.after(() => fake.stop());
  const ada = fake.addAgent(AGENT_A);
  const { app, frames } = makeHarness(t, fake, { config: { layout: "single" }, agentRef: "Ada" });
  await app.start();
  assert.equal(app.historySupported.get(ada.id), false);
  assert.equal(app.view().historySupported, false);
  assert.match(frames.at(-1), /state=idle/u);

  app.insertText("Tarea");
  await app.submitMessage();
  await settle(app);
  assert.equal(app.deliveries.length, 1);
  assert.equal(app.derived.get(ada.id), "working");
  let view = app.view();
  assert.equal(view.messages.length, 1);
  assert.equal(view.messages[0].role, "user");
  assert.equal(view.messages[0].pending, undefined);

  ada.deliveries[0].status = "completed";
  ada.deliveries[0].earlierAnswers = ["Primera parte"];
  ada.deliveries[0].answer = "Final";
  ada.status = "ready";
  ada.turnStartedAt = null;
  await app.pollOnce();
  view = app.view();
  assert.equal(view.messages.length, 3);
  assert.deepEqual(view.messages.map((row) => row.role), ["user", "assistant", "assistant"]);
  assert.deepEqual(view.messages.slice(1).map((row) => row.text), ["Primera parte", "Final"]);
  assert.deepEqual(view.messages.slice(1).map((row) => row.label), ["Ada", "Ada"]);
  const done = decodeFrame(frames.at(-1));
  assert.equal(done.state, "done");
  assert.equal(done.msg, "Primera parte Final");
  const count = frames.length;
  await app.pollOnce();
  assert.equal(app.view().messages.length, 3);
  assert.equal(frames.length, count);

  // A second message fails through its delivery.
  app.insertText("Otra cosa");
  await app.submitMessage();
  await settle(app);
  assert.equal(decoded(frames).at(-1).state, "working");
  ada.deliveries[1].status = "failed";
  ada.deliveries[1].error = "Se cayó el modelo";
  ada.status = "ready";
  ada.turnStartedAt = null;
  await app.pollOnce();
  const failed = decodeFrame(frames.at(-1));
  assert.equal(failed.state, "error");
  assert.equal(failed.msg, "Se cayó el modelo");
  assert.equal(app.metas.get(ada.id).error, "Se cayó el modelo");
  assert.equal(app.metas.get(ada.id).completed, false);
  assert.match(app.toast.text, /failed: Se cayó el modelo/u);
  view = app.view();
  const system = view.messages.find((row) => row.role === "system");
  assert.match(system.text, /The task for Ada ended with an error: Se cayó el modelo/u);
  assert.equal(system.label, "System");

  // Success after an error clears it.
  app.insertText("De nuevo");
  await app.submitMessage();
  await settle(app);
  assert.equal(app.metas.get(ada.id).error, null);
  assert.equal(decoded(frames).at(-1).state, "working");
});

test("cancelled and interrupted deliveries use readable messages", async (t) => {
  const fake = await startFakeOpenBot({ conversation: false });
  t.after(() => fake.stop());
  const ada = fake.addAgent(AGENT_A);
  const { app, frames } = makeHarness(t, fake, { config: { layout: "single" } });
  await app.start();
  app.insertText("Cancelable");
  await app.submitMessage();
  await settle(app);
  ada.deliveries[0].status = "cancelled";
  ada.status = "ready";
  await app.pollOnce();
  assert.equal(decodeFrame(frames.at(-1)).msg, "The task was cancelled");

  app.insertText("Interrumpible");
  await app.submitMessage();
  await settle(app);
  ada.deliveries[1].status = "interrupted";
  ada.status = "ready";
  await app.pollOnce();
  assert.equal(decodeFrame(frames.at(-1)).msg, "The task was interrupted");

  app.insertText("Sin respuesta");
  await app.submitMessage();
  await settle(app);
  ada.deliveries[2].status = "completed";
  ada.deliveries[2].answer = null;
  ada.status = "ready";
  await app.pollOnce();
  assert.equal(app.metas.get(ada.id).doneMessage, "Task finished");
  assert.equal(decodeFrame(frames.at(-1)).state, "done");
});

test("prompt flow: choose, advance, multi-select and answer", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent(AGENT_A);
  fake.queuePrompt(ada.id, {
    requestId: "prompt-1",
    questions: [
      {
        id: "build",
        header: "Build",
        question: "¿Cuál build?",
        options: [{ label: "Debug" }, { label: "Release" }],
      },
      {
        id: "days",
        header: "Días",
        question: "¿Qué días?",
        multiSelect: true,
        options: [{ label: "Lunes" }, { label: "Martes" }, { label: "Miércoles" }],
      },
    ],
  });
  const { app, frames } = makeHarness(t, fake, { config: { layout: "single" } });
  await app.start();
  let view = app.view();
  assert.equal(view.prompt.requestId, "prompt-1");
  assert.equal(view.prompt.qIndex, 0);
  assert.equal(view.prompt.multiSelect, false);
  assert.equal(view.prompt.question.id, "build");
  assert.equal(decodeFrame(frames.at(-1)).state, "blocked");
  assert.equal(decodeFrame(frames.at(-1)).kind, "question");

  // A letter that is not an option does nothing in an option prompt.
  app.handleKey(ch("x"));
  assert.equal(app.promptSession.qIndex, 0);
  app.handleKey(key("down"));
  assert.equal(app.view().prompt.selection, 1);
  app.handleKey(key("up"));
  assert.equal(app.view().prompt.selection, 0);
  app.handleKey(key("down"));
  app.handleKey(key("enter"));
  await waitFor(() => app.promptSession?.qIndex === 1, "second question");
  view = app.view();
  assert.equal(view.prompt.multiSelect, true);
  assert.equal(view.prompt.question.id, "days");
  assert.equal(view.prompt.selection, 0);
  assert.equal(view.prompt.multi.size, 0);

  // Enter with no picks shows a hint and sends nothing.
  app.handleKey(key("enter"));
  assert.match(app.toast.text, /Choose at least one option/u);
  assert.equal(fake.agent(ada.id).answers, undefined);

  app.handleKey(ch(" "));
  app.handleKey(key("down"));
  app.handleKey(ch("2"));
  app.handleKey(key("down"));
  app.handleKey(ch(" "));
  assert.deepEqual([...app.view().prompt.multi].sort(), [0, 1, 2]);
  app.handleKey(ch("1")); // toggles Lunes off
  assert.deepEqual([...app.view().prompt.multi].sort(), [1, 2]);
  app.handleKey(key("enter"));
  await waitFor(() => fake.agent(ada.id).answers?.length === 1, "prompt answer");
  assert.deepEqual(fake.agent(ada.id).answers[0], {
    requestId: "prompt-1",
    answers: { build: ["Release"], days: ["Martes", "Miércoles"] },
  });
  await waitFor(() => app.promptSession === null, "prompt closed");
  assert.equal(app.dismissedPrompts.size, 0);
  assert.equal(app.toast.text, "Answer sent.");
  await settle(app);
  assert.equal(app.view().prompt, null);
  assert.equal(decodeFrame(frames.at(-1)).state, "working");
  assert.equal(fake.agent(ada.id).pending.prompts.length, 0);
});

test("prompt options can be answered directly with a number key and ignore extra Enters", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent(AGENT_A);
  fake.queuePrompt(ada.id, {
    requestId: "prompt-2",
    questions: [{ id: "pick", question: "Elegí", options: [{ label: "Uno" }, { label: "Dos" }] }],
  });
  const { app } = makeHarness(t, fake, { config: { layout: "single" } });
  await app.start();
  app.handleKey(ch("9")); // out of range: ignored
  assert.equal(fake.agent(ada.id).answers, undefined);
  app.handleKey(ch("2"));
  // A second Enter before the request ends must not send a second answer.
  app.handleKey(key("enter"));
  await waitFor(() => fake.agent(ada.id).answers?.length === 1, "answer");
  await settle(app);
  assert.equal(fake.agent(ada.id).answers.length, 1);
  assert.deepEqual(fake.agent(ada.id).answers[0].answers, { pick: ["Dos"] });
  assert.equal(fake.requestsTo("POST", /\/prompts\/prompt-2\/answer$/u).length, 1);
});

test("a failed prompt answer keeps the prompt and allows a retry", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent(AGENT_A);
  fake.queuePrompt(ada.id, {
    requestId: "prompt-3",
    questions: [
      { id: "one", question: "Primera", options: [{ label: "A" }] },
      { id: "two", question: "Segunda", options: [{ label: "B" }] },
    ],
  });
  const { app } = makeHarness(t, fake, { config: { layout: "single" } });
  await app.start();
  fake.promptAnswerFailures = 1;
  app.handleKey(ch("1"));
  await waitFor(() => app.promptSession?.qIndex === 1, "second question");
  app.handleKey(ch("1"));
  await waitFor(() => app.toast?.tone === "error", "error toast");
  assert.match(app.toast.text, /Could not answer: prompt answer failed/u);
  assert.equal(app.promptSession.qIndex, 1, "stays on the question that failed");
  assert.equal(app.promptSession.submitting, false);
  assert.deepEqual(app.promptSession.answers, { one: ["A"] });
  assert.equal(fake.agent(ada.id).answers, undefined);
  app.handleKey(ch("1"));
  await waitFor(() => fake.agent(ada.id).answers?.length === 1, "retry answer");
  assert.deepEqual(fake.agent(ada.id).answers[0].answers, { one: ["A"], two: ["B"] });
  await waitFor(() => app.promptSession === null, "prompt closed");
});

test("typed prompt answers support editing, newlines and multi-line lists", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent(AGENT_A);
  fake.queuePrompt(ada.id, {
    requestId: "typed-1",
    questions: [
      { id: "why", question: "¿Por qué?", options: null },
      { id: "choice", question: "Elegí varias", options: null, multiSelect: true },
    ],
  });
  const { app } = makeHarness(t, fake, { config: { layout: "single" } });
  await app.start();

  // Empty Enter shows a hint.
  app.handleKey(key("enter"));
  assert.match(app.toast.text, /Type an answer/u);
  type(app, "abc");
  app.handleKey(key("left"));
  app.handleKey(ch("X"));
  app.handleKey(ch("Y"));
  assert.equal(app.view().prompt.text, "abXYc");
  assert.equal(app.view().prompt.cursor, 4);
  // Backspace removes "Y", then Delete removes the "X" under the cursor.
  app.handleKey(key("backspace"));
  assert.equal(app.view().prompt.text, "abXc");
  app.handleKey(key("left"));
  app.handleKey(key("delete"));
  assert.equal(app.view().prompt.text, "abc");
  assert.equal(app.view().prompt.cursor, 2);
  app.handleKey(key("home"));
  app.handleKey(ch(">"));
  app.handleKey(key("end"));
  app.handleKey(ch("!"));
  assert.equal(app.view().prompt.text, ">abc!");
  // Ctrl+W deletes the word before the cursor; "!" has no space before it.
  app.handleKey(key("ctrl+w"));
  assert.equal(app.view().prompt.text, "");
  assert.equal(app.view().prompt.cursor, 0);
  app.handleKey(key("ctrl+a"));
  app.handleKey(key("ctrl+k"));
  assert.equal(app.view().prompt.text, "");
  type(app, "porque sí");
  app.handleKey(key("enter"));
  await waitFor(() => app.promptSession?.qIndex === 1, "second typed question");
  assert.equal(app.view().prompt.multiSelect, true);

  // Typed multi-select: one option per line, with optional dashes.
  app.handleKey(key("enter"));
  assert.match(app.toast.text, /Type an answer before sending/u);
  type(app, "- Lunes");
  app.handleKey(key("ctrl+j"));
  type(app, "Martes");
  app.handleKey(key("ctrl+j"));
  app.handleKey(key("ctrl+j"));
  type(app, "  - Miércoles  ");
  app.handleKey(key("enter"));
  await waitFor(() => fake.agent(ada.id).answers?.length === 1, "typed answers");
  assert.deepEqual(fake.agent(ada.id).answers[0].answers, {
    why: ["porque sí"],
    choice: ["Lunes", "Martes", "Miércoles"],
  });
});

test("prompts that require OpenBot can be postponed and reopened, but not answered", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent(AGENT_A);
  fake.queuePrompt(ada.id, { requestId: "secret-1", requiresOpenBot: true, questions: [] });
  const { app, frames } = makeHarness(t, fake, { config: { layout: "single" } });
  await app.start();
  let view = app.view();
  assert.equal(view.prompt.requestId, "secret-1");
  assert.equal(view.prompt.requiresOpenBot, true);
  assert.equal(view.prompt.question, null);
  // The agent waits for a person, so the root record is blocked.
  const root = decodeFrame(frames.at(-1));
  assert.equal(root.state, "blocked");
  assert.equal(root.kind, "question");
  app.handleKey(key("enter"));
  assert.match(app.toast.text, /can only be answered from OpenBot/u);
  assert.equal(fake.requestsTo("POST", /\/answer$/u).length, 0);
  app.handleKey(key("escape"));
  view = app.view();
  assert.equal(view.prompt, null);
  assert.equal(view.hidePrompt, true);
  assert.equal(app.dismissedPrompts.has("secret-1"), true);
  app.handleKey(key("ctrl+g"));
  assert.equal(app.view().prompt.requestId, "secret-1");
  assert.equal(app.dismissedPrompts.size, 0);
});

test("detached questions do not open by themselves, but Ctrl+G shows them", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent(AGENT_A);
  fake.queuePrompt(ada.id, {
    requestId: "detached-1",
    detached: true,
    questions: [{ id: "q", question: "¿Sí o no?", options: [{ label: "Sí" }, { label: "No" }] }],
  });
  assert.equal(ada.status, "ready");
  const { app, frames } = makeHarness(t, fake, { config: { layout: "single" } });
  await app.start();
  let view = app.view();
  assert.equal(view.prompt, null);
  assert.equal(view.hidePrompt, true);
  assert.equal(decodeFrame(frames.at(-1)).state, "idle");

  app.handleKey(key("ctrl+g"));
  view = app.view();
  assert.equal(view.prompt.requestId, "detached-1");
  app.handleKey(ch("1"));
  await waitFor(() => fake.agent(ada.id).answers?.length === 1, "detached answer");
  assert.deepEqual(fake.agent(ada.id).answers[0].answers, { q: ["Sí"] });
  await waitFor(() => app.promptSession === null, "prompt closed");
  await settle(app);
  assert.equal(fake.agent(ada.id).status, "ready");
  assert.equal(app.view().prompt, null);
  assert.equal(app.revealDetached, false);
  // Answering a detached question does not mark the agent as done.
  await app.pollOnce();
  const last = decoded(frames).filter((record) => record.id === undefined).at(-1);
  assert.equal(last.state, "idle");
});

test("readonly mode blocks prompt and approval answers", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent(AGENT_A);
  fake.queuePrompt(ada.id, {
    requestId: "ro-prompt",
    questions: [{ id: "q", question: "¿?", options: [{ label: "Sí" }] }],
  });
  fake.queueApproval(ada.id, { requestId: "ro-approval", agentId: ada.id, kind: "command", command: "ls" });
  const { app } = makeHarness(t, fake, { config: { layout: "single" }, readonly: true });
  await app.start();
  // Approvals have priority over prompts in the UI.
  assert.equal(app.view().approval.requestId, "ro-approval");
  app.handleKey(ch("a"));
  assert.match(app.toast.text, /Read-only mode/u);
  assert.equal(fake.requestsTo("POST", /\/approvals\/ro-approval\/respond$/u).length, 0);
  app.handleKey(key("escape"));
  assert.equal(app.view().prompt.requestId, "ro-prompt");
  app.handleKey(ch("1"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(app.toast.text, /Read-only mode/u);
  assert.equal(fake.requestsTo("POST", /\/prompts\/ro-prompt\/answer$/u).length, 0);
  assert.equal(fake.agent(ada.id).answers, undefined);
});

test("approval flow: accept, decline, postpone, failure and key blocking", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent({ ...AGENT_A, status: "ready" });
  const approval = (requestId, command = "npm test") => ({
    requestId,
    agentId: ada.id,
    threadId: "thread-1",
    turnId: "turn-1",
    kind: "command",
    command,
    cwd: "/tmp/proyecto",
    reason: "Verificar",
    grantRoot: null,
    permissions: null,
  });
  fake.queueApproval(ada.id, approval("appr-1"));
  const { app, frames } = makeHarness(t, fake, { config: { layout: "single" } });
  await app.start();
  assert.equal(app.view().approval.requestId, "appr-1");
  assert.equal(app.view().approval.agentName, "Ada");
  assert.equal(decodeFrame(frames.at(-1)).state, "blocked");
  assert.equal(decodeFrame(frames.at(-1)).kind, "permission");

  // Other keys are consumed while an approval is visible.
  app.handleKey(ch("x"));
  app.handleKey(key("tab"));
  assert.equal(app.selectedId, ada.id);
  assert.equal(fake.requestsTo("POST", /\/respond$/u).length, 0);

  // Postpone with Escape, then reopen with Ctrl+A.
  app.handleKey(key("escape"));
  assert.equal(app.view().approval, null);
  assert.equal(app.view().hideApproval, true);
  assert.equal(app.selectedId, ada.id);
  app.handleKey(key("ctrl+a"));
  assert.equal(app.view().approval.requestId, "appr-1");

  // Failure keeps the approval visible for a retry.
  fake.approvalFailures = 1;
  app.handleKey(ch("A"));
  await waitFor(() => app.toast?.tone === "error", "approval error toast");
  assert.match(app.toast.text, /Could not answer the permission: approval failed/u);
  await settle(app);
  assert.equal(app.view().approval.requestId, "appr-1");
  assert.equal(ada.decisions, undefined);

  app.handleKey(ch("a"));
  await waitFor(() => ada.decisions?.length === 1, "approval accepted");
  assert.deepEqual(ada.decisions[0], { requestId: "appr-1", decision: "accept" });
  await waitFor(() => app.view().approval === null, "approval closed");
  assert.equal(app.toast.text, "Permission approved.");
  await settle(app);
  assert.equal(app.derived.get(ada.id), "working");
  assert.equal(decodeFrame(frames.at(-1)).state, "working");

  // Decline is case-insensitive.
  ada.status = "needs-person";
  fake.queueApproval(ada.id, approval("appr-2", "git push"));
  await app.pollOnce();
  assert.equal(app.view().approval.requestId, "appr-2");
  app.handleKey(ch("R"));
  await waitFor(() => ada.decisions?.length === 2, "approval declined");
  assert.deepEqual(ada.decisions[1], { requestId: "appr-2", decision: "decline" });
  await waitFor(() => app.view().approval === null, "approval closed");
  assert.equal(app.toast.text, "Permission rejected.");
});

test("Tab and Shift+Tab cycle agents in single mode and update OSC", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent(AGENT_A);
  const rex = fake.addAgent(AGENT_B);
  fake.addAgent(AGENT_C);
  fake.queueApproval(rex.id, { requestId: "rex-approval", agentId: rex.id, command: "make" });
  const { app, frames } = makeHarness(t, fake, { config: { layout: "single" }, agentRef: "Ada" });
  await app.start();
  assert.equal(app.selectedId, ada.id);
  assert.equal(app.view().mode, "single");
  const before = frames.length;

  app.handleKey(key("tab"));
  assert.equal(app.selectedId, rex.id);
  assert.equal(app.scrollOffset, 0);
  await settle(app);
  const rexFrame = decodeFrame(frames.at(-1));
  assert.equal(rexFrame.state, "blocked");
  assert.equal(rexFrame.msg, "Permission: make");
  assert.equal(rexFrame.title, "OpenBot · Rex");
  assert.equal(rexFrame.id, undefined);
  assert.ok(frames.length > before);

  app.handleKey(key("shift+tab"));
  assert.equal(app.selectedId, ada.id);
  await settle(app);
  assert.equal(decodeFrame(frames.at(-1)).state, "idle");

  app.handleKey(key("shift+tab"));
  assert.equal(app.selectedId, "agent-cccc");
  await settle(app);
  assert.equal(decodeFrame(frames.at(-1)).title, "OpenBot · Zoe");

  // No pending requests: the shortcuts only show a hint.
  app.handleKey(key("ctrl+g"));
  assert.match(app.toast.text, /No pending questions/u);
  app.handleKey(key("ctrl+a"));
  assert.match(app.toast.text, /No pending permissions/u);
});

test("temporary agent disappearance and late arrival follow agentRef in watch mode", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent(AGENT_A);
  const { app, frames } = makeHarness(t, fake, { config: { layout: "single" }, agentRef: "Rex" });
  await app.start();
  assert.equal(app.selectedId, null);
  assert.equal(app.view().selectedAgent, null);
  assert.equal(decodeFrame(frames.at(-1)).state, "clear");

  const rex = fake.addAgent(AGENT_B);
  await app.pollOnce();
  assert.equal(app.selectedId, rex.id);
  const single = decodeFrame(frames.at(-1));
  assert.equal(single.state, "idle");
  assert.equal(single.title, "OpenBot · Rex");

  // If Rex disappears, the pane must not jump to Ada.
  fake.agents.delete(rex.id);
  await app.pollOnce();
  assert.equal(app.selectedId, null);
  assert.equal(decodeFrame(frames.at(-1)).state, "clear");

  // Ada alone would be selected only when no agentRef is set.
  const other = makeHarness(t, fake, { config: { layout: "single" }, columns: 80 });
  await other.app.start();
  assert.equal(other.app.selectedId, "agent-aaaa");
});

test("Ctrl+B toggles the sidebar and switches between dashboard and single OSC records", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent(AGENT_A);
  fake.addAgent(AGENT_B);
  const { app, frames } = makeHarness(t, fake, { columns: 100 });
  await app.start();
  assert.equal(app.view().mode, "dashboard");
  assert.equal(frames.length, 3, "root plus two children");
  assert.equal(decodeFrame(frames[0]).id, undefined);
  assert.equal(decodeFrame(frames[1]).id, recordIdForAgent("agent-aaaa"));

  const mark = frames.length;
  app.handleKey(key("ctrl+b"));
  assert.equal(app.view().mode, "single");
  const afterToggle = decoded(frames.slice(mark));
  assert.equal(afterToggle[0].state, "clear");
  assert.equal(afterToggle.length, 2);
  assert.equal(afterToggle[1].state, "idle");
  assert.equal(afterToggle[1].id, undefined);
  assert.equal(afterToggle[1].title, "OpenBot · Ada");

  const mark2 = frames.length;
  app.handleKey(key("ctrl+b"));
  assert.equal(app.view().mode, "dashboard");
  const afterBack = decoded(frames.slice(mark2));
  assert.equal(afterBack[0].state, "clear");
  // The clear plus the root record and the two child records.
  assert.equal(afterBack.length, 4);
  assert.equal(afterBack[1].id, undefined);
  assert.equal(afterBack[2].id, recordIdForAgent("agent-aaaa"));
  assert.equal(afterBack[3].id, recordIdForAgent("agent-bbbb"));
});

test("auto layout depends on terminal width and clears old records on change", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent(AGENT_A);
  fake.addAgent(AGENT_B);
  const { app, frames } = makeHarness(t, fake, { columns: 100 });
  await app.start();
  assert.equal(app.view().mode, "dashboard");
  assert.equal(frames.length, 3);

  const mark = frames.length;
  app.terminalWidth = 50;
  await app.pollOnce();
  assert.equal(app.view().mode, "single");
  const resized = decoded(frames.slice(mark));
  assert.equal(resized[0].state, "clear");
  assert.equal(resized.at(-1).title, "OpenBot · Ada");
  assert.equal(resized.at(-1).id, undefined);

  const mark2 = frames.length;
  app.terminalWidth = 90;
  await app.pollOnce();
  assert.equal(app.view().mode, "dashboard");
  const grown = decoded(frames.slice(mark2));
  assert.equal(grown[0].state, "clear");
  assert.equal(grown[1].id, undefined);
  assert.equal(grown.length, 4);

  app.config.layout = "single";
  app.terminalWidth = 200;
  assert.equal(app.view().mode, "single");
  app.config.layout = "dashboard";
  app.terminalWidth = 20;
  assert.equal(app.view().mode, "dashboard");
});

test("osc.agents=false emits only the root record and clears old children", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent(AGENT_A);
  fake.addAgent(AGENT_B);
  const { app, frames } = makeHarness(t, fake);
  await app.start();
  assert.equal(frames.length, 3);
  app.config.osc.agents = false;
  await app.pollOnce();
  const records = decoded(frames.slice(3));
  const cleared = records.filter((record) => record.state === "clear").map((record) => record.id).sort();
  assert.deepEqual(cleared, [recordIdForAgent("agent-aaaa"), recordIdForAgent("agent-bbbb")].sort());
  // The root record stays: only the child records are removed.
  assert.ok(!records.some((record) => record.state === "clear" && record.id === undefined));
  const count = frames.length;
  await app.pollOnce();
  assert.equal(frames.length, count);
});

test("disabled OSC reporter writes nothing", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent(AGENT_A);
  const { app, frames } = makeHarness(t, fake, { osc: false });
  await app.start();
  fake.agent("agent-aaaa").status = "working";
  await app.pollOnce();
  app.handleKey(key("ctrl+b"));
  assert.equal(frames.length, 0);
  assert.equal(app.view().oscEnabled, false);
});

test("connection failures keep the last records and recover cleanly", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent(AGENT_A);
  fake.failAgents = true;
  const { app, frames } = makeHarness(t, fake);
  await app.start();
  assert.equal(app.connection.ok, false);
  assert.match(app.connection.error, /agents unavailable/u);
  assert.equal(frames.length, 0, "no idle frame while disconnected");
  assert.equal(app.view().connection.ok, false);

  fake.failAgents = false;
  await app.pollOnce();
  assert.equal(app.connection.ok, true);
  // One agent produces a root record and one child record.
  assert.equal(frames.length, 2);
  assert.equal(decodeFrame(frames[0]).id, undefined);
  assert.equal(decodeFrame(frames[1]).id, recordIdForAgent(ada.id));
  ada.status = "working";
  await app.pollOnce();
  const last = decodeFrame(frames.at(-1));
  assert.equal(last.id, recordIdForAgent(ada.id));
  assert.equal(last.state, "working");
  const count = frames.length;

  fake.failAgents = true;
  await app.pollOnce();
  assert.equal(app.connection.ok, false);
  assert.equal(frames.length, count, "no new frames while disconnected");
  fake.failAgents = false;
  await app.pollOnce();
  assert.equal(app.connection.ok, true);
  assert.equal(frames.length, count, "same state after reconnect is not repeated");
});

test("a pending failure keeps previous pending data and the conversation error keeps the transcript", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent(AGENT_A);
  fake.startConversationMessage(ada.id, makeConversationMessage("assistant", "Hola"));
  const { app } = makeHarness(t, fake, { config: { layout: "single" } });
  await app.start();
  assert.equal(app.view().messages.length, 1);
  let pendingCalls = 0;
  let conversationCalls = 0;
  const realApi = app.api;
  const flaky = {
    listAgents: () => realApi.listAgents(),
    getPending: async (id) => {
      pendingCalls += 1;
      if (pendingCalls === 1) throw new Error("pending down");
      return { prompts: [], approvals: [], browserTakeovers: [] };
    },
    getConversation: async (id) => {
      conversationCalls += 1;
      if (conversationCalls === 1) throw new Error("conversation down");
      return { messages: [{ id: "m2", author: "assistant", text: "De nuevo" }] };
    },
    getDelivery: (id, deliveryId) => realApi.getDelivery(id, deliveryId),
  };
  app.api = flaky;
  await app.pollOnce();
  // The pending call failed, so the last known pending data is kept.
  assert.equal(app.pendingByAgent.get(ada.id).approvals.length, 0);
  assert.equal(app.view().messages.length, 1, "previous transcript kept");
  assert.equal(app.connection.ok, true);
  await app.pollOnce();
  assert.equal(app.view().messages[0].text, "De nuevo");
});

test("input editing keys, paste cleanup, scrolling and history", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent(AGENT_A);
  const { app } = makeHarness(t, fake, { config: { layout: "single" } });
  await app.start();

  type(app, "hola");
  assert.equal(app.input.text, "hola");
  assert.equal(app.input.cursor, 4);
  app.handleKey(key("home"));
  assert.equal(app.input.cursor, 0);
  app.handleKey(key("right"));
  assert.equal(app.input.cursor, 1);
  app.handleKey(key("left"));
  assert.equal(app.input.cursor, 0);
  app.handleKey(key("end"));
  assert.equal(app.input.cursor, 4);
  type(app, " mundo");
  assert.equal(app.input.text, "hola mundo");

  app.handleKey(key("backspace"));
  assert.equal(app.input.text, "hola mund");
  app.input.cursor = 5;
  app.handleKey(key("delete"));
  assert.equal(app.input.text, "hola und");
  app.handleKey(key("ctrl+u"));
  assert.equal(app.input.text, "und");
  assert.equal(app.input.cursor, 0);
  app.handleKey(key("ctrl+k"));
  assert.equal(app.input.text, "");
  app.input.text = "hola mundo cruel";
  app.input.cursor = app.input.text.length;
  app.handleKey(key("ctrl+w"));
  assert.equal(app.input.text, "hola mundo ");
  assert.equal(app.input.cursor, 11);
  app.handleKey(key("ctrl+j"));
  assert.equal(app.input.text, "hola mundo \n");
  app.handleKey(key("home"));
  type(app, "> ");
  assert.equal(app.input.text, "> hola mundo \n");

  app.input.text = "";
  app.input.cursor = 0;
  app.handleKey({ name: "paste", text: "linea1\r\nlinea2\tfin\x00\x1b[31m" });
  assert.equal(app.input.text, "linea1\nlinea2  fin[31m");
  assert.equal(app.input.cursor, app.input.text.length);

  app.input.text = "";
  app.input.cursor = 0;
  app.pageSize = 5;
  app.handleKey(key("alt+up"));
  assert.equal(app.scrollOffset, 1);
  app.handleKey(key("pageup"));
  assert.equal(app.scrollOffset, 6);
  app.handleKey(key("alt+down"));
  assert.equal(app.scrollOffset, 5);
  app.handleKey(key("pagedown"));
  assert.equal(app.scrollOffset, 0);
  app.handleKey(key("pagedown"));
  assert.equal(app.scrollOffset, 0);
  app.scrollOffset = 7;
  app.handleKey(key("escape"));
  assert.equal(app.scrollOffset, 0);

  // History recalls sent messages; Up on empty input opens the last one.
  app.input.text = "uno";
  app.input.cursor = 3;
  await app.submitMessage();
  await settle(app);
  app.input.text = "dos";
  app.input.cursor = 3;
  await app.submitMessage();
  await settle(app);
  assert.deepEqual(app.input.history, ["uno", "dos"]);
  app.handleKey(key("up"));
  assert.equal(app.input.text, "dos");
  app.handleKey(key("up"));
  assert.equal(app.input.text, "uno");
  app.handleKey(key("up"));
  assert.equal(app.input.text, "uno");
  app.handleKey(key("down"));
  assert.equal(app.input.text, "dos");
  app.handleKey(key("down"));
  assert.equal(app.input.text, "");
  assert.equal(app.input.historyIndex, null);

  // Typing a draft and then browsing history restores the draft.
  type(app, "borrador");
  app.handleKey(key("up"));
  assert.equal(app.input.text, "dos");
  app.handleKey(key("down"));
  assert.equal(app.input.text, "borrador");
  app.handleKey(key("enter"));
  await waitFor(() => fake.requestsTo("POST", /\/messages$/u).length === 3, "draft sent");
  await settle(app);
  assert.deepEqual(app.input.history, ["uno", "dos", "borrador"]);
});

test("quit keys call the quit handler and input editing stops after submit while sending", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent(AGENT_A);
  let release = () => {};
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  fake.onMessage = async () => {
    await blocked;
    return null;
  };
  const { app } = makeHarness(t, fake, { config: { layout: "single" } });
  await app.start();
  let quit = 0;
  app.quitHandler = () => {
    quit += 1;
  };
  app.handleKey(key("ctrl+c"));
  app.handleKey(key("ctrl+q"));
  assert.equal(quit, 2);

  app.insertText("primero");
  const first = app.submitMessage();
  assert.equal(app.sending, true);
  app.insertText("segundo");
  await app.submitMessage();
  assert.equal(app.input.text, "segundo", "second send waits while the first is in flight");
  release();
  await first;
  assert.equal(app.sending, false);
  await settle(app);
  assert.equal(fake.requestsTo("POST", /\/messages$/u).length, 1);
  assert.equal(fake.agent("agent-aaaa").messages.filter((message) => message.author === "user").length, 1);
});

test("Ctrl+V attaches a clipboard screenshot and sends it with the message", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent({ ...AGENT_A, status: "ready" });
  const base = new OpenBotApi({ directory: fake.directory });
  const uploads = [];
  const sends = [];
  const api = {
    supportsDelivery: false,
    listAgents: (...args) => base.listAgents(...args),
    getPending: (...args) => base.getPending(...args),
    getConversation: (...args) => base.getConversation(...args),
    uploadAttachment: async (file) => {
      uploads.push(file);
      return {
        id: "att-1",
        name: file.name,
        size: file.bytes.length,
        kind: "image",
        mimeType: file.mimeType,
      };
    },
    sendMessage: async (...args) => {
      sends.push(args);
      return { messageId: "message-sent-1", deliveries: [] };
    },
  };
  const { app } = makeHarness(t, fake, { api });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  app.readClipboardImage = async () => ({
    name: "screenshot-20261228-120000.png",
    mimeType: "image/png",
    bytes: png,
    size: png.length,
  });
  await app.start();
  assert.equal(app.handleKey(key("ctrl+v")), true);
  await waitFor(() => app.pendingAttachments.length === 1, "clipboard attachment");
  assert.equal(app.pendingAttachments[0].name, "screenshot-20261228-120000.png");
  assert.match(app.toast.text, /Screenshot attached: screenshot-20261228-120000\.png/u);
  assert.equal(app.view().attachments.length, 1);

  app.handleKey(key("enter"));
  await waitFor(() => sends.length === 1 && !app.sending, "message send");
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].name, "screenshot-20261228-120000.png");
  assert.equal(uploads[0].mimeType, "image/png");
  assert.deepEqual(uploads[0].bytes, png);
  assert.equal(sends[0][0], ada.id);
  assert.equal(sends[0][1], "");
  assert.deepEqual(sends[0][3], { attachmentDraftIds: ["att-1"] });
  assert.equal(app.pendingAttachments.length, 0);
});

test("Ctrl+V with empty input keeps the screenshot pending and Backspace removes it", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ ...AGENT_A, status: "ready" });
  const { app } = makeHarness(t, fake);
  app.readClipboardImage = async () => ({
    name: "shot.png",
    mimeType: "image/png",
    bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    size: 8,
  });
  await app.start();
  app.handleKey(key("ctrl+v"));
  await waitFor(() => app.pendingAttachments.length === 1, "clipboard attachment");
  app.handleKey(key("backspace"));
  assert.equal(app.pendingAttachments.length, 0);
  assert.match(app.toast.text, /Attachment removed: shot\.png/u);
});

test("local mode rejects a pasted screenshot with a clear error", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ ...AGENT_A, status: "ready" });
  const { app } = makeHarness(t, fake);
  app.readClipboardImage = async () => ({
    name: "shot.png",
    mimeType: "image/png",
    bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    size: 8,
  });
  await app.start();
  app.handleKey(key("ctrl+v"));
  await waitFor(() => app.pendingAttachments.length === 1, "clipboard attachment");
  app.insertText("look");
  app.handleKey(key("enter"));
  await waitFor(() => !app.sending && app.toast && /upload/iu.test(app.toast.text), "upload error");
  assert.match(app.toast.text, /Could not upload the image:.*remote mode/iu);
  // The message and attachment come back so the user can retry in remote mode.
  assert.equal(app.input.text, "look");
  assert.equal(app.pendingAttachments.length, 1);
});

test("an image path pasted or typed in the draft becomes an attachment", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent({ ...AGENT_A, status: "ready" });
  const base = new OpenBotApi({ directory: fake.directory });
  const uploads = [];
  const sends = [];
  const api = {
    supportsDelivery: false,
    listAgents: (...args) => base.listAgents(...args),
    getPending: (...args) => base.getPending(...args),
    getConversation: (...args) => base.getConversation(...args),
    uploadAttachment: async (file) => {
      uploads.push(file);
      return {
        id: `att-${uploads.length}`,
        name: file.name,
        size: file.bytes.length,
        kind: "image",
        mimeType: file.mimeType,
        previewKind: "image",
      };
    },
    sendMessage: async (...args) => {
      sends.push(args);
      return { messageId: "message-sent-1", deliveries: [] };
    },
  };
  const { app } = makeHarness(t, fake, { api });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 8]);
  const route = "/Users/demo/Library/Application Support/raycast/file-abc.png";
  app.readImageFile = async (path) => {
    assert.equal(path, route);
    return { name: "file-abc.png", mimeType: "image/png", bytes: png, size: png.length };
  };
  await app.start();
  app.insertText(`probando screenshot '${route}'`);
  app.handleKey(key("enter"));
  await waitFor(() => sends.length === 1 && !app.sending, "message send");
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].name, "file-abc.png");
  assert.equal(sends[0][0], ada.id);
  assert.equal(sends[0][1], "probando screenshot");
  assert.deepEqual(sends[0][3], { attachmentDraftIds: ["att-1"] });
  assert.equal(app.input.text, "");
  assert.equal(app.pendingAttachments.length, 0);
});

test("a draft path that is not an image stays as text", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ ...AGENT_A, status: "ready" });
  const base = new OpenBotApi({ directory: fake.directory });
  const sends = [];
  const api = {
    supportsDelivery: false,
    listAgents: (...args) => base.listAgents(...args),
    getPending: (...args) => base.getPending(...args),
    getConversation: (...args) => base.getConversation(...args),
    sendMessage: async (...args) => {
      sends.push(args);
      return { messageId: "message-sent-1", deliveries: [] };
    },
  };
  const { app } = makeHarness(t, fake, { api });
  app.readImageFile = async () => null;
  await app.start();
  app.insertText("mira /tmp/faltante.png despues");
  app.handleKey(key("enter"));
  await waitFor(() => sends.length === 1 && !app.sending, "message send");
  assert.equal(sends[0][1], "mira /tmp/faltante.png despues");
  assert.equal(app.input.text, "");
});

test("Shift+Enter inserts a newline instead of sending", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ ...AGENT_A, status: "ready" });
  const { app } = makeHarness(t, fake);
  await app.start();
  app.insertText("linea uno");
  app.handleKey(key("shift+enter"));
  app.insertText("linea dos");
  assert.equal(app.input.text, "linea uno\nlinea dos");
  assert.equal(app.sending, false);
  app.handleKey(key("ctrl+j"));
  assert.equal(app.input.text, "linea uno\nlinea dos\n");
});

test("agent waits surface in the view and the transcript", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent({ ...AGENT_A, status: "working" });
  const base = new OpenBotApi({ directory: fake.directory });
  const api = {
    supportsDelivery: false,
    listAgents: (...args) => base.listAgents(...args),
    getPending: (...args) => base.getPending(...args),
    getConversation: (...args) => base.getConversation(...args),
    getAgentWaits: async (agentId) =>
      agentId === ada.id
        ? {
            waits: [{ id: "wait-1", agentId: ada.id, note: "Waiting for Rex", requestText: "pasame el numero", wokenAt: null }],
            supported: true,
          }
        : { waits: [], supported: true },
  };
  const { app } = makeHarness(t, fake, { api });
  await app.start();
  await settle(app);
  const waits = app.view().waitsByAgent.get(ada.id);
  assert.equal(waits.length, 1);
  assert.equal(waits[0].note, "Waiting for Rex");
  const frame = renderFrame(app.view(), 100, 30);
  assert.match(plain(frame.lines).join("\n"), /Waiting for another agent \(1\): Waiting for Rex/u);
});

function plain(lines) {
  return lines.map((line) => stripAnsi(line));
}

test("a streaming thinking block renders after messages that arrived during the turn", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ ...AGENT_A, status: "working" });
  const { app } = makeHarness(t, fake);
  await app.start();
  await settle(app);
  app.serverRows.set("agent-aaaa", [
    { id: "u1", role: "user", label: "You", text: "mensaje que arranca el turno", createdAt: "2026-12-28T12:00:00Z" },
    { id: "thinking:t1", kind: "thinking", role: "assistant", label: "Ada", text: "razonando", createdAt: "2026-12-28T12:00:01Z", streaming: true },
    { id: "u2", role: "user", label: "You", text: "mensaje llegado durante el turno", createdAt: "2026-12-28T12:00:02Z" },
  ]);
  const texts = app.view().messages.map((row) => row.text);
  assert.equal(texts.at(-1), "razonando");
  // A finished thinking block keeps its chronological place.
  app.serverRows.set("agent-aaaa", [
    { id: "u1", role: "user", label: "You", text: "mensaje que arranca el turno", createdAt: "2026-12-28T12:00:00Z" },
    { id: "thinking:t1", kind: "thinking", role: "assistant", label: "Ada", text: "razonando", createdAt: "2026-12-28T12:00:01Z", streaming: false },
    { id: "u2", role: "user", label: "You", text: "mensaje llegado durante el turno", createdAt: "2026-12-28T12:00:02Z" },
  ]);
  const settled = app.view().messages.map((row) => row.text);
  assert.equal(settled[1], "razonando");
});
