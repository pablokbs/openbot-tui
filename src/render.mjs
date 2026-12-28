// Pure rendering: builds full-screen lines and the cursor position from a view.
import { RESET, displayWidth, padToWidth, style, truncateToWidth, wrapText } from "./text.mjs";
import { blockingRequest, statusDetail } from "./status.mjs";

const MIN_DASHBOARD_WIDTH = 68;
const MAX_INPUT_LINES = 4;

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

function renderHeader(view, width, colors) {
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
    segments.push({ text: ` ${glyph} ${agent ? agent.name : "sin agente"} `, color: agent ? colors[view.derivedStatus(agent.id)] : colors.dim, bold: true, inverse: true });
  } else {
    const parts = [];
    if (counts.working + counts.queued > 0) parts.push({ text: `◐ ${counts.working + counts.queued} ${labels.working}`, color: colors.working });
    if (counts["needs-person"] > 0) parts.push({ text: `▲ ${counts["needs-person"]} ${labels["needs-person"]}`, color: colors["needs-person"] });
    if (counts.ready > 0) parts.push({ text: `✓ ${counts.ready} ${labels.ready}`, color: colors.ready });
    if (parts.length === 0) parts.push({ text: "sin agentes", color: colors.dim });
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

function transcriptLines(view, width, colors) {
  const out = [];
  const messages = view.messages;
  const agent = view.selectedAgent;
  if (view.historySupported === false) {
    for (const line of wrapText("Tu versión de OpenBot no expone el historial de este agente. Se muestra solo lo de esta sesión.", Math.max(10, width - 2))) {
      out.push(style(`  ${line}`, colors.dim, { dim: true }));
    }
    out.push("");
  }
  if (messages.length === 0) {
    const text = agent
      ? `No hay mensajes con ${agent.name} todavía. Escribí abajo y presioná Enter.`
      : "No hay ningún agente con Local scripts activado.";
    for (const line of wrapText(text, Math.max(10, width - 2))) out.push(style(`  ${line}`, colors.dim, { dim: true }));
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
    const nameColor = isUser ? colors.user : colors.assistantName;
    let suffix = "";
    if (message.failed) suffix = " · no enviado";
    else if (message.pending) suffix = " · enviando…";
    else if (message.streaming) suffix = " · escribiendo…";
    out.push("");
    out.push(style(`${isUser ? "›" : "◆"} ${message.label}${suffix}`, nameColor, { bold: true }));
    const text = stripControls(message.text);
    const bodyColor = isUser ? colors.user : message.failed ? colors.error : "";
    for (const line of wrapText(text, Math.max(10, width - 2))) {
      out.push(`${style("  ", "", {})}${style(line, bodyColor)}`);
    }
  }
  out.push("");
  return out;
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

function promptPanel(view, width, colors) {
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
  rule(`? Pregunta de ${agentName}${counter}`, colors.prompt);
  if (prompt.requiresOpenBot || !question) {
    for (const line of wrapText("Esta pregunta es privada o necesita permisos especiales. Respondela desde OpenBot; desde la terminal no se puede.", Math.max(10, width - 2))) {
      lines.push(style(`  ${line}`, colors["needs-person"]));
    }
    lines.push(style("  Esc para posponer", colors.dim, { dim: true }));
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
      ? "↑↓ mover · Espacio marcar · Enter enviar · Esc posponer"
      : "↑↓ elegir · 1-9 responder · Enter enviar · Esc posponer";
    lines.push(style(`  ${truncateToWidth(hint, Math.max(10, width - 4))}`, colors.dim, { dim: true }));
    return { lines, cursor: null };
  }

  // Typed answer.
  const prefix = "  › ";
  const segment = visibleInputSegment(prompt.text, prompt.cursor, Math.max(8, width - displayWidth(prefix) - 2));
  lines.push(`${style(prefix, colors.prompt, { bold: true })}${segment.before}${style("▏", colors.prompt)}${segment.after}`);
  const hint = prompt.multiSelect
    ? "Escribí una opción por línea · Enter responder · Esc posponer"
    : prompt.text
      ? "Enter responder · Esc posponer"
      : "Escribí tu respuesta · Esc posponer";
  lines.push(style(`  ${hint}`, colors.dim, { dim: true }));
  return { lines, cursorRowOffset: lines.length - 2, cursorCol: displayWidth(prefix) + segment.cursorCol };
}

function approvalPanel(view, width, colors) {
  const approval = view.approval;
  if (!approval || !view.selectedAgent) return null;
  const lines = [];
  const head = `── ▲ Permiso requerido por ${view.selectedAgent.name} `;
  lines.push(style(truncateToWidth(`${head}${"─".repeat(Math.max(0, width - displayWidth(head)))}`, width), colors.approval, { bold: true }));
  const field = (label, value) => {
    if (value === undefined || value === null || value === "") return;
    const text = typeof value === "string" ? value : JSON.stringify(value);
    const prefix = `  ${label}: `;
    const wrapped = wrapText(stripControls(text), Math.max(10, width - displayWidth(prefix)));
    lines.push(`${style(prefix, colors.approval, { bold: true })}${wrapped[0] ?? ""}`);
    for (const extra of wrapped.slice(1)) lines.push(`  ${extra}`);
  };
  field("Tipo", approval.kind);
  field("Comando", approval.command);
  field("Carpeta", approval.cwd);
  field("Motivo", approval.reason);
  field("Escribe en", approval.grantRoot);
  if (approval.permissions && Object.keys(approval.permissions).length > 0) field("Permisos", approval.permissions);
  lines.push(style("  [A] Aprobar   [R] Rechazar   [Esc] Posponer", colors.approval, { bold: true }));
  return { lines, cursor: null };
}

function inputBlock(view, width, colors) {
  if (view.config.readonly) {
    return { lines: [style("  Modo solo lectura: no se envían mensajes.", colors.dim, { dim: true })], cursorRowOffset: null };
  }
  const agent = view.selectedAgent;
  if (!agent) return { lines: [], cursorRowOffset: null };
  const lines = [];
  const title = ` Mensaje para ${agent.name} `;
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
    const placeholder = truncateToWidth("Escribí un mensaje y presioná Enter…", innerWidth);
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

function footerHints(view, width, colors) {
  const k = view.config.keys;
  let hints;
  if (view.prompt) {
    hints = "Esc posponer";
  } else if (view.approval) {
    hints = "A aprobar · R rechazar · Esc posponer";
  } else if (view.config.readonly) {
    hints = `Tab cambiar agente · Ctrl+B panel · Ctrl+C salir`;
  } else if (view.mode === "dashboard") {
    hints = `Tab agente · Ctrl+B panel · PgUp/PgDn scroll · Ctrl+G preguntas · Ctrl+A permisos · Ctrl+C salir`;
  } else {
    const count = view.agents.length;
    hints = count > 1 ? `Tab cambiar agente (${count}) · PgUp/PgDn scroll · Ctrl+C salir` : `PgUp/PgDn scroll · Ctrl+C salir`;
  }
  let right = "";
  if (view.scrollOffset > 0) right = `scroll -${view.scrollOffset} · Alt+↓ para volver `;
  else if (view.hideApproval && view.pendingForSelected?.approvals?.length) right = `${view.pendingForSelected.approvals.length} permiso(s) pendiente(s) · Ctrl+A `;
  else if (view.hidePrompt && view.pendingForSelected?.prompts?.length) right = `${view.pendingForSelected.prompts.length} pregunta(s) pendiente(s) · Ctrl+G `;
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
  const w = Math.max(20, width);
  const h = Math.max(6, height);
  const lines = new Array(h).fill("");
  lines[0] = renderHeader(view, w, colors);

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
    for (const line of wrapText(` Sin conexión: ${view.connection.error}`, w).slice(0, 2)) {
      stack.push(style(line, colors.error));
    }
  }
  const prompt = promptPanel(view, w, colors);
  const approval = !prompt ? approvalPanel(view, w, colors) : null;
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
    const input = inputBlock(view, w, colors);
    const offset = stack.length;
    stack.push(...input.lines);
    if (input.cursorRowOffset !== null && input.cursorRowOffset !== undefined) {
      stackCursorRow = offset + input.cursorRowOffset;
      stackCursorCol = input.cursorCol;
    }
  }
  if (view.hidePrompt && view.pendingForSelected?.prompts?.length && !prompt && !approval) {
    stack.push(style(truncateToWidth(` ▲ Hay ${view.pendingForSelected.prompts.length} pregunta(s) esperando · Ctrl+G para responder`, w), colors.prompt, { bold: true }));
  }
  if (view.hideApproval && view.pendingForSelected?.approvals?.length && !prompt && !approval) {
    stack.push(style(truncateToWidth(` ▲ Hay ${view.pendingForSelected.approvals.length} permiso(s) esperando · Ctrl+A para revisar`, w), colors.approval, { bold: true }));
  }
  if (view.sending) {
    stack.push(style(" Enviando…", colors.dim, { dim: true }));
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
  const chatLines = transcriptLines(view, chatWidth, colors);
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
    sidebarLines = buildSidebar(view, sidebarWidth, colors, Math.max(0, chatRows));
  }
  for (let i = 0; i < chatRows; i += 1) {
    const row = chatTop + i;
    if (dashboard) {
      lines[row] = `${padToWidth(sidebarLines[i] ?? "", sidebarWidth)}${style(" │ ", colors.border)}${padToWidth(visibleChat[i] ?? "", chatWidth)}`;
    } else {
      lines[row] = padToWidth(visibleChat[i] ?? "", w);
    }
  }

  lines[footerRow] = footerHints({ ...view, scrollOffset }, w, colors);
  // Cursor is only valid inside the visible body.
  if (cursor && (cursor.row < bodyTop || cursor.row >= bodyBottom || cursor.col >= w)) {
    cursor = { row: Math.min(Math.max(cursor.row, bodyTop), bodyBottom - 1), col: Math.min(cursor.col, Math.max(0, w - 1)) };
  }
  return { lines, cursor };
}

function buildSidebar(view, width, colors, rows) {
  const out = [];
  if (rows <= 0) return out;
  out.push(style(truncateToWidth(` Agentes (${view.agents.length})`, width), colors.dim, { dim: true, bold: true }));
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
    const detail = statusDetail(agent, status, view.pendingByAgent?.get(agent.id), view.now);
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
      truncateToWidth(` ${selectedIndex + 1}/${view.agents.length} · Tab para cambiar`, width),
      colors.dim,
      { dim: true },
    );
  }
  return out;
}

export { MIN_DASHBOARD_WIDTH };
