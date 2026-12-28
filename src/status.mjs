// Maps OpenBot agent states to what the terminal shows and to OSC 7501 records.
import { createHash } from "node:crypto";

export const DISPLAY_STATUSES = Object.freeze(["ready", "working", "queued", "needs-person"]);

/** Short, stable record id. Agent ids are longer than the protocol's 32-byte segment cap. */
export function recordIdForAgent(agentId) {
  return `ag-${createHash("sha256").update(String(agentId)).digest("hex").slice(0, 10)}`;
}

export function formatElapsed(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function oneLine(text, max = 120) {
  const flat = String(text ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 1))}…`;
}

/** Is there a request that actually holds this agent's turn? */
export function blockingRequest(pending) {
  if (!pending) return null;
  if (pending.approvals?.length) return { kind: "permission", request: pending.approvals[0], type: "approval" };
  const prompt = pending.prompts?.find((item) => !item.detached) ?? null;
  if (prompt) return { kind: "question", request: prompt, type: "prompt" };
  if (pending.browserTakeovers?.length) return { kind: "permission", request: pending.browserTakeovers[0], type: "takeover" };
  return null;
}

/** Short reason shown in OSC `msg` and in the sidebar. */
export function blockedMessage(pending) {
  if (!pending) return "Espera a una persona";
  if (pending.approvals?.length) {
    const approval = pending.approvals[0];
    const what = approval.command || approval.reason || approval.kind || "acción";
    return `Permiso: ${oneLine(what, 80)}`;
  }
  const prompt = pending.prompts?.find((item) => !item.detached) ?? null;
  if (prompt) {
    if (prompt.requiresOpenBot) return "Requiere abrir OpenBot para responder";
    const question = prompt.questions?.[0]?.question;
    return question ? `Pregunta: ${oneLine(question, 80)}` : "Pregunta pendiente";
  }
  if (pending.browserTakeovers?.length) return "Requiere acción en OpenBot (navegador)";
  return "Espera a una persona";
}

/**
 * Derive the state the terminal should display. The Local scripts API reports
 * `needs-person`, `working`, `queued` or `ready`; an agent with status
 * `needs-person` but only detached questions is still shown as working/ready.
 */
export function displayStatus(agent, pending, now = Date.now()) {
  const status = agent.status;
  if (status === "needs-person") {
    if (!pending || blockingRequest(pending)) return "needs-person";
    return "ready";
  }
  if (status === "working" || status === "queued") return status;
  return "ready";
}

export function statusDetail(agent, display, pending, now = Date.now()) {
  switch (display) {
    case "working": {
      const started = agent.turnStartedAt ? Date.parse(agent.turnStartedAt) : NaN;
      const elapsed = Number.isFinite(started) ? formatElapsed(now - started) : "";
      return elapsed ? `trabajando ${elapsed}` : "trabajando";
    }
    case "queued":
      return agent.queuedMessages ? `en cola (${agent.queuedMessages})` : "en cola";
    case "needs-person":
      return oneLine(blockedMessage(pending), 42);
    default:
      return "listo";
  }
}

/**
 * OSC 7501 state for one agent.
 * meta.completed: this client saw a turn end since the user last acted here.
 * meta.error: the last delivery sent from this client failed.
 */
export function oscAgentState(agent, pending, meta = {}, { showDone = true } = {}) {
  const display = displayStatus(agent, pending, meta.now ?? Date.now());
  if (display === "needs-person") {
    const blocked = blockingRequest(pending);
    const kind = blocked?.kind ?? (pending?.prompts?.length ? "question" : "permission");
    return { state: "blocked", kind, msg: blockedMessage(pending) };
  }
  if (display === "working") {
    const queued = agent.queuedMessages > 0 ? ` · ${agent.queuedMessages} en cola` : "";
    return { state: "working", msg: `Trabajando${queued}` };
  }
  if (display === "queued") {
    return { state: "working", msg: agent.queuedMessages ? `En cola (${agent.queuedMessages})` : "En cola" };
  }
  if (meta.error) return { state: "error", msg: oneLine(meta.error, 120) };
  if (showDone && meta.completed) return { state: "done", msg: meta.doneMessage ? oneLine(meta.doneMessage, 120) : "Tarea terminada" };
  return { state: "idle", msg: "Listo para trabajar" };
}

/** Root record for single-agent / watch mode. */
export function singleAgentRecords(agent, pending, meta, options = {}, osc = {}) {
  const state = oscAgentState(agent, pending, meta, options);
  return [{ ...state, app: osc.app, title: osc.title || `OpenBot · ${agent.name}`, msg: state.msg }];
}

/**
 * Dashboard records: aggregate root plus one child per agent.
 * Priority for the root: blocked, working, error, done, idle.
 */
export function aggregateRoot(states, agentCount, osc = {}) {
  const counts = {
    blocked: states.filter((entry) => entry.state === "blocked").length,
    working: states.filter((entry) => entry.state === "working").length,
    error: states.filter((entry) => entry.state === "error").length,
    done: states.filter((entry) => entry.state === "done").length,
  };
  let root;
  if (counts.blocked > 0) {
    const first = states.find((entry) => entry.state === "blocked");
    root = { state: "blocked", kind: first.kind, msg: `${first.agent.name}: ${first.msg}` };
  } else if (counts.working > 0) {
    root = { state: "working", msg: `${counts.working} trabajando` };
  } else if (counts.error > 0) {
    const first = states.find((entry) => entry.state === "error");
    root = { state: "error", msg: `${first.agent.name}: ${first.msg}` };
  } else if (counts.done > 0) {
    root = { state: "done", msg: `${counts.done} terminaron` };
  } else if (agentCount === 0) {
    root = { state: "idle", msg: "Sin agentes con Local scripts activados" };
  } else {
    root = { state: "idle", msg: `${agentCount} agentes listos` };
  }
  root.app = osc.app;
  root.title = osc.title || "OpenBot";
  return root;
}

export function dashboardRecords(agents, pendingFor, metas, osc = {}) {
  const children = [];
  const states = [];
  for (const agent of agents) {
    const pending = pendingFor.get(agent.id);
    const meta = metas.get(agent.id) ?? {};
    const state = oscAgentState(agent, pending, meta);
    states.push({ agent, ...state });
    children.push({ ...state, id: recordIdForAgent(agent.id), title: agent.name });
  }
  return [aggregateRoot(states, agents.length, osc), ...children];
}
