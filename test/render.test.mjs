import test from "node:test";
import assert from "node:assert/strict";
import { draftCursor, renderFrame, wrapDraft } from "../src/render.mjs";
import { normalizeConfig, resolveColors } from "../src/config.mjs";
import { displayWidth, stripAnsi } from "../src/text.mjs";

const NOW = Date.parse("2026-12-27T12:00:30.000Z");

const AGENTS = [
  { id: "agent-1", name: "Desarrollador", status: "working", turnStartedAt: "2026-12-27T11:59:00.000Z", queuedMessages: 0 },
  { id: "agent-2", name: "Diseñador", status: "needs-person", turnStartedAt: null, queuedMessages: 0 },
  { id: "agent-3", name: "Investigador", status: "ready", turnStartedAt: null, queuedMessages: 1 },
];

function makeView(overrides = {}) {
  const rawConfig = { theme: "mono", ...(overrides.rawConfig ?? {}) };
  const config = normalizeConfig(rawConfig).config;
  const colors = resolveColors(config, overrides.env ?? {});
  const agents = overrides.agents ?? AGENTS;
  const selectedId = overrides.selectedId ?? agents[0]?.id ?? null;
  const selectedAgent = agents.find((agent) => agent.id === selectedId) ?? null;
  const emptyPending = { prompts: [], approvals: [], browserTakeovers: [] };
  const pendingByAgent = overrides.pendingByAgent ?? new Map(agents.map((agent) => [agent.id, emptyPending]));
  const statuses = new Map([
    ["agent-1", "working"],
    ["agent-2", "needs-person"],
    ["agent-3", "ready"],
  ]);
  return {
    config,
    colors,
    mode: overrides.mode ?? "dashboard",
    agents,
    pendingByAgent,
    selectedId,
    selectedAgent,
    pendingForSelected: pendingByAgent.get(selectedId) ?? emptyPending,
    connection: { ok: true, error: null },
    historySupported: true,
    messages: [],
    scrollOffset: 0,
    input: { text: "", cursor: 0 },
    prompt: null,
    approval: null,
    hideApproval: false,
    hidePrompt: false,
    toast: null,
    sending: false,
    oscEnabled: true,
    derivedStatus: (id) => statuses.get(id) ?? "ready",
    now: NOW,
    ...overrides,
  };
}

function plain(lines) {
  return lines.map((line) => stripAnsi(line));
}

function assertFrameInvariants(frame, width, height) {
  assert.equal(frame.lines.length, height);
  frame.lines.forEach((line, index) => {
    const w = displayWidth(line);
    assert.ok(w <= width, `line ${index} is ${w} wide, max ${width}: ${JSON.stringify(stripAnsi(line))}`);
  });
  if (frame.cursor) {
    assert.ok(frame.cursor.row >= 1 && frame.cursor.row <= height - 2, `cursor row ${frame.cursor.row}`);
    assert.ok(frame.cursor.col >= 0 && frame.cursor.col < width, `cursor col ${frame.cursor.col}`);
  }
}

test("wrapDraft and draftCursor model hard wrapping and newlines", () => {
  assert.deepEqual(wrapDraft("hola mundo", 6), ["hola m", "undo"]);
  assert.deepEqual(wrapDraft("a\nb", 10), ["a", "b"]);
  assert.deepEqual(wrapDraft("", 10), [""]);
  assert.deepEqual(wrapDraft("中文x", 2), ["中", "文", "x"]);
  assert.deepEqual(draftCursor("hola mundo", 10, 6), { rowIndex: 1, col: 4 });
  assert.deepEqual(draftCursor("hola mundo", 5, 6), { rowIndex: 0, col: 5 });
  assert.deepEqual(draftCursor("a\nb", 3, 10), { rowIndex: 1, col: 1 });
});

test("dashboard frame fits the terminal at many sizes", () => {
  for (const [width, height] of [
    [100, 30],
    [80, 24],
    [68, 20],
    [60, 18],
    [40, 12],
    [20, 6],
    [120, 40],
  ]) {
    const frame = renderFrame(makeView({ messages: [{ id: "m1", role: "assistant", label: "Desarrollador", text: "Una respuesta larga ".repeat(20) }] }), width, height);
    assertFrameInvariants(frame, width, height);
  }
});

test("header shows counts, connection and OSC state in dashboard mode", () => {
  const frame = renderFrame(makeView(), 100, 24);
  const header = stripAnsi(frame.lines[0]);
  assert.match(header, /OpenBot Terminal/u);
  assert.match(header, /◐ 1 working/u);
  assert.match(header, /▲ 1 waiting/u);
  assert.match(header, /✓ 1 ready/u);
  assert.match(header, /● connected/u);
  assert.match(header, /OSC 7501/u);
  assert.equal(displayWidth(frame.lines[0]), 100);
});

test("header shows disconnected state and omits OSC when disabled", () => {
  const view = makeView({ connection: { ok: false, error: "sin red" }, oscEnabled: false });
  const header = stripAnsi(renderFrame(view, 100, 24).lines[0]);
  assert.match(header, /○ disconnected/u);
  assert.doesNotMatch(header, /OSC 7501/u);
});

test("narrow header falls back to one plain line", () => {
  const frame = renderFrame(makeView({ mode: "single", selectedId: "agent-2" }), 30, 20);
  const header = stripAnsi(frame.lines[0]);
  assert.ok(displayWidth(frame.lines[0]) <= 30);
  assert.equal(displayWidth(header), 30);
  assert.match(header, /OpenBot Terminal/u);
});

test("wide dashboard shows the sidebar, narrow panes hide it", () => {
  const wide = plain(renderFrame(makeView({ rawConfig: { sidebarWidth: 36 } }), 100, 24).lines);
  assert.ok(wide.some((line) => line.includes("Agents (3)")));
  assert.ok(wide.some((line) => line.includes("Desarrollador") && line.includes("working 1m")));
  assert.ok(wide.some((line) => line.includes("Diseñador") && line.includes("▲")));
  assert.ok(wide.some((line) => line.includes("Investigador") && line.includes("ready")));

  const narrow = plain(renderFrame(makeView({ mode: "single" }), 60, 24).lines);
  assert.ok(!narrow.some((line) => line.includes("Agents (3)")));
  assert.ok(narrow.some((line) => line.includes("Desarrollador")));
  const wideSingle = plain(renderFrame(makeView({ mode: "single" }), 90, 24).lines);
  assert.ok(wideSingle[0].includes("Desarrollador") && wideSingle[0].includes("◐"));
  // Even in dashboard mode, very narrow panes drop the sidebar.
  const forced = plain(renderFrame(makeView({ mode: "dashboard" }), 60, 24).lines);
  assert.ok(!forced.some((line) => line.includes("Agents (3)")));
});

test("single-mode header shows the selected agent and glyph", () => {
  const frame = renderFrame(makeView({ mode: "single", selectedId: "agent-2" }), 90, 24);
  const header = stripAnsi(frame.lines[0]);
  assert.match(header, /▲ Diseñador/u);
  assert.doesNotMatch(header, /1 working/u);
});

test("sidebar windows around the selected agent and shows position", () => {
  const many = Array.from({ length: 30 }, (_, index) => ({
    id: `agent-${index}`,
    name: `Agente ${index}`,
    status: "ready",
    turnStartedAt: null,
    queuedMessages: 0,
  }));
  const view = makeView({
    agents: many,
    selectedId: "agent-29",
    pendingByAgent: new Map(many.map((agent) => [agent.id, { prompts: [], approvals: [], browserTakeovers: [] }])),
    derivedStatus: () => "ready",
  });
  const sidebar = plain(renderFrame(view, 100, 16).lines)
    .map((line) => line.split("│")[0])
    .join("\n");
  assert.match(sidebar, /Agente 29/u);
  assert.ok(sidebar.includes("30/30"));
  assert.doesNotMatch(sidebar, /Agente 0(?!\d)/u);
  assert.match(sidebar, /30\/30 · Tab to switch/u);
});

test("empty conversation shows a helpful message for each state", () => {
  const withAgents = plain(renderFrame(makeView(), 100, 24).lines).join("\n");
  assert.match(withAgents, /No messages with Desarrollador yet\. Type below and press Enter\./u);
  const noAgents = plain(
    renderFrame(makeView({ agents: [], selectedId: null, mode: "single" }), 80, 20).lines,
  ).join("\n");
  assert.match(noAgents, /No agent has Local scripts enabled/u);
  assert.match(noAgents, /no agent/u);
});

test("transcript renders authors, statuses and the history banner", () => {
  const messages = [
    { id: "m1", role: "user", label: "Tú", text: "Hola" },
    { id: "m2", role: "assistant", label: "Desarrollador", text: "Buenas", streaming: true },
    { id: "m3", role: "assistant", label: "Desarrollador", text: "Error", failed: true },
    { id: "m4", role: "user", label: "Tú", text: "Enviando", pending: true },
    { id: "m5", role: "system", label: "Sistema", text: "Nota del sistema" },
  ];
  const lines = plain(renderFrame(makeView({ messages, historySupported: false }), 100, 30).lines);
  const text = lines.join("\n");
  assert.match(text, /Your version of OpenBot does not expose this agent's history/u);
  assert.match(text, /› Tú/u);
  assert.match(text, /◆ Desarrollador · typing…/u);
  assert.match(text, /◆ Desarrollador · not sent/u);
  assert.match(text, /› Tú · sending…/u);
  assert.match(text, /· Nota del sistema/u);
  assert.match(text, /Hola/u);
});

test("long messages wrap inside the chat column and scroll with offset", () => {
  const messages = Array.from({ length: 12 }, (_, index) => ({
    id: `m${index}`,
    role: index % 2 === 0 ? "user" : "assistant",
    label: index % 2 === 0 ? "Tú" : "Desarrollador",
    text: `Mensaje ${index} ${"palabra ".repeat(15)}`,
  }));
  const view = makeView({ messages, mode: "single" });
  const bottom = plain(renderFrame(view, 50, 20).lines).join("\n");
  assert.ok(bottom.includes("Mensaje 11"));
  assert.ok(!bottom.includes("Mensaje 0 "));
  const scrolled = plain(renderFrame({ ...view, scrollOffset: 40 }, 50, 20).lines).join("\n");
  assert.ok(!scrolled.includes("Mensaje 11"));
  assert.ok(scrolled.includes("Mensaje 1 "));
  assert.ok(scrolled.includes("scroll -40"));
  // Huge offsets are clamped in the footer.
  const clamped = plain(renderFrame({ ...view, scrollOffset: 100000 }, 50, 20).lines).join("\n");
  assert.ok(clamped.includes("Mensaje 0 "));
  assert.match(clamped, /scroll -\d+/u);
});

test("input box shows the placeholder, text, cursor and grows with new lines", () => {
  const empty = renderFrame(makeView({ mode: "single" }), 60, 20);
  const emptyText = plain(empty.lines).join("\n");
  assert.match(emptyText, /Message to Desarrollador/u);
  assert.match(emptyText, /Type a message and press Enter…/u);
  assert.ok(empty.cursor);
  const cursorLine = stripAnsi(empty.lines[empty.cursor.row]);
  assert.ok(cursorLine.startsWith("│ › "));
  assert.equal(empty.cursor.col, 4);

  const typed = renderFrame(
    makeView({ mode: "single", input: { text: "hola mundo", cursor: 4 } }),
    60,
    20,
  );
  const text = plain(typed.lines).join("\n");
  assert.match(text, /› hola mundo/u);
  assert.ok(typed.cursor);
  // Cursor is after "hola": 4 border/prefix columns + 4 characters.
  assert.equal(typed.cursor.col, 8);
  assert.ok(stripAnsi(typed.lines[typed.cursor.row]).includes("› hola mundo"));
});

test("multi-line draft keeps the cursor visible within four input rows", () => {
  const text = "línea 1\nlínea 2\nlínea 3\nlínea 4\nlínea 5\nlínea 6";
  const frame = renderFrame(makeView({ mode: "single", input: { text, cursor: text.length } }), 60, 24);
  assertFrameInvariants(frame, 60, 24);
  const textFrame = plain(frame.lines).join("\n");
  assert.match(textFrame, /línea 6/u);
  assert.ok(frame.cursor);
  const cursorLine = stripAnsi(frame.lines[frame.cursor.row]);
  assert.match(cursorLine, /› línea 6/u);
  // The footer stays on the last row.
  assert.match(plain(frame.lines).at(-1), /PgUp\/PgDn/u);
});

test("readonly mode replaces the input box", () => {
  const config = normalizeConfig({ readonly: true }).config;
  const frame = renderFrame(makeView({ mode: "single", config }), 70, 20);
  const text = plain(frame.lines).join("\n");
  assert.match(text, /Read-only mode/u);
  assert.equal(frame.cursor, null);
  assert.doesNotMatch(text, /Message to/u);
});

test("prompt panel renders a single-choice question", () => {
  const prompt = {
    requestId: "p1",
    qIndex: 0,
    answers: {},
    selection: 1,
    multi: new Set(),
    text: "",
    cursor: 0,
    questions: [
      {
        id: "build",
        header: "Build",
        question: "¿Cuál build querés?",
        detail: "Solo se compila uno.",
        options: [
          { label: "Debug", description: "Con símbolos" },
          { label: "Release", description: "Optimizado" },
        ],
      },
    ],
    question: null,
    requiresOpenBot: false,
    multiSelect: false,
  };
  prompt.question = prompt.questions[0];
  const frame = renderFrame(makeView({ mode: "single", prompt }), 70, 24);
  assertFrameInvariants(frame, 70, 24);
  const text = plain(frame.lines).join("\n");
  assert.match(text, /Question from Desarrollador/u);
  assert.match(text, /Build/u);
  assert.match(text, /¿Cuál build querés\?/u);
  assert.match(text, /Solo se compila uno\./u);
  assert.match(text, /1\) Debug/u);
  assert.match(text, /2\) Release/u);
  assert.match(text, /▸ +2\) Release/u);
  assert.match(text, /Con símbolos/u);
  assert.match(text, /↑↓ choose · 1-9 answer · Enter send · Esc postpone/u);
  assert.equal(frame.cursor, null);
});

test("prompt panel renders multi-select and question counters", () => {
  const question = {
    id: "days",
    question: "¿Qué días?",
    multiSelect: true,
    options: [{ label: "Lunes" }, { label: "Martes" }, { label: "Miércoles" }],
  };
  const prompt = {
    requestId: "p2",
    qIndex: 1,
    answers: { first: ["x"] },
    selection: 2,
    multi: new Set([0, 2]),
    text: "",
    cursor: 0,
    questions: [{ id: "first", question: "Primera", options: [{ label: "x" }] }, question],
    question,
    requiresOpenBot: false,
    multiSelect: true,
  };
  const text = plain(renderFrame(makeView({ mode: "single", prompt }), 70, 26).lines).join("\n");
  assert.match(text, /Question from Desarrollador \(2\/2\)/u);
  assert.match(text, /\[x\] Lunes/u);
  assert.match(text, /\[ \] Martes/u);
  assert.match(text, /\[x\] Miércoles/u);
  assert.match(text, /↑↓ move · Space toggle · Enter send · Esc postpone/u);
});

test("prompt panel renders typed answers with a cursor", () => {
  const question = { id: "why", question: "¿Por qué?", options: null };
  const prompt = {
    requestId: "p3",
    qIndex: 0,
    answers: {},
    selection: 0,
    multi: new Set(),
    text: "porque sí",
    cursor: 6,
    questions: [question],
    question,
    requiresOpenBot: false,
    multiSelect: false,
  };
  const frame = renderFrame(makeView({ mode: "single", prompt }), 70, 22);
  assertFrameInvariants(frame, 70, 22);
  const text = plain(frame.lines).join("\n");
  assert.match(text, /¿Por qué\?/u);
  assert.match(text, /› porque▏ sí/u);
  assert.match(text, /Enter answer · Esc postpone/u);
  assert.ok(frame.cursor);
  const cursorLine = stripAnsi(frame.lines[frame.cursor.row]);
  assert.equal(cursorLine.indexOf("▏"), frame.cursor.col);
});

test("prompt panel explains requests that need OpenBot", () => {
  const prompt = {
    requestId: "p4",
    qIndex: 0,
    answers: {},
    selection: 0,
    multi: new Set(),
    text: "",
    cursor: 0,
    questions: [],
    question: null,
    requiresOpenBot: true,
    multiSelect: false,
  };
  const frame = renderFrame(makeView({ mode: "single", prompt }), 70, 20);
  const text = plain(frame.lines).join("\n");
  assert.match(text, /Answer it\s+from OpenBot/u);
  assert.match(text, /Esc to postpone/u);
  assert.equal(frame.cursor, null);
});

test("approval panel shows full details and decision keys", () => {
  const approval = {
    requestId: "a1",
    kind: "command",
    command: "git push --force\x1b[31m origin main",
    cwd: "/home/ada/proyecto",
    reason: "Publicar la rama",
    grantRoot: "/home/ada/proyecto",
    permissions: { network: true },
    agentName: "Desarrollador",
  };
  const frame = renderFrame(makeView({ mode: "single", approval }), 80, 26);
  assertFrameInvariants(frame, 80, 26);
  const text = plain(frame.lines).join("\n");
  assert.match(text, /Permission required by Desarrollador/u);
  assert.match(text, /Type: command/u);
  assert.match(text, /Command: git push --force\[31m origin main/u);
  assert.match(text, /Folder: \/home\/ada\/proyecto/u);
  assert.match(text, /Reason: Publicar la rama/u);
  assert.match(text, /Writes in: \/home\/ada\/proyecto/u);
  assert.match(text, /Permissions: \{"network":true\}/u);
  assert.match(text, /\[A\] Approve/u);
  assert.match(text, /\[R\] Reject/u);
  assert.match(text, /\[Esc\] Postpone/u);
  assert.match(text, /A approve · R reject · Esc postpone/u);
  assert.equal(frame.cursor, null);
  // No input box while a decision is pending.
  assert.doesNotMatch(text, /Message to/u);
});

test("hidden prompts and approvals show reminder lines", () => {
  const pending = {
    prompts: [{ requestId: "p1", questions: [{ id: "q", question: "¿?" }] }],
    approvals: [{ requestId: "a1", command: "ls" }],
    browserTakeovers: [],
  };
  const view = makeView({ mode: "single", pendingForSelected: pending, hideApproval: true, hidePrompt: true });
  const text = plain(renderFrame(view, 80, 24).lines).join("\n");
  assert.match(text, /▲ 1 question\(s\) waiting · Ctrl\+G to answer/u);
  assert.match(text, /▲ 1 permission\(s\) waiting · Ctrl\+A to review/u);
  // With both kinds pending, the footer points to approvals first.
  assert.match(text, /1 pending permission\(s\) · Ctrl\+A/u);

  const promptOnly = makeView({
    mode: "single",
    pendingForSelected: { prompts: pending.prompts, approvals: [], browserTakeovers: [] },
    hidePrompt: true,
  });
  const promptText = plain(renderFrame(promptOnly, 80, 24).lines).join("\n");
  assert.match(promptText, /1 pending question\(s\) · Ctrl\+G/u);
});

test("toasts, connection errors and sending indicators appear above the input", () => {
  const view = makeView({
    mode: "single",
    toast: { text: "Mensaje enviado", tone: "ok" },
    sending: true,
    connection: { ok: false, error: "OpenBot no responde" },
  });
  const frame = renderFrame(view, 70, 24);
  assertFrameInvariants(frame, 70, 24);
  const text = plain(frame.lines).join("\n");
  assert.match(text, /Mensaje enviado/u);
  assert.match(text, /Sending…/u);
  assert.match(text, /No connection: OpenBot no responde/u);

  const errored = plain(
    renderFrame(makeView({ mode: "single", toast: { text: "Falló", tone: "error" } }), 70, 24).lines,
  ).join("\n");
  assert.match(errored, /Falló/u);
});

test("very small terminals clip the bottom stack and keep the cursor valid", () => {
  const view = makeView({
    mode: "single",
    input: { text: "texto\nsegunda\ntercera", cursor: 22 },
    toast: { text: "aviso" },
    connection: { ok: false, error: "sin conexión" },
  });
  for (const [width, height] of [
    [20, 6],
    [30, 7],
    [40, 8],
  ]) {
    const frame = renderFrame(view, width, height);
    assertFrameInvariants(frame, width, height);
    assert.ok(frame.cursor, "cursor stays visible");
  }
});

test("default theme colors are applied when color is enabled", () => {
  const frame = renderFrame(makeView({ rawConfig: { theme: "default" } }), 100, 24);
  assert.ok(frame.lines[0].includes("\x1b["));
  assert.ok(frame.lines.join("\n").includes("\x1b["));
  assertFrameInvariants(frame, 100, 24);
  const mono = renderFrame(makeView(), 100, 24);
  // Mono keeps attributes such as inverse for selection, but no color codes.
  assert.ok(!/\x1b\[(?:3[0-7]|9[0-7]|38;|48;)/u.test(mono.lines.join("\n")));
  assert.deepEqual(plain(mono.lines), plain(frame.lines));
});

test("footer hints change with mode and readonly", () => {
  const dashboard = plain(renderFrame(makeView(), 140, 24).lines).at(-1);
  assert.match(dashboard, /Tab agent/u);
  assert.match(dashboard, /Ctrl\+B panel/u);
  assert.match(dashboard, /Ctrl\+C quit/u);
  const single = plain(renderFrame(makeView({ mode: "single" }), 140, 24).lines).at(-1);
  assert.match(single, /Tab switch agent \(3\)/u);
  const one = plain(
    renderFrame(makeView({ mode: "single", agents: [AGENTS[0]] }), 140, 24).lines,
  ).at(-1);
  assert.match(one, /PgUp\/PgDn scroll · Ctrl\+V screenshot · Ctrl\+C quit/u);
  assert.doesNotMatch(one, /Tab switch/u);
});

test("thinking renders as a compact dim block, separate from final answers", () => {
  const view = makeView({
    messages: [
      {
        id: "thinking:turn-1",
        kind: "thinking",
        role: "assistant",
        label: "Desarrollador",
        text: "First thought\nSecond thought",
        items: ["First thought", "Second thought"],
        streaming: true,
      },
      {
        id: "answer-1",
        role: "assistant",
        label: "Desarrollador",
        text: "Final answer",
      },
    ],
  });
  const frame = renderFrame(view, 100, 30);
  const text = plain(frame.lines).join("\n");
  assert.match(text, /⋯ Thinking · 2 lines · typing…/u);
  assert.match(text, /First thought/u);
  assert.match(text, /Second thought/u);
  assert.match(text, /◆ Desarrollador/u);
  assert.match(text, /Final answer/u);
  assert.ok(frame.lines.some((line) => stripAnsi(line).includes("⋯ Thinking") && line.includes("\x1b[2m")));
  const finalLine = frame.lines.find((line) => stripAnsi(line).includes("◆ Desarrollador"));
  assert.ok(finalLine.includes("\x1b[1m"));
  // The thinking paragraph is more compact than a regular message heading.
  assert.ok(!frame.lines.some((line) => stripAnsi(line).includes("◆ Desarrollador · typing")));
});

test("thinking follows only the tail of long commentary inside a fixed window", () => {
  const lines = Array.from({ length: 40 }, (_, index) => `Thought ${index + 1}`);
  const view = makeView({
    messages: [
      {
        id: "thinking:turn-1",
        kind: "thinking",
        role: "assistant",
        label: "Desarrollador",
        text: lines.join("\n"),
        items: lines,
        streaming: true,
      },
    ],
  });
  const frame = renderFrame(view, 100, 30);
  const text = plain(frame.lines).join("\n");
  assert.match(text, /⋯ Thinking · 40 lines · typing…/u);
  assert.match(text, /Thought 40/u);
  assert.match(text, /Thought 37/u);
  assert.doesNotMatch(text, /Thought 1\b/u);
  assert.doesNotMatch(text, /Thought 36\b/u);
  // Header plus at most four tail lines of thinking inside the chat pane.
  const paneLines = frame.lines.map((line) => stripAnsi(line).split("│").pop() ?? "");
  const thinkingStart = paneLines.findIndex((line) => line.includes("⋯ Thinking"));
  const visible = paneLines.slice(thinkingStart + 1, thinkingStart + 6).filter((line) => line.trim() !== "");
  assert.equal(visible.length, 4);
  assert.equal(visible[0].trim(), "Thought 37");
  assert.equal(visible[3].trim(), "Thought 40");
});

test("attachments render under their message and in the input", () => {
  const view = makeView({
    messages: [
      {
        id: "m1",
        role: "user",
        label: "You",
        text: "",
        attachments: [{ id: "att-1", name: "screenshot.png", size: 2048, kind: "image" }],
      },
    ],
    attachments: [{ localId: "a1", name: "shot.png", size: 130 * 1024, mimeType: "image/png" }],
  });
  const text = plain(renderFrame(view, 100, 30).lines).join("\n");
  assert.match(text, /⎙ screenshot\.png \(2\.0 KB\)/u);
  assert.match(text, /shot\.png/u);
});

test("agent waits show as a transcript note and a sidebar detail", () => {
  const waitsByAgent = new Map([
    ["agent-1", [{ id: "wait-1", note: "Waiting for Diseñador", requestText: "pasame el número", wokenAt: null }]],
  ]);
  const single = plain(
    renderFrame(
      makeView({
        mode: "single",
        selectedId: "agent-1",
        waitsByAgent,
        messages: [{ id: "m1", role: "assistant", label: "Desarrollador", text: "hola" }],
      }),
      100,
      24,
    ).lines,
  ).join("\n");
  assert.match(single, /Waiting for another agent \(1\): Waiting for Diseñador/u);

  const dash = plain(renderFrame(makeView({ waitsByAgent }), 100, 24).lines).join("\n");
  assert.match(dash, /waiting · 1/u);

  const calm = plain(renderFrame(makeView(), 100, 24).lines).join("\n");
  assert.doesNotMatch(calm, /waiting · 1/u);
  assert.doesNotMatch(calm, /Waiting for another agent/u);
});
