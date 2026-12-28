// Terminal application state: polling, input editing, prompts, approvals, OSC 7501.
import { randomUUID } from "node:crypto";
import { ApiError, findAgent, normalizeTranscript } from "./api.mjs";
import {
  MAX_CLIPBOARD_IMAGE_BYTES,
  findImagePathTokens,
  readClipboardImage as defaultReadClipboardImage,
  readImageFileFromPath as defaultReadImageFile,
} from "./clipboard.mjs";
import { createTranslator, formatBytes, localeFromEnv } from "./i18n.mjs";
import { MIN_DASHBOARD_WIDTH } from "./render.mjs";
import { dashboardRecords, displayStatus, oneLine, singleAgentRecords } from "./status.mjs";

const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);
const MAX_INPUT_CHARS = 100_000;
const MAX_CATCHUP_TICKS = 5;
const MAX_PENDING_ATTACHMENTS = 10;

function emptyPending() {
  return { prompts: [], approvals: [], browserTakeovers: [] };
}

function isPrintable(token) {
  return token.name === "char" && typeof token.ch === "string" && token.ch >= " ";
}

function prevGraphemeIndex(text, index) {
  let i = Math.max(0, Math.min(index, text.length));
  if (i === 0) return 0;
  i -= 1;
  const code = text.charCodeAt(i);
  if (code >= 0xdc00 && code <= 0xdfff && i > 0) {
    const high = text.charCodeAt(i - 1);
    if (high >= 0xd800 && high <= 0xdbff) i -= 1;
  }
  return i;
}

function nextGraphemeIndex(text, index) {
  let i = Math.max(0, Math.min(index, text.length));
  if (i >= text.length) return text.length;
  const code = text.codePointAt(i);
  i += code > 0xffff ? 2 : 1;
  return Math.min(i, text.length);
}

function deleteWordBefore(text, index) {
  let i = index;
  while (i > 0 && /\s/u.test(text[i - 1])) i -= 1;
  while (i > 0 && !/\s/u.test(text[i - 1])) i -= 1;
  return i;
}

function cleanPaste(text) {
  return String(text)
    .replace(/\r\n?/gu, "\n")
    .replace(/\t/gu, "  ")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/gu, "");
}

function newPromptSession(prompt, agentId) {
  return {
    requestId: prompt.requestId,
    agentId,
    qIndex: 0,
    answers: {},
    selection: 0,
    multi: new Set(),
    text: "",
    cursor: 0,
    submitting: false,
  };
}

function questionOptions(question) {
  return Array.isArray(question?.options) && question.options.length > 0 ? question.options : null;
}

function optionLabel(option) {
  return typeof option === "string" ? option : option?.label ?? "";
}

function parseMultiLines(text) {
  return String(text)
    .split("\n")
    .map((line) => line.replace(/^\s*-\s*/u, "").trim())
    .filter(Boolean);
}

function finalAnswerRows(agentName, delivery) {
  const answers = [...(delivery.earlierAnswers ?? []), delivery.answer].filter(
    (text) => typeof text === "string" && text.trim() !== "",
  );
  const rows = answers.map((text, index) => ({
    id: `local-answer-${randomUUID()}-${index}`,
    role: "assistant",
    label: agentName,
    text,
    createdAt: new Date().toISOString(),
  }));
  return rows;
}

export class TerminalApp {
  constructor({
    api,
    config,
    colors,
    reporter,
    agentRef = null,
    intervalMs = null,
    readonly = null,
    columns = 100,
    keepAlive = false,
    t = null,
    readClipboardImage = defaultReadClipboardImage,
    readImageFile = defaultReadImageFile,
  }) {
    this.api = api;
    this.config = config;
    this.colors = colors;
    this.reporter = reporter;
    this.t = t ?? createTranslator(config.language ?? localeFromEnv());
    this.readClipboardImage = readClipboardImage;
    this.readImageFile = readImageFile;
    this.intervalMs = intervalMs ?? config.intervalMs;
    this.config.readonly = readonly ?? config.readonly;
    this.keepAlive = Boolean(keepAlive);
    this.agentRef = agentRef;
    this.terminalWidth = columns;
    this.pageSize = 10;

    this.running = false;
    this.timer = null;
    this.tickPromise = null;
    this.tickQueued = false;
    this.onUpdate = null;
    this.quitHandler = null;

    this.agents = [];
    this.pendingByAgent = new Map();
    this.waitsByAgent = new Map();
    this.derived = new Map();
    this.metas = new Map();
    this.selectedId = null;
    this.connection = { ok: true, error: null };
    this.loadedOnce = false;

    /** @type {Map<string, Array>} */
    this.serverRows = new Map();
    /** @type {Map<string, Array>} */
    this.localRows = new Map();
    /** @type {Map<string, boolean>} */
    this.historySupported = new Map();
    this.deliveries = [];

    this.layoutOverride = null;
    this.oscLayoutMode = null;

    this.input = { text: "", cursor: 0, history: [], historyIndex: null, draft: "" };
    this.pendingAttachments = [];
    this.scrollOffset = 0;
    this.sending = false;
    this.uploading = false;

    this.promptSession = null;
    this.revealDetached = false;
    this.dismissedPrompts = new Set();
    this.dismissedApprovals = new Set();
    this.toast = null;
    this.toastTimer = null;
  }

  // ---- lifecycle -----------------------------------------------------------

  async start() {
    this.running = true;
    await this.tick();
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = null;
    try {
      this.reporter.clear();
    } catch {
      // Terminal already gone.
    }
  }

  #schedule(delay = this.intervalMs) {
    if (!this.running) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, delay);
    if (!this.keepAlive) this.timer.unref?.();
  }

  /** One poll without timers. Used by `osc --once` and tests. */
  async pollOnce() {
    try {
      await this.#pollOnce();
    } catch (error) {
      this.connection = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    this.loadedOnce = true;
    this.onUpdate?.();
  }

  requestTick() {
    if (!this.running) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    void this.tick();
  }

  async tick() {
    if (!this.running) return;
    if (this.tickPromise) {
      this.tickQueued = true;
      return this.tickPromise;
    }
    this.tickPromise = (async () => {
      let rounds = 0;
      do {
        this.tickQueued = false;
        try {
          await this.#pollOnce();
        } catch (error) {
          this.connection = { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
        rounds += 1;
      } while (this.tickQueued && this.running && rounds < MAX_CATCHUP_TICKS);
      this.loadedOnce = true;
      this.onUpdate?.();
      this.#schedule();
    })().finally(() => {
      this.tickPromise = null;
    });
    return this.tickPromise;
  }

  // ---- data polling --------------------------------------------------------

  async #pollOnce() {
    let agents;
    try {
      agents = await this.api.listAgents();
      this.connection = { ok: true, error: null };
    } catch (error) {
      this.connection = { ok: false, error: error instanceof Error ? error.message : String(error) };
      this.#updateOsc();
      return;
    }
    this.agents = agents.filter((agent) => agent && typeof agent.id === "string");

    // Pick a selected agent when none is selected or the previous one is gone.
    if (!this.selectedId || !this.agents.some((agent) => agent.id === this.selectedId)) {
      const wanted = this.agentRef ? findAgent(this.agents, this.agentRef) : null;
      // A pane that watches one agent must not jump to another agent.
      const next = this.agentRef ? wanted?.id ?? null : wanted?.id ?? this.agents[0]?.id ?? null;
      if (next !== this.selectedId) {
        this.selectedId = next;
        this.scrollOffset = 0;
        this.promptSession = null;
        this.#clearUnseen(next);
      }
    }
    const selected = this.selectedAgent;

    // Pending requests for all agents, so OSC kinds and sidebar hints are right.
    const pendingByAgent = new Map();
    const waitsByAgent = new Map();
    await Promise.all(
      this.agents.map(async (agent) => {
        try {
          pendingByAgent.set(agent.id, await this.api.getPending(agent.id));
        } catch {
          pendingByAgent.set(agent.id, this.pendingByAgent.get(agent.id) ?? emptyPending());
        }
        // Waits are what an agent opened while it waits for a teammate to
        // answer. Cheap: the API short-circuits when the host has no route.
        try {
          const waits = await this.api.getAgentWaits?.(agent.id);
          waitsByAgent.set(agent.id, Array.isArray(waits?.waits) ? waits.waits : []);
        } catch {
          waitsByAgent.set(agent.id, this.waitsByAgent.get(agent.id) ?? []);
        }
      }),
    );
    this.pendingByAgent = pendingByAgent;
    this.waitsByAgent = waitsByAgent;

    // Conversation for the selected agent, when the host serves the read route.
    if (selected && this.historySupported.get(selected.id) !== false) {
      try {
        const payload = await this.api.getConversation(selected.id, { limit: this.config.transcriptLimit });
        if (payload === null) {
          this.historySupported.set(selected.id, false);
        } else {
          this.historySupported.set(selected.id, true);
          this.serverRows.set(selected.id, normalizeTranscript(payload, { agentName: selected.name, t: this.t }));
          this.#reconcileEchoes(selected.id);
        }
      } catch {
        // Keep the previous transcript; the next poll retries.
      }
    }

    await this.#pollDeliveries();

    // Observe status transitions for OSC done/error.
    const nextDerived = new Map();
    for (const agent of this.agents) {
      const status = displayStatus(agent, this.pendingByAgent.get(agent.id), Date.now());
      nextDerived.set(agent.id, status);
      const previous = this.derived.get(agent.id);
      const meta = this.metas.get(agent.id) ?? {};
      const finished = previous === "working" || previous === "queued" || previous === "needs-person";
      if (finished && status === "ready" && !meta.error) {
        meta.completed = true;
        meta.doneMessage = this.#lastAssistantSnippet(agent.id) ?? meta.doneMessage ?? this.t("app.doneDefault");
      } else if (status === "working" || status === "queued" || status === "needs-person") {
        meta.completed = false;
        meta.error = null;
      }
      this.metas.set(agent.id, meta);
    }
    this.derived = nextDerived;
    for (const id of [...this.metas.keys()]) {
      if (!this.agents.some((agent) => agent.id === id)) this.metas.delete(id);
    }

    this.#syncAttention();
    this.#expireToast();
    this.#updateOsc();
  }

  #lastAssistantSnippet(agentId) {
    const rows = this.serverRows.get(agentId);
    if (!rows) return null;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (rows[i].role === "assistant" && rows[i].kind !== "thinking" && rows[i].text.trim()) {
        return oneLine(rows[i].text, 110);
      }
    }
    return null;
  }

  async #pollDeliveries() {
    if (this.deliveries.length === 0) return;
    const remaining = [];
    for (const watch of this.deliveries) {
      let delivery;
      try {
        delivery = await this.api.getDelivery(watch.agentId, watch.deliveryId);
      } catch {
        remaining.push(watch);
        continue;
      }
      if (!delivery || !TERMINAL.has(delivery.status)) {
        remaining.push(watch);
        continue;
      }
      const agent = this.agents.find((item) => item.id === watch.agentId);
      const agentName = agent?.name ?? "Agente";
      const meta = this.metas.get(watch.agentId) ?? {};
      if (delivery.status === "completed") {
        const answer = [ ...(delivery.earlierAnswers ?? []), delivery.answer ].filter(Boolean).join("\n\n");
        if (this.historySupported.get(watch.agentId) !== true) {
          this.#localRows(watch.agentId).push(...finalAnswerRows(agentName, delivery));
        }
        meta.doneMessage = answer ? oneLine(answer, 110) : meta.doneMessage ?? this.t("app.doneDefault");
      } else {
        const reason =
          delivery.error ||
          (delivery.status === "cancelled"
            ? this.t("app.taskFailedReason.cancelled")
            : delivery.status === "interrupted"
              ? this.t("app.taskFailedReason.interrupted")
              : this.t("app.taskFailedReason.failed"));
        meta.error = oneLine(reason, 120);
        meta.completed = false;
        if (this.historySupported.get(watch.agentId) !== true) {
          this.#localRows(watch.agentId).push({
            id: `local-error-${randomUUID()}`,
            role: "system",
            label: this.t("common.system"),
            text: this.t("app.systemTaskError", { name: agentName, reason: oneLine(reason, 200) }),
            createdAt: new Date().toISOString(),
          });
        }
        this.#toast(this.t("app.taskFailed", { name: agentName, reason: oneLine(reason, 80) }), "error");
      }
      this.metas.set(watch.agentId, meta);
    }
    this.deliveries = remaining;
  }

  #reconcileEchoes(agentId) {
    const rows = this.serverRows.get(agentId) ?? [];
    const locals = this.localRows.get(agentId) ?? [];
    const claimed = new Set(locals.filter((row) => row.role === "user" && row.serverId).map((row) => row.serverId));
    for (const echo of locals) {
      if (echo.role !== "user" || echo.matched) continue;
      const text = echo.text.trim();
      const echoAttachment = (echo.attachments ?? []).map((item) => item.name).join("|");
      const candidate = rows.find(
        (row) =>
          row.role === "user" &&
          row.text.trim() === text &&
          (text !== "" || (row.attachments ?? []).map((item) => item.name).join("|") === echoAttachment) &&
          !claimed.has(row.id),
      );
      if (candidate) {
        echo.matched = true;
        echo.serverId = candidate.id;
        claimed.add(candidate.id);
      }
    }
    // A reset transcript (new chat) no longer contains matched echoes; forget them.
    const present = new Set(rows.map((row) => row.id));
    this.localRows.set(
      agentId,
      locals.filter((row) => row.role !== "user" || !row.matched || present.has(row.serverId)),
    );
  }

  #localRows(agentId) {
    let rows = this.localRows.get(agentId);
    if (!rows) {
      rows = [];
      this.localRows.set(agentId, rows);
    }
    return rows;
  }

  // ---- derived view state --------------------------------------------------

  get selectedAgent() {
    return this.agents.find((agent) => agent.id === this.selectedId) ?? null;
  }

  effectiveMode() {
    // Ctrl+B sets a temporary override; otherwise the configuration decides.
    if (this.layoutOverride) return this.layoutOverride;
    const layout = this.config.layout;
    if (layout === "single" || layout === "dashboard") return layout;
    return (this.terminalWidth || 100) >= MIN_DASHBOARD_WIDTH ? "dashboard" : "single";
  }

  #pendingFor(agentId) {
    return this.pendingByAgent.get(agentId) ?? emptyPending();
  }

  #syncAttention() {
    const pending = this.selectedId ? this.#pendingFor(this.selectedId) : emptyPending();
    const promptIds = new Set(pending.prompts.map((prompt) => prompt.requestId));
    const approvalIds = new Set(pending.approvals.map((approval) => approval.requestId));
    for (const id of [...this.dismissedPrompts]) if (!promptIds.has(id)) this.dismissedPrompts.delete(id);
    for (const id of [...this.dismissedApprovals]) if (!approvalIds.has(id)) this.dismissedApprovals.delete(id);

    if (pending.prompts.length === 0) this.revealDetached = false;
    // Detached questions do not hold the turn, so they never open by themselves.
    const candidate = pending.prompts.find(
      (prompt) => !this.dismissedPrompts.has(prompt.requestId) && (this.revealDetached || !prompt.detached),
    );
    if (!candidate) {
      this.promptSession = null;
    } else if (!this.promptSession || this.promptSession.requestId !== candidate.requestId) {
      this.promptSession = newPromptSession(candidate, this.selectedId);
    }
  }

  #expireToast() {
    if (this.toast && this.toast.expiresAt <= Date.now()) this.toast = null;
  }

  #toast(text, tone = "ok", duration = 3500) {
    this.toast = { text, tone, expiresAt: Date.now() + duration };
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastTimer = null;
      if (this.toast && this.toast.expiresAt <= Date.now()) {
        this.toast = null;
        this.onUpdate?.();
      }
    }, duration + 20);
    this.toastTimer.unref?.();
    this.onUpdate?.();
  }

  #clearUnseen(agentId) {
    if (!agentId) return;
    const meta = this.metas.get(agentId);
    if (meta && (meta.completed || meta.error)) {
      meta.completed = false;
      meta.error = null;
    }
  }

  // ---- render input --------------------------------------------------------

  view() {
    const mode = this.effectiveMode();
    const selected = this.selectedAgent;
    const pending = selected ? this.#pendingFor(selected.id) : null;
    const approval = pending?.approvals?.find((item) => !this.dismissedApprovals.has(item.requestId)) ?? null;
    const visiblePrompt = approval ? null : this.promptSession;
    let promptView = null;
    if (visiblePrompt) {
      const prompt = pending?.prompts?.find((item) => item.requestId === visiblePrompt.requestId);
      if (prompt) {
        const question = prompt.requiresOpenBot ? null : prompt.questions?.[visiblePrompt.qIndex] ?? null;
        promptView = {
          ...visiblePrompt,
          requiresOpenBot: Boolean(prompt.requiresOpenBot),
          questions: prompt.questions ?? [],
          question,
          multiSelect: Boolean(question?.multiSelect),
        };
      }
    }
    const messages = selected ? this.#composeMessages(selected) : [];
    return {
      config: this.config,
      colors: this.colors,
      mode,
      agents: this.agents,
      pendingByAgent: this.pendingByAgent,
      waitsByAgent: this.waitsByAgent,
      selectedId: this.selectedId,
      selectedAgent: selected,
      pendingForSelected: pending,
      connection: this.connection,
      historySupported: selected ? this.historySupported.get(selected.id) ?? null : null,
      messages,
      scrollOffset: this.scrollOffset,
      input: this.input,
      attachments: this.pendingAttachments,
      uploading: this.uploading,
      t: this.t,
      prompt: promptView,
      approval: approval ? { ...approval, agentName: selected?.name } : null,
      hideApproval: !approval && !promptView && (pending?.approvals?.length ?? 0) > 0,
      hidePrompt: !approval && !promptView && (pending?.prompts?.length ?? 0) > 0,
      toast: this.toast,
      sending: this.sending,
      oscEnabled: this.reporter.active,
      derivedStatus: (agentId) => this.derived.get(agentId) ?? "ready",
      now: Date.now(),
    };
  }

  #composeMessages(agent) {
    const server = (this.serverRows.get(agent.id) ?? []).map((row) => ({
      ...row,
      label: row.role === "assistant" ? agent.name : row.label,
    }));
    const locals = this.localRows.get(agent.id) ?? [];
    let rows;
    const localAttachments = (row) =>
      Array.isArray(row.attachments) && row.attachments.length > 0 ? row.attachments : undefined;
    if (this.historySupported.get(agent.id) === true) {
      const pendingEchoes = locals
        .filter((row) => row.role === "user" && !row.matched)
        .map((row) => ({
          id: row.id,
          role: "user",
          label: this.t("common.you"),
          text: row.text,
          createdAt: row.createdAt,
          pending: row.state === "sending" || row.state === "sent",
          failed: row.state === "failed",
          attachments: localAttachments(row),
        }));
      rows = [...server, ...pendingEchoes];
    } else {
      rows = locals
        .map((row) => {
          if (row.role === "user") {
            return {
              id: row.id,
              role: "user",
              label: this.t("common.you"),
              text: row.text,
              createdAt: row.createdAt,
              // Only the request in flight is pending; a sent message waits for the agent.
              pending: row.state === "sending" ? true : undefined,
              failed: row.state === "failed",
              attachments: localAttachments(row),
            };
          }
          return {
            id: row.id,
            role: row.role,
            label: row.role === "assistant" ? agent.name : row.label,
            text: row.text,
            createdAt: row.createdAt,
          };
        })
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    }
    // A streaming thinking block is live activity: pin it to the end of the
    // transcript even when messages arrived while the turn was running.
    const settled = [];
    const live = [];
    for (const row of rows) {
      (row.kind === "thinking" && row.streaming ? live : settled).push(row);
    }
    rows = [...settled, ...live];
    return rows.slice(-this.config.transcriptLimit);
  }

  // ---- OSC 7501 ------------------------------------------------------------

  #updateOsc() {
    if (!this.reporter.active) return;
    const mode = this.effectiveMode();
    const pendingFor = new Map();
    for (const agent of this.agents) pendingFor.set(agent.id, this.#pendingFor(agent.id));
    const osc = { app: this.config.osc.app, title: this.config.osc.title };

    if (this.oscLayoutMode !== mode) {
      // Records from a previous layout would otherwise stay beside the new ones.
      if (this.oscLayoutMode !== null) this.reporter.clear();
      this.oscLayoutMode = mode;
    }
    if (!this.connection.ok) return;

    if (mode === "dashboard") {
      if (this.config.osc.agents) {
        const records = dashboardRecords(this.agents, pendingFor, this.metas, osc, this.t);
        this.reporter.reportAll(records);
      } else {
        const rootOnly = dashboardRecords(this.agents, pendingFor, this.metas, osc, this.t).slice(0, 1);
        this.reporter.reportAll(rootOnly);
      }
      return;
    }
    const agent = this.selectedAgent;
    if (!agent) {
      this.reporter.clear();
      return;
    }
    const meta = { ...(this.metas.get(agent.id) ?? {}), now: Date.now() };
    const records = singleAgentRecords(agent, pendingFor.get(agent.id), meta, { t: this.t }, osc);
    this.reporter.reportAll(records);
  }

  // ---- actions -------------------------------------------------------------

  #pushHistory(text) {
    const history = this.input.history;
    if (history[history.length - 1] !== text) history.push(text);
    while (history.length > 100) history.shift();
    this.input.historyIndex = null;
    this.input.draft = "";
  }

  insertText(text) {
    const clean = cleanPaste(text);
    if (!clean) return;
    const room = MAX_INPUT_CHARS - this.input.text.length;
    if (room <= 0) return;
    const piece = clean.slice(0, room);
    this.input.text = `${this.input.text.slice(0, this.input.cursor)}${piece}${this.input.text.slice(this.input.cursor)}`;
    this.input.cursor += piece.length;
    this.input.historyIndex = null;
  }

  async #extractDraftImageAttachments(draft, tokens) {
    if (tokens.length === 0) return { text: draft, attachments: [] };
    const attachments = [];
    let text = draft;
    for (const token of tokens) {
      if (this.pendingAttachments.length + attachments.length >= MAX_PENDING_ATTACHMENTS) break;
      const image = await Promise.resolve(this.readImageFile(token.path)).catch(() => null);
      if (!image) continue;
      attachments.push({
        localId: randomUUID(),
        name: image.name || `screenshot-${Date.now()}.png`,
        mimeType: image.mimeType || "image/png",
        bytes: Buffer.from(image.bytes),
        size: image.size ?? image.bytes.byteLength,
      });
      text = text.split(token.raw).join(" ");
    }
    if (attachments.length > 0) {
      this.#toast(
        this.t("app.clipboardAdded", {
          name: attachments[0].name,
          size: formatBytes(attachments[0].size),
        }),
        "ok",
        2500,
      );
    }
    return { text: text.replace(/[ \t]{2,}/gu, " ").trim(), attachments };
  }

  async submitMessage() {
    if (this.config.readonly) {
      this.#toast(this.t("app.readonlySend"), "error");
      return;
    }
    const agent = this.selectedAgent;
    if (!agent || this.sending) return;
    // Image paths pasted or typed into the draft become attachments, so the
    // terminal paste of a file path sends the file and not the route.
    const draftTokens = findImagePathTokens(this.input.text);
    let text = this.input.text;
    let draftAttachments = [];
    if (draftTokens.length > 0) {
      const draft = await this.#extractDraftImageAttachments(this.input.text, draftTokens);
      text = draft.text;
      draftAttachments = draft.attachments;
    }
    const attachments = [...this.pendingAttachments.slice(), ...draftAttachments].slice(0, MAX_PENDING_ATTACHMENTS);
    if (!text.trim() && attachments.length === 0) return;
    if (text.trim()) this.#pushHistory(text);
    this.input.text = "";
    this.input.cursor = 0;
    this.pendingAttachments = [];
    this.scrollOffset = 0;
    this.#clearUnseen(agent.id);
    this.#updateOsc();
    const echoAttachments = attachments.map((item) => ({
      id: item.localId,
      name: item.name,
      mimeType: item.mimeType,
      size: item.size,
      kind: item.mimeType.startsWith("image/") ? "image" : "file",
    }));
    const echo = {
      id: `local-${randomUUID()}`,
      role: "user",
      text,
      createdAt: new Date().toISOString(),
      state: "sending",
      matched: false,
      ...(echoAttachments.length > 0 ? { attachments: echoAttachments } : {}),
    };
    // A retry with the same text replaces the failed attempt.
    const previous = this.#localRows(agent.id);
    this.localRows.set(
      agent.id,
      previous.filter(
        (row) =>
          !(
            row.role === "user" &&
            row.state === "failed" &&
            row.text === text &&
            (row.attachments ?? []).length === echoAttachments.length
          ),
      ),
    );
    this.#localRows(agent.id).push(echo);
    this.sending = true;
    this.onUpdate?.();
    try {
      const attachmentDraftIds = [];
      if (attachments.length > 0) {
        this.uploading = true;
        this.onUpdate?.();
        for (const attachment of attachments) {
          if (attachment.serverId) {
            attachmentDraftIds.push(attachment.serverId);
            continue;
          }
          const uploaded = await this.api.uploadAttachment({
            name: attachment.name,
            mimeType: attachment.mimeType,
            bytes: attachment.bytes,
          });
          attachment.serverId = uploaded.id;
          attachmentDraftIds.push(uploaded.id);
        }
        this.uploading = false;
      }
      const receipt = await this.api.sendMessage(
        agent.id,
        text,
        `terminal-${randomUUID()}`,
        attachmentDraftIds.length > 0 ? { attachmentDraftIds } : undefined,
      );
      echo.state = "sent";
      echo.messageId = receipt?.messageId;
      if (this.api.supportsDelivery !== false) {
        const delivery =
          receipt?.deliveries?.find((item) => item.recipientAgentId === agent.id) ?? receipt?.deliveries?.[0];
        if (delivery?.id) {
          this.deliveries.push({ deliveryId: delivery.id, agentId: agent.id, echoId: echo.id });
        }
      }
      this.#syncAttention();
      this.requestTick();
    } catch (error) {
      echo.state = "failed";
      const message = error instanceof Error ? error.message : String(error);
      const prefix = this.uploading ? "app.uploadFailed" : "app.sendFailed";
      this.#toast(this.t(prefix, { message: oneLine(message, 120) }), "error", 5000);
      // Put the message back only when the input is still empty.
      if (this.input.text === "" && this.pendingAttachments.length === 0) {
        this.input.text = text;
        this.input.cursor = text.length;
        this.pendingAttachments = attachments;
      }
    } finally {
      this.uploading = false;
      this.sending = false;
      this.onUpdate?.();
    }
  }

  async #pasteClipboardImage() {
    if (this.config.readonly) {
      this.#toast(this.t("app.readonlySend"), "error");
      return;
    }
    if (!this.selectedAgent) return;
    if (this.pendingAttachments.length >= MAX_PENDING_ATTACHMENTS) {
      this.#toast(this.t("app.attachmentLimit", { count: MAX_PENDING_ATTACHMENTS }), "error");
      return;
    }
    let image;
    try {
      image = await this.readClipboardImage();
    } catch (error) {
      const code = error?.code;
      const message = error instanceof Error ? error.message : String(error);
      if (code === "no_image") this.#toast(this.t("app.clipboardNoImage"), "error", 3000);
      else if (code === "unsupported") this.#toast(this.t("app.clipboardUnsupported"), "error", 4500);
      else if (code === "too_large") {
        this.#toast(
          this.t("app.clipboardTooLarge", {
            size: formatBytes(error?.size ?? MAX_CLIPBOARD_IMAGE_BYTES),
            max: formatBytes(MAX_CLIPBOARD_IMAGE_BYTES),
          }),
          "error",
          4500,
        );
      } else this.#toast(this.t("app.clipboardUnavailable", { message: oneLine(message, 100) }), "error", 4500);
      this.onUpdate?.();
      return;
    }
    if (!image || !image.bytes) {
      this.#toast(this.t("app.clipboardNoImage"), "error", 3000);
      this.onUpdate?.();
      return;
    }
    const attachment = {
      localId: randomUUID(),
      name: image.name || `screenshot-${Date.now()}.png`,
      mimeType: image.mimeType || "image/png",
      bytes: Buffer.from(image.bytes),
      size: image.size ?? image.bytes.byteLength,
    };
    this.pendingAttachments.push(attachment);
    this.#toast(
      this.t("app.clipboardAdded", { name: attachment.name, size: formatBytes(attachment.size) }),
      "ok",
      2500,
    );
    this.onUpdate?.();
  }

  #currentPromptQuestion() {
    if (!this.selectedId || !this.promptSession) return null;
    const pending = this.#pendingFor(this.selectedId);
    const prompt = pending.prompts.find((item) => item.requestId === this.promptSession.requestId);
    if (!prompt) return null;
    const question = prompt.requiresOpenBot ? null : prompt.questions?.[this.promptSession.qIndex] ?? null;
    return { prompt, question };
  }

  async #recordPromptAnswer(questionId, values) {
    const session = this.promptSession;
    if (!session || session.submitting) return;
    const { prompt } = this.#currentPromptQuestion() ?? {};
    if (!prompt) return;
    if (this.config.readonly) {
      this.#toast(this.t("app.readonlyPrompt"), "error");
      return;
    }
    session.answers[questionId] = values;
    const nextIndex = session.qIndex + 1;
    if (nextIndex < prompt.questions.length) {
      session.qIndex = nextIndex;
      session.selection = 0;
      session.multi = new Set();
      session.text = "";
      session.cursor = 0;
      this.onUpdate?.();
      return;
    }
    session.submitting = true;
    this.onUpdate?.();
    try {
      await this.api.answerPrompt(prompt.agentId ?? session.agentId ?? this.selectedId, prompt.requestId, session.answers);
      if (this.promptSession === session) this.promptSession = null;
      this.dismissedPrompts.delete(prompt.requestId);
      this.#clearUnseen(session.agentId);
      this.#toast(this.t("app.answerSent"), "ok");
      this.requestTick();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#toast(this.t("app.answerFailed", { message: oneLine(message, 120) }), "error", 5000);
      // Keep the answer so the person can try again; step back to this question.
      session.submitting = false;
      session.qIndex = Math.max(0, nextIndex - 1);
      delete session.answers[questionId];
      this.onUpdate?.();
    }
  }

  #submitOption(question, index) {
    const options = questionOptions(question);
    if (!options || !options[index]) return;
    if (question.multiSelect) {
      const label = optionLabel(options[index]);
      if (!label) return;
      if (this.promptSession.multi.has(index)) this.promptSession.multi.delete(index);
      else this.promptSession.multi.add(index);
      this.promptSession.selection = index;
      this.onUpdate?.();
      return;
    }
    void this.#recordPromptAnswer(question.id, [optionLabel(options[index])]);
  }

  #submitPromptEnter() {
    const current = this.#currentPromptQuestion();
    if (!current) return;
    const { prompt, question } = current;
    if (!question) {
      this.#toast(this.t("app.promptOnlyOpenBot"), "error");
      return;
    }
    const options = questionOptions(question);
    const session = this.promptSession;
    if (options) {
      if (question.multiSelect) {
        if (session.multi.size === 0) {
          this.#toast(this.t("app.chooseOption"), "error");
          return;
        }
        const values = [...session.multi].sort((a, b) => a - b).map((index) => optionLabel(options[index])).filter(Boolean);
        void this.#recordPromptAnswer(question.id, values);
      } else {
        const option = options[session.selection];
        if (!option) return;
        void this.#recordPromptAnswer(question.id, [optionLabel(option)]);
      }
      return;
    }
    const text = session.text.trim();
    if (!text) {
      this.#toast(this.t("app.writeAnswer"), "error");
      return;
    }
    const values = question.multiSelect ? parseMultiLines(session.text) : [text];
    if (values.length === 0) {
      this.#toast(this.t("app.writeOption"), "error");
      return;
    }
    void this.#recordPromptAnswer(question.id, values);
  }

  async #respondApproval(approval, decision) {
    if (this.config.readonly) {
      this.#toast(this.t("app.readonlyApproval"), "error");
      return;
    }
    try {
      await this.api.respondApproval(approval.agentId ?? this.selectedId, approval.requestId, decision);
      this.dismissedApprovals.delete(approval.requestId);
      const pending = this.pendingByAgent.get(this.selectedId);
      if (pending) pending.approvals = pending.approvals.filter((item) => item.requestId !== approval.requestId);
      this.#toast(this.t(decision === "accept" ? "app.approvalAccepted" : "app.approvalRejected"), "ok");
      this.requestTick();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#toast(this.t("app.approvalFailed", { message: oneLine(message, 110) }), "error", 5000);
      this.requestTick();
    }
  }

  #cycleAgent(direction) {
    if (this.agents.length < 2) return;
    const index = this.agents.findIndex((agent) => agent.id === this.selectedId);
    const next = this.agents[(index + direction + this.agents.length) % this.agents.length];
    if (!next || next.id === this.selectedId) return;
    this.selectedId = next.id;
    this.scrollOffset = 0;
    this.promptSession = null;
    this.#clearUnseen(next.id);
    this.#syncAttention();
    this.#updateOsc();
    this.requestTick();
  }

  #toggleSidebar() {
    const mode = this.effectiveMode();
    this.layoutOverride = mode === "dashboard" ? "single" : "dashboard";
    this.#updateOsc();
  }

  #scroll(delta) {
    this.scrollOffset = Math.max(0, this.scrollOffset + delta);
  }

  /** Visible transcript rows for PgUp/PgDn; the TUI updates it on every frame. */
  pageStep() {
    return Math.max(1, this.pageSize || 10);
  }

  #handleInputKey(token) {
    const name = token.name;
    const input = this.input;
    const inputEmpty = input.text === "";
    switch (name) {
      case "char":
        this.insertText(token.ch);
        return true;
      case "paste":
        this.insertText(token.text);
        return true;
      case "ctrl+v":
        void this.#pasteClipboardImage();
        return true;
      case "enter":
        void this.submitMessage();
        return true;
      case "ctrl+j":
      case "shift+enter":
      case "alt+enter":
        this.insertText("\n");
        return true;
      case "backspace":
        if (input.cursor > 0) {
          const previous = prevGraphemeIndex(input.text, input.cursor);
          input.text = `${input.text.slice(0, previous)}${input.text.slice(input.cursor)}`;
          input.cursor = previous;
          input.historyIndex = null;
        } else if (input.text === "" && this.pendingAttachments.length > 0) {
          const removed = this.pendingAttachments.pop();
          this.#toast(this.t("app.attachmentRemoved", { name: removed.name }), "ok", 1800);
        }
        return true;
      case "delete":
        if (input.cursor < input.text.length) {
          const next = nextGraphemeIndex(input.text, input.cursor);
          input.text = `${input.text.slice(0, input.cursor)}${input.text.slice(next)}`;
          input.historyIndex = null;
        }
        return true;
      case "left":
        input.cursor = prevGraphemeIndex(input.text, input.cursor);
        return true;
      case "right":
        input.cursor = nextGraphemeIndex(input.text, input.cursor);
        return true;
      case "home":
      case "ctrl+a":
        input.cursor = 0;
        return true;
      case "end":
      case "ctrl+e":
        input.cursor = input.text.length;
        return true;
      case "ctrl+u":
        input.text = input.text.slice(input.cursor);
        input.cursor = 0;
        input.historyIndex = null;
        return true;
      case "ctrl+k":
        input.text = input.text.slice(0, input.cursor);
        input.historyIndex = null;
        return true;
      case "ctrl+w": {
        const start = deleteWordBefore(input.text, input.cursor);
        input.text = `${input.text.slice(0, start)}${input.text.slice(input.cursor)}`;
        input.cursor = start;
        input.historyIndex = null;
        return true;
      }
      case "up":
      case "down": {
        if (input.history.length === 0) return true;
        if (input.historyIndex === null) {
          input.draft = input.text;
          input.historyIndex = input.history.length;
        }
        let index = input.historyIndex + (name === "up" ? -1 : 1);
        if (index < 0) index = 0;
        if (index >= input.history.length) {
          input.historyIndex = null;
          input.text = input.draft;
          input.cursor = input.text.length;
        } else {
          input.historyIndex = index;
          input.text = input.history[index] ?? "";
          input.cursor = input.text.length;
        }
        return true;
      }
      case "alt+up":
        this.#scroll(1);
        return true;
      case "alt+down":
        this.#scroll(-1);
        return true;
      case "pageup":
        this.#scroll(this.pageStep());
        return true;
      case "pagedown":
        this.#scroll(-this.pageStep());
        return true;
      case "escape":
        this.scrollOffset = 0;
        return true;
      default:
        return false;
    }
  }

  #editPromptText(token, session) {
    const edit = (text, cursor) => {
      session.text = text;
      session.cursor = cursor;
    };
    switch (token.name) {
      case "char":
        if (isPrintable(token)) {
          const t = token.ch === "\t" ? "  " : token.ch;
          edit(`${session.text.slice(0, session.cursor)}${t}${session.text.slice(session.cursor)}`, session.cursor + t.length);
        }
        return;
      case "paste":
        {
          const piece = cleanPaste(token.text);
          edit(`${session.text.slice(0, session.cursor)}${piece}${session.text.slice(session.cursor)}`, session.cursor + piece.length);
        }
        return;
      case "ctrl+j":
        edit(`${session.text.slice(0, session.cursor)}\n${session.text.slice(session.cursor)}`, session.cursor + 1);
        return;
      case "backspace":
        if (session.cursor > 0) {
          const previous = prevGraphemeIndex(session.text, session.cursor);
          edit(`${session.text.slice(0, previous)}${session.text.slice(session.cursor)}`, previous);
        }
        return;
      case "delete":
        if (session.cursor < session.text.length) {
          const next = nextGraphemeIndex(session.text, session.cursor);
          edit(`${session.text.slice(0, session.cursor)}${session.text.slice(next)}`, session.cursor);
        }
        return;
      case "left":
        edit(session.text, prevGraphemeIndex(session.text, session.cursor));
        return;
      case "right":
        edit(session.text, nextGraphemeIndex(session.text, session.cursor));
        return;
      case "home":
      case "ctrl+a":
        edit(session.text, 0);
        return;
      case "end":
      case "ctrl+e":
        edit(session.text, session.text.length);
        return;
      case "ctrl+u":
        edit(session.text.slice(session.cursor), 0);
        return;
      case "ctrl+k":
        edit(session.text.slice(0, session.cursor), session.cursor);
        return;
      case "ctrl+w": {
        const start = deleteWordBefore(session.text, session.cursor);
        edit(`${session.text.slice(0, start)}${session.text.slice(session.cursor)}`, start);
        return;
      }
      default:
        return;
    }
  }

  #handlePromptKey(token) {
    const session = this.promptSession;
    if (!session) return false;
    const current = this.#currentPromptQuestion();
    if (!current) return false;
    const { prompt, question } = current;
    if (token.name === "escape") {
      this.dismissedPrompts.add(prompt.requestId);
      this.promptSession = null;
      this.onUpdate?.();
      return true;
    }
    if (!question) {
      // The question is private or needs OpenBot: say it instead of doing nothing.
      if (token.name === "enter") {
        this.#toast(this.t("app.promptOnlyOpenBot"), "error");
      }
      return true;
    }
    const options = questionOptions(question);
    if (options) {
      if (token.name === "up") {
        session.selection = (session.selection - 1 + options.length) % options.length;
        return true;
      }
      if (token.name === "down") {
        session.selection = (session.selection + 1) % options.length;
        return true;
      }
      if (token.name === "enter") {
        this.#submitPromptEnter();
        return true;
      }
      if (question.multiSelect && (token.name === "char" && token.ch === " ")) {
        this.#submitOption(question, session.selection);
        return true;
      }
      if (token.name === "char" && /^[1-9]$/u.test(token.ch)) {
        const index = Number(token.ch) - 1;
        if (index < options.length) this.#submitOption(question, index);
        return true;
      }
      return false;
    }
    if (token.name === "enter") {
      this.#submitPromptEnter();
      return true;
    }
    if (token.name === "up" || token.name === "down") return true;
    this.#editPromptText(token, session);
    return true;
  }

  #handleApprovalKey(token, approval) {
    if (token.name === "escape") {
      this.dismissedApprovals.add(approval.requestId);
      this.onUpdate?.();
      return true;
    }
    if (token.name === "char") {
      const ch = token.ch.toLocaleLowerCase();
      if (ch === "a") {
        void this.#respondApproval(approval, "accept");
        return true;
      }
      if (ch === "r") {
        void this.#respondApproval(approval, "decline");
        return true;
      }
    }
    return true;
  }

  /** Handle one parsed key token. Returns true when the key was used. */
  handleKey(token) {
    if (!token) return false;
    const keys = this.config.keys;
    if (token.name === keys.quit || token.name === keys.quitAlt) {
      this.quitHandler?.();
      return true;
    }

    const selectedId = this.selectedId;
    const pending = selectedId ? this.#pendingFor(selectedId) : emptyPending();
    const approval = pending.approvals.find((item) => !this.dismissedApprovals.has(item.requestId)) ?? null;

    // Changing the agent is always possible: the approval panel has no text input.
    if (token.name === keys.nextAgent) {
      this.#cycleAgent(1);
      return true;
    }
    if (token.name === keys.prevAgent) {
      this.#cycleAgent(-1);
      return true;
    }

    if (approval) return this.#handleApprovalKey(token, approval);

    if (this.promptSession) {
      const handled = this.#handlePromptKey(token);
      if (handled) {
        this.onUpdate?.();
        return true;
      }
    }

    if (token.name === keys.toggleSidebar) {
      if (!this.promptSession) this.#toggleSidebar();
      this.onUpdate?.();
      return true;
    }
    if (token.name === keys.prompts) {
      if (!this.promptSession && pending.prompts.length > 0) {
        this.revealDetached = pending.prompts.some((prompt) => prompt.detached);
        for (const prompt of pending.prompts) this.dismissedPrompts.delete(prompt.requestId);
        this.#syncAttention();
      } else if (pending.prompts.length === 0) {
        this.#toast(this.t("app.noPrompts"), "ok", 1800);
      }
      this.onUpdate?.();
      return true;
    }
    if (token.name === keys.approvals) {
      if (!approval && pending.approvals.length > 0) {
        for (const item of pending.approvals) this.dismissedApprovals.delete(item.requestId);
      } else if (pending.approvals.length === 0) {
        this.#toast(this.t("app.noApprovals"), "ok", 1800);
      }
      this.onUpdate?.();
      return true;
    }
    if (token.name === keys.scrollUp) {
      this.#scroll(1);
      this.onUpdate?.();
      return true;
    }
    if (token.name === keys.scrollDown) {
      this.#scroll(-1);
      this.onUpdate?.();
      return true;
    }
    if (token.name === keys.pageUp) {
      this.#scroll(this.pageStep());
      this.onUpdate?.();
      return true;
    }
    if (token.name === keys.pageDown) {
      this.#scroll(-this.pageStep());
      this.onUpdate?.();
      return true;
    }
    if (this.promptSession) {
      // Unhandled editing keys in a prompt are consumed.
      return true;
    }
    if (token.name === "pageup" || token.name === "pagedown" || token.name === "escape") {
      const handled = this.#handleInputKey(token);
      if (handled) {
        this.onUpdate?.();
        return true;
      }
    }
    const handled = this.#handleInputKey(token);
    if (handled) this.onUpdate?.();
    return handled;
  }
}
