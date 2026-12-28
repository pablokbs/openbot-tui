// Pure rendering: builds full-screen lines and the cursor position from a view.
import { RESET, displayWidth, padToWidth, style, truncateToWidth, wrapText } from "./text.mjs";
import { blockingRequest, statusDetail } from "./status.mjs";
import { createTranslator, formatBytes, localeFromEnv } from "./i18n.mjs";

const MIN_DASHBOARD_WIDTH = 68;
const MAX_INPUT_LINES = 4;
// Thinking rows show the tail of the commentary inside a fixed window so a
// chatty turn never floods the screen. The header always carries the total.
const THINKING_VISIBLE_LINES = 4;

function stripControls(text) {
  return String(text ?? "").replace(/[\x00-\x08\x0b-\x1f\x7f]/gu, "");
}

/** Hard-wrap draft text by visible width, keeping explicit newlines. Used for the input cursor. */
export function wrapDraft(text, width) {
  const inner = Math.max(1, width);
  const rows = [];
  let row = "";
  let rowWidth = 0;
  let first = true;
  for (const part of String(text).split("\n")) {
    if (!first) {
      rows.push(row);
      row = "";
      rowWidth = 0;
    }
    first = false;
    for (const char of part) {
      const w = displayWidth(char);
      if (rowWidth + w > inner && row !== "") {
        rows.push(row);
        row = "";
        rowWidth = 0;
      }
      row += char;
      rowWidth += w;
    }
  }
  rows.push(row);
  return rows;
}

/** Cursor row/column inside a hard-wrapped draft. */
export function draftCursor(text, cursor, width) {
  const inner = Math.max(1, width);
  const before = wrapDraft(String(text).slice(0, cursor), inner);
  const rowIndex = before.length - 1;
  const col = displayWidth(before[rowIndex]);
  return { rowIndex, col };
}

function joinSegments(segments, width) {
  let out = "";
  let used = 0;
  for (const segment of segments) {
    if (!segment || !segment.text) continue;
    const text = typeof segment.text === "string" ? segment.text : String(segment.text);
    let piece = text;
    const visible = displayWidth(piece);
    if (used + visible > width) {
      piece = truncateToWidth(piece, Math.max(0, width - used));
      out += piece;
      used = width;
      break;
    }
    out += piece;
    used += visible;
  }
  const remaining = Math.max(0, width - used);
  return `${out}${" ".repeat(remaining)}`;
}

function renderHeader(view, width, colors, t) {
  const counts = { working: 0, queued: 0, "needs-person": 0, ready: 0 };
  for (const agent of view.agents) counts[view.derivedStatus(agent.id)] += 1;
  const labels = view.config.labels;
  const segments = [
    { text: " " },
    { text: `${labels.title} `, color: colors.header, bold: true, inverse: true },
  ];
  if (view.mode === "single") {
    const agent = view.selectedAgent;
    const glyph = agent ? view.config.glyphs[view.derivedStatus(agent.id)] : "";
    segments.push({ text: ` ${glyph} ${agent ? agent.name : t("render.noAgent")} `, color: agent ? colors[view.derivedStatus(agent.id)] : colors.dim, bold: true, inverse: true });
  } else {
    const parts = [];
    if (counts.working + counts.queued > 0) parts.push({ text: `◐ ${counts.working + counts.queued} ${labels.working}`, color: colors.working });
    if (counts["needs-person"] > 0) parts.push({ text: `▲ ${counts["needs-person"]} ${labels["needs-person"]}`, color: colors["needs-person"] });
    if (counts.ready > 0) parts.push({ text: `✓ ${counts.ready} ${labels.ready}`, color: colors.ready });
    if (parts.length === 0) parts.push({ text: t("render.noAgents"), color: colors.dim });
    parts.forEach((part, index) => {
      if (index > 0) segments.push({ text: " · ", color: colors.dim, inverse: true });
      segments.push({ ...part, inverse: true });
    });
    segments.push({ text: " ", inverse: true });
  }
  const leftWidth = segments.reduce((total, segment) => total + displayWidth(segment.text), 0);
  const connection = view.connection.ok
    ? { text: `● ${labels.connected}`, color: colors.ready }
    : { text: `○ ${labels.disconnected}`, color: colors.error };
  const oscText = view.oscEnabled ? " · OSC 7501" : "";
  const right = [{ ...connection, inverse: true }, { text: `${oscText} `, color: colors.dim, inverse: true }];
  const rightWidth = right.reduce((total, segment) => total + displayWidth(segment.text), 0);
  const styled = segments.map((s) => style(s.text, s.color, { bold: s.bold, inverse: true })).join("");

  if (leftWidth + rightWidth > width) {
    return style(padToWidth(`${segments.map((s) => s.text).join("")}${right.map((s) => s.text).join("")}`, width), "", { inverse: true });
  }
  const gap = " ".repeat(width - leftWidth - rightWidth);
  return `${styled}${style(gap, "", { inverse: true })}${right.map((s) => style(s.text, s.color, { inverse: true })).join("")}`;
}

function transcriptLines(view, width, colors, t) {
  const out = [];
  const messages = view.messages;
  const agent = view.selectedAgent;
  const waiting = waitingNoteLines(view, width, colors, t);
  if (view.historySupported === false) {
    for (const line of wrapText(t("render.historyUnsupported"), Math.max(10, width - 2))) {
      out.push(style(`  ${line}`, colors.dim, { dim: true }));
    }
    out.push("");
  }
  if (messages.length === 0) {
    const text = agent
      ? t("render.emptyAgent", { name: agent.name })
      : t("render.emptyNoAgents");
    for (const line of wrapText(text, Math.max(10, width - 2))) out.push(style(`  ${line}`, colors.dim, { dim: true }));
    out.push(...waiting);
    return out;
  }
  for (const message of messages) {
    if (message.role === "system") {
      for (const line of wrapText(message.text, Math.max(10, width - 4))) {
        out.push(style(`  · ${line}`, colors.system, { dim: true }));
      }
      out.push("");
      continue;
    }
    const isUser = message.role === "user";
    const thinking = message.kind === "thinking";
    if (thinking) {
      const wrapped = wrapText(stripControls(message.text), Math.max(10, width - 2));
      const parts = [];
      if (wrapped.length > 0) parts.push(t("render.thinkingLines", { count: wrapped.length }));
      if (message.streaming) parts.push(t("render.typing"));
      else if (message.failed) parts.push(t("render.notSent"));
      const suffix = parts.length > 0 ? ` · ${parts.join(" · ")}` : "";
      out.push("");
      out.push(style(`  ⋯ ${t("render.thinking")}${suffix}`, colors.dim, { dim: true }));
      // Keep the block small: follow the tail of the text inside a fixed
      // window instead of printing the whole transcript of the turn.
      for (const line of wrapped.slice(-THINKING_VISIBLE_LINES)) {
        out.push(style(`  ${line}`, colors.dim, { dim: true }));
      }
      continue;
    }
    const nameColor = isUser ? colors.user : colors.assistantName;
    let suffix = "";
    if (message.failed) suffix = ` · ${t("render.notSent")}`;
    else if (message.pending) suffix = ` · ${t("render.sending")}`;
    else if (message.streaming) suffix = ` · ${t("render.typing")}`;
    out.push("");
    out.push(style(`${isUser ? "›" : "◆"} ${message.label}${suffix}`, nameColor, { bold: true }));
    const text = stripControls(message.text);
    const bodyColor = isUser ? colors.user : message.failed ? colors.error : "";
    if (text !== "") {
      for (const line of wrapText(text, Math.max(10, width - 2))) {
        out.push(`${style("  ", "", {})}${style(line, bodyColor)}`);
      }
    }
    for (const attachment of Array.isArray(message.attachments) ? message.attachments : []) {
      const label = t("render.attachmentLine", {
        name: attachment.name ?? attachment.id ?? "file",
        size: formatBytes(attachment.size ?? 0),
      });
      for (const line of wrapText(label, Math.max(10, width - 2))) {
        out.push(style(`  ${line}`, colors.dim, { dim: true }));
      }
    }
  }
  out.push(...waiting);
  out.push("");
  return out;
}

/** Dim note when the selected agent is paused waiting for a teammate. */
function waitingNoteLines(view, width, colors, t) {
  const waits = view.selectedId ? view.waitsByAgent?.get(view.selectedId) ?? [] : [];
  if (waits.length === 0) return [];
  const wait = waits[0] ?? {};
  const note = typeof wait.note === "string" && wait.note.trim()
    ? wait.note.trim()
    : typeof wait.requestText === "string" && wait.requestText.trim()
      ? wait.requestText.trim()
      : "—";
  const text = t("render.waitingNote", { count: waits.length, note });
  return wrapText(text, Math.max(10, width - 2)).map((line) => style(`  ${line}`, colors.system ?? colors.dim, { dim: true }));
}

function optionLabel(option) {
  if (typeof option === "string") return option;
  return option?.label ?? "";
}

function optionDescription(option) {
  return typeof option === "object" && option ? option.description ?? "" : "";
}

function visibleInputSegment(text, cursor, maxWidth) {
  const before = text.slice(0, cursor);
  const after = text.slice(cursor);
  const width = Math.max(4, maxWidth);
  // Scroll horizontally so the cursor stays visible.
  let start = 0;
  while (displayWidth(before.slice(start)) > width - 1) start += 1;
  const shownBefore = before.slice(start);
  let shownAfter = "";
  let used = displayWidth(shownBefore);
  for (const char of after) {
    const w = displayWidth(char);
    if (used + w > width) break;
    shownAfter += char;
    used += w;
  }
  return { before: shownBefore, after: shownAfter, cursorCol: displayWidth(shownBefore) };
}

function promptPanel(view, width, colors, t) {
  const prompt = view.prompt;
  if (!prompt || !view.selectedAgent) return null;
  const lines = [];
  const rule = (title, color) => {
    const head = `── ${title} `;
    const text = `${head}${"─".repeat(Math.max(0, width - displayWidth(head)))}`;
    lines.push(style(truncateToWidth(text, width), color, { bold: true }));
  };
  const agentName = view.selectedAgent.name;
  const total = prompt.questions.length;
  const question = prompt.question;
  const counter = total > 1 ? ` (${prompt.qIndex + 1}/${total})` : "";
  rule(t("render.promptRule", { name: agentName, counter }), colors.prompt);
  if (prompt.requiresOpenBot || !question) {
    for (const line of wrapText(t("render.promptPrivate"), Math.max(10, width - 2))) {
      lines.push(style(`  ${line}`, colors["needs-person"]));
    }
    lines.push(style(`  ${t("render.escPostpone")}`, colors.dim, { dim: true }));
    return { lines, cursor: null };
  }
  if (question.header) lines.push(style(`  ${truncateToWidth(question.header, width - 2)}`, colors.prompt, { bold: true }));
  for (const line of wrapText(question.question, Math.max(10, width - 2))) lines.push(`  ${line}`);
  if (question.detail) {
    for (const line of wrapText(question.detail, Math.max(10, width - 4))) lines.push(style(`  ${line}`, colors.dim, { dim: true }));
  }

  const options = Array.isArray(question.options) ? question.options : null;
  if (options && options.length > 0) {
    options.forEach((option, index) => {
      const selected = prompt.multiSelect ? prompt.multi.has(index) : prompt.selection === index;
      const cursorHere = !prompt.multiSelect && prompt.selection === index;
      const box = prompt.multiSelect ? `[${selected ? "x" : " "}] ` : "";
      const prefix = `  ${cursorHere ? "▸" : " "} ${index + 1}) ${box}`;
      const label = optionLabel(option);
      const description = optionDescription(option);
      const room = Math.max(8, width - displayWidth(prefix));
      const labelLines = wrapText(label, room);
      const first = `${prefix}${labelLines[0] ?? ""}`;
      lines.push(style(first, selected || cursorHere ? colors.prompt : "", { bold: selected || cursorHere, inverse: cursorHere && !prompt.multiSelect }));
      for (const extra of labelLines.slice(1)) lines.push(`  ${" ".repeat(displayWidth(prefix) - 2)}${extra}`);
      if (description) {
        for (const line of wrapText(description, Math.max(8, width - displayWidth(prefix) - 2))) {
          lines.push(style(`  ${" ".repeat(displayWidth(prefix) - 2)}${line}`, colors.dim, { dim: true }));
        }
      }
    });
    const hint = prompt.multiSelect
      ? t("render.promptOptionsHintMulti")
      : t("render.promptOptionsHintSingle");
    lines.push(style(`  ${truncateToWidth(hint, Math.max(10, width - 4))}`, colors.dim, { dim: true }));
    return { lines, cursor: null };
  }

  // Typed answer.
  const prefix = "  › ";
  const segment = visibleInputSegment(prompt.text, prompt.cursor, Math.max(8, width - displayWidth(prefix) - 2));
  lines.push(`${style(prefix, colors.prompt, { bold: true })}${segment.before}${style("▏", colors.prompt)}${segment.after}`);
  const hint = prompt.multiSelect
    ? t("render.promptHintMulti")
    : prompt.text
      ? t("render.promptHintReady")
      : t("render.promptHintEmpty");
  lines.push(style(`  ${hint}`, colors.dim, { dim: true }));
  return { lines, cursorRowOffset: lines.length - 2, cursorCol: displayWidth(prefix) + segment.cursorCol };
}

function approvalPanel(view, width, colors, t) {
  const approval = view.approval;
  if (!approval || !view.selectedAgent) return null;
  const lines = [];
  const head = `── ${t("render.approvalRule", { name: view.selectedAgent.name })}`;
  lines.push(style(truncateToWidth(`${head}${"─".repeat(Math.max(0, width - displayWidth(head)))}`, width), colors.approval, { bold: true }));
  const field = (label, value) => {
    if (value === undefined || value === null || value === "") return;
    const text = typeof value === "string" ? value : JSON.stringify(value);
    const prefix = `  ${label}: `;
    const wrapped = wrapText(stripControls(text), Math.max(10, width - displayWidth(prefix)));
    lines.push(`${style(prefix, colors.approval, { bold: true })}${wrapped[0] ?? ""}`);
    for (const extra of wrapped.slice(1)) lines.push(`  ${extra}`);
  };
  field(t("render.kind"), approval.kind);
  field(t("render.command"), approval.command);
  field(t("render.cwd"), approval.cwd);
  field(t("render.reason"), approval.reason);
  field(t("render.writeIn"), approval.grantRoot);
  if (approval.permissions && Object.keys(approval.permissions).length > 0) {
    field(t("render.permissions"), approval.permissions);
  }
  lines.push(style(`  ${t("render.approvalActions")}`, colors.approval, { bold: true }));
  return { lines, cursor: null };
}

function inputBlock(view, width, colors, t) {
  if (view.config.readonly) {
    return { lines: [style(`  ${t("render.readonlyInput")}`, colors.dim, { dim: true })], cursorRowOffset: null };
  }
  const agent = view.selectedAgent;
  if (!agent) return { lines: [], cursorRowOffset: null };
  const lines = [];
  for (const attachment of Array.isArray(view.attachments) ? view.attachments : []) {
    const label = t("render.attachmentLine", {
      name: attachment.name ?? "file",
      size: formatBytes(attachment.size ?? 0),
    });
    lines.push(style(`  ${truncateToWidth(label, Math.max(10, width - 2))}`, colors.dim, { dim: true }));
  }
  const title = t("render.inputTitle", { name: agent.name });
  const top = `┌─${title}${"─".repeat(Math.max(0, width - 3 - displayWidth(title)))}┐`;
  lines.push(style(truncateToWidth(top, width), colors.border));
  const innerWidth = Math.max(4, width - 4);
  const draft = wrapDraft(view.input.text, innerWidth);
  const { rowIndex, col } = draftCursor(view.input.text, view.input.cursor, innerWidth);
  const startRow = Math.max(0, rowIndex - (MAX_INPUT_LINES - 1));
  const visible = draft.slice(startRow, startRow + MAX_INPUT_LINES);
  let cursorRowOffset = null;
  let cursorCol = 0;
  visible.forEach((row, visibleIndex) => {
    const isCursorRow = startRow + visibleIndex === rowIndex;
    const placeholder = truncateToWidth(t("render.inputPlaceholder"), innerWidth);
    const shownText =
      row === "" && rowIndex === 0 && view.input.text === "" ? style(placeholder, colors.dim, { dim: true }) : row;
    lines.push(`${style("│ ", colors.border)}${style("› ", colors.accent, { bold: true })}${shownText}`);
    if (isCursorRow) {
      cursorRowOffset = lines.length - 1;
      cursorCol = 2 + 2 + col;
    }
  });
  lines.push(style(`└${"─".repeat(Math.max(0, width - 2))}┘`, colors.border));
  return { lines, cursorRowOffset, cursorCol };
}

function footerHints(view, width, colors, t) {
  const k = view.config.keys;
  let hints;
  if (view.prompt) {
    hints = t("render.footerPostpone");
  } else if (view.approval) {
    hints = t("render.footerApproval");
  } else if (view.config.readonly) {
    hints = t("render.footerReadonly");
  } else if (view.mode === "dashboard") {
    hints = t("render.footerDashboard");
  } else {
    const count = view.agents.length;
    hints = count > 1 ? t("render.footerSingleMany", { count }) : t("render.footerSingle");
  }
  let right = "";
  if (view.scrollOffset > 0) right = t("render.footerScroll", { offset: view.scrollOffset });
  else if (view.hideApproval && view.pendingForSelected?.approvals?.length) {
    right = t("render.footerApprovalsPending", { count: view.pendingForSelected.approvals.length });
  } else if (view.hidePrompt && view.pendingForSelected?.prompts?.length) {
    right = t("render.footerPromptsPending", { count: view.pendingForSelected.prompts.length });
  }
  const available = Math.max(0, width - displayWidth(right) - 1);
  const text = truncateToWidth(hints, available);
  const gap = Math.max(0, width - displayWidth(text) - displayWidth(right));
  return style(`${text}${" ".repeat(gap)}${right}`, colors.dim, { dim: true });
}

/**
 * Render one full frame.
 * @returns {{ lines: string[], cursor: { row: number, col: number } | null }}
 */
export function renderFrame(view, width, height) {
  const colors = view.colors;
  const t = view.t ?? createTranslator(view.config?.language ?? localeFromEnv());
  const w = Math.max(20, width);
  const h = Math.max(6, height);
  const lines = new Array(h).fill("");
  lines[0] = renderHeader(view, w, colors, t);

  const bodyTop = 1;
  const footerRow = h - 1;
  const bodyBottom = footerRow; // exclusive
  const bodyRows = Math.max(0, bodyBottom - bodyTop);

  // Bottom stack: toast, connection banner, prompt/approval/input.
  const stack = [];
  let cursor = null;
  if (view.toast) {
    stack.push(style(truncateToWidth(` ${view.toast.text}`, w), view.toast.tone === "error" ? colors.error : colors.success, { bold: true }));
  }
  if (!view.connection.ok && view.connection.error) {
    for (const line of wrapText(` ${t("render.noConnection", { error: view.connection.error })}`, w).slice(0, 2)) {
      stack.push(style(line, colors.error));
    }
  }
  const prompt = promptPanel(view, w, colors, t);
  const approval = !prompt ? approvalPanel(view, w, colors, t) : null;
  let stackCursorRow = null;
  let stackCursorCol = 0;
  if (prompt) {
    const offset = stack.length;
    stack.push(...prompt.lines);
    if (prompt.cursorRowOffset !== undefined && prompt.cursorRowOffset !== null) {
      stackCursorRow = offset + prompt.cursorRowOffset;
      stackCursorCol = prompt.cursorCol;
    }
  } else if (approval) {
    stack.push(...approval.lines);
  } else {
    const input = inputBlock(view, w, colors, t);
    const offset = stack.length;
    stack.push(...input.lines);
    if (input.cursorRowOffset !== null && input.cursorRowOffset !== undefined) {
      stackCursorRow = offset + input.cursorRowOffset;
      stackCursorCol = input.cursorCol;
    }
  }
  if (view.hidePrompt && view.pendingForSelected?.prompts?.length && !prompt && !approval) {
    stack.push(style(truncateToWidth(t("render.footerPromptHidden", { count: view.pendingForSelected.prompts.length }), w), colors.prompt, { bold: true }));
  }
  if (view.hideApproval && view.pendingForSelected?.approvals?.length && !prompt && !approval) {
    stack.push(style(truncateToWidth(t("render.footerApprovalHidden", { count: view.pendingForSelected.approvals.length }), w), colors.approval, { bold: true }));
  }
  if (view.uploading) {
    stack.push(style(` ${t("render.uploadingBanner")}`, colors.dim, { dim: true }));
  } else if (view.sending) {
    stack.push(style(` ${t("render.sendingBanner")}`, colors.dim, { dim: true }));
  }

  // If the bottom stack is taller than the body, keep its last lines.
  let visibleStack = stack;
  let stackShift = 0;
  if (stack.length > bodyRows) {
    stackShift = stack.length - bodyRows;
    visibleStack = stack.slice(stackShift);
  }
  const stackTop = bodyBottom - visibleStack.length;
  visibleStack.forEach((line, index) => {
    lines[stackTop + index] = line;
  });
  const chatTop = bodyTop;
  const chatBottom = stackTop;
  const chatRows = Math.max(0, chatBottom - chatTop);
  if (stackCursorRow !== null) {
    const absolute = stackTop + stackCursorRow - 0;
    // stackShift was already applied: stackTop corresponds to stack[stackShift].
    const adjusted = stackCursorRow - stackShift;
    if (adjusted >= 0 && adjusted < visibleStack.length) {
      cursor = { row: stackTop + adjusted, col: stackCursorCol };
    }
  }

  // Sidebar and chat.
  const dashboard = view.mode === "dashboard" && w >= MIN_DASHBOARD_WIDTH;
  const sidebarWidth = dashboard ? Math.min(view.config.sidebarWidth, Math.max(18, w - 46)) : 0;
  const chatWidth = dashboard ? w - sidebarWidth - 3 : w;
  const chatLines = transcriptLines(view, chatWidth, colors, t);
  const total = chatLines.length;
  const maxOffset = Math.max(0, total - chatRows);
  const scrollOffset = Math.max(0, Math.min(view.scrollOffset, maxOffset));
  let visibleChat;
  if (total <= chatRows) {
    visibleChat = chatLines.slice(0, chatRows);
  } else {
    const end = Math.max(chatRows, total - scrollOffset);
    const start = Math.max(0, end - chatRows);
    visibleChat = chatLines.slice(start, start + chatRows);
  }
  if (visibleChat.length < chatRows) visibleChat = [...visibleChat, ...new Array(chatRows - visibleChat.length).fill("")];

  let sidebarLines = [];
  if (dashboard) {
    sidebarLines = buildSidebar(view, sidebarWidth, colors, Math.max(0, chatRows), t);
  }
  for (let i = 0; i < chatRows; i += 1) {
    const row = chatTop + i;
    if (dashboard) {
      lines[row] = `${padToWidth(sidebarLines[i] ?? "", sidebarWidth)}${style(" │ ", colors.border)}${padToWidth(visibleChat[i] ?? "", chatWidth)}`;
    } else {
      lines[row] = padToWidth(visibleChat[i] ?? "", w);
    }
  }

  lines[footerRow] = footerHints({ ...view, scrollOffset }, w, colors, t);
  // Cursor is only valid inside the visible body.
  if (cursor && (cursor.row < bodyTop || cursor.row >= bodyBottom || cursor.col >= w)) {
    cursor = { row: Math.min(Math.max(cursor.row, bodyTop), bodyBottom - 1), col: Math.min(cursor.col, Math.max(0, w - 1)) };
  }
  return { lines, cursor };
}

function buildSidebar(view, width, colors, rows, t) {
  const out = [];
  if (rows <= 0) return out;
  out.push(style(truncateToWidth(t("render.sidebarTitle", { count: view.agents.length }), width), colors.dim, { dim: true, bold: true }));
  const listRows = rows - 1;
  if (listRows <= 0) return out;
  const selectedIndex = Math.max(0, view.agents.findIndex((agent) => agent.id === view.selectedId));
  let start = 0;
  if (view.agents.length > listRows) {
    start = Math.min(Math.max(0, selectedIndex - Math.floor(listRows / 2)), view.agents.length - listRows);
  }
  const visible = view.agents.slice(start, start + listRows);
  for (const agent of visible) {
    const status = view.derivedStatus(agent.id);
    const glyph = view.config.glyphs[status] ?? "·";
    const waits = view.waitsByAgent?.get(agent.id) ?? [];
    const detail = waits.length > 0
      ? t("render.waitingDetail", { count: waits.length })
      : statusDetail(agent, status, view.pendingByAgent?.get(agent.id), view.now, t);
    const selected = agent.id === view.selectedId;
    if (selected) {
      const plain = ` ${glyph} ${truncateToWidth(agent.name, Math.max(4, width - 8))}  ${detail}`;
      out.push(style(padToWidth(plain, width), colors[status], { inverse: true, bold: true }));
    } else {
      const name = truncateToWidth(agent.name, Math.max(4, width - 6));
      const nameWidth = displayWidth(name);
      const detailRoom = width - 3 - nameWidth;
      const detailText = detailRoom >= 5 ? truncateToWidth(detail, detailRoom) : "";
      const gap = Math.max(1, width - 3 - nameWidth - displayWidth(detailText));
      out.push(
        ` ${style(glyph, colors[status], { bold: true })} ${name}${" ".repeat(gap)}${style(detailText, colors.dim, { dim: true })}`,
      );
    }
  }
  if (view.agents.length > listRows) {
    out[out.length - 1] = style(
      truncateToWidth(t("render.sidebarPosition", { index: selectedIndex + 1, total: view.agents.length }), width),
      colors.dim,
      { dim: true },
    );
  }
  return out;
}

export { MIN_DASHBOARD_WIDTH };
