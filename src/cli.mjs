// Command line entry: argument parsing, commands and exit codes.
import { readFileSync } from "node:fs";
import { OpenBotApi, normalizeTranscript } from "./api.mjs";
import { TerminalApp } from "./app.mjs";
import {
  DEFAULT_CONFIG,
  THEMES,
  automationDirectory,
  defaultConfigPath,
  loadConfig,
  normalizeConfig,
  resolveColors,
  writeExampleConfig,
} from "./config.mjs";
import { Osc7501Reporter } from "./osc7501.mjs";
import { commandLogin, commandServers, commandVerify } from "./remote/account.mjs";
import { connectRemoteApi } from "./remote-api.mjs";
import { collectSnapshot } from "./snapshot.mjs";
import { displayWidth, padToWidth, style } from "./text.mjs";
import { runTui } from "./tui.mjs";

const PACKAGE = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
export const VERSION = PACKAGE.version;

const COMMANDS = new Set(["tui", "watch", "status", "osc", "config", "login", "verify", "servers", "help", "version"]);
const VALUE_OPTIONS = new Set([
  "--config",
  "--agent",
  "-a",
  "--layout",
  "--interval",
  "--sidebar-width",
  "--sidebar",
  "--theme",
  "--osc-app",
  "--osc-title",
  "--automation-dir",
  "--server",
]);
const BOOLEAN_OPTIONS = new Set([
  "-h",
  "--help",
  "-v",
  "--version",
  "--single",
  "--dashboard",
  "--no-color",
  "--readonly",
  "--ro",
  "--no-osc",
  "--force-osc",
  "--no-osc-agents",
  "--json",
  "--once",
  "--force",
]);

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

const OPTION_NAMES = {
  "-h": "help",
  "--help": "help",
  "-v": "version",
  "--version": "version",
  "--config": "config",
  "-a": "agent",
  "--agent": "agent",
  "--layout": "layout",
  "--interval": "interval",
  "--sidebar-width": "sidebarWidth",
  "--sidebar": "sidebarWidth",
  "--theme": "theme",
  "--automation-dir": "automationDir",
  "--single": "single",
  "--dashboard": "dashboard",
  "--no-color": "noColor",
  "--readonly": "readonly",
  "--ro": "readonly",
  "--no-osc": "noOsc",
  "--force-osc": "forceOsc",
  "--osc-app": "oscApp",
  "--osc-title": "oscTitle",
  "--no-osc-agents": "noOscAgents",
  "--json": "json",
  "--once": "once",
  "--force": "force",
  "--server": "server",
};

/** Parse argv (without node and script). Unknown options are usage errors. */
export function parseArgs(argv) {
  const opts = {};
  const positionals = [];
  let command = null;
  let literal = false;
  for (let i = 0; i < argv.length; i += 1) {
    const token = String(argv[i]);
    if (literal) {
      positionals.push(token);
      continue;
    }
    if (token === "--") {
      literal = true;
      continue;
    }
    if (token.startsWith("-") && token !== "-") {
      if (VALUE_OPTIONS.has(token)) {
        const value = argv[i + 1];
        if (value === undefined) throw new UsageError(`Falta el valor de ${token}.`);
        opts[OPTION_NAMES[token]] = String(value);
        i += 1;
        continue;
      }
      if (BOOLEAN_OPTIONS.has(token)) {
        opts[OPTION_NAMES[token]] = true;
        continue;
      }
      throw new UsageError(`Opción desconocida: ${token}`);
    }
    if (command === null && COMMANDS.has(token)) {
      command = token;
      continue;
    }
    positionals.push(token);
  }
  return { command: command ?? "tui", positionals, opts };
}

function parseNumber(value, name, min, max) {
  if (!/^-?\d+$/u.test(String(value).trim())) throw new UsageError(`${name} debe ser un número entero.`);
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new UsageError(`${name} debe estar entre ${min} y ${max}.`);
  }
  return number;
}

/** Apply command line options over a loaded config. */
export function applyCliOverrides(base, opts) {
  const config = structuredClone(base);
  if (opts.single && opts.dashboard) throw new UsageError("Usá --single o --dashboard, no los dos.");
  if (opts.layout !== undefined && (opts.single || opts.dashboard)) {
    throw new UsageError("Usá --layout o --single/--dashboard, no ambos.");
  }
  if (opts.layout !== undefined) {
    if (!["auto", "dashboard", "single"].includes(opts.layout)) {
      throw new UsageError('--layout debe ser "auto", "dashboard" o "single".');
    }
    config.layout = opts.layout;
  } else if (opts.single) config.layout = "single";
  else if (opts.dashboard) config.layout = "dashboard";

  if (opts.interval !== undefined) config.intervalMs = parseNumber(opts.interval, "--interval", 250, 60000);
  if (opts.sidebarWidth !== undefined) {
    config.sidebarWidth = parseNumber(opts.sidebarWidth, "--sidebar-width", 18, 60);
  }
  if (opts.theme !== undefined) {
    if (!(opts.theme in THEMES)) {
      throw new UsageError(`Tema desconocido "${opts.theme}". Temas: ${Object.keys(THEMES).join(", ")}.`);
    }
    config.theme = opts.theme;
  }
  if (opts.noColor) config.color = false;
  if (opts.readonly) config.readonly = true;
  if (opts.noOsc) config.osc.enabled = false;
  if (opts.oscApp !== undefined) {
    if (!/^[A-Za-z0-9_.+-]{1,32}$/u.test(opts.oscApp)) {
      throw new UsageError("--osc-app debe tener 1 a 32 caracteres: letras, números, _, ., + o -.");
    }
    config.osc.app = opts.oscApp;
  }
  if (opts.oscTitle !== undefined) config.osc.title = opts.oscTitle;
  if (opts.noOscAgents) config.osc.agents = false;
  return config;
}

/** Load the config file (optional) and apply command line options. */
export function buildConfig(opts = parseArgs([]).opts, { env = process.env, platform = process.platform } = {}) {
  const loaded = loadConfig({ explicitPath: opts.config, env, platform });
  const config = applyCliOverrides(loaded.config, opts);
  const normalized = normalizeConfig(config, DEFAULT_CONFIG);
  return {
    config: normalized.config,
    path: loaded.path,
    exists: loaded.exists,
    warnings: [...loaded.warnings, ...normalized.warnings],
  };
}

export function makeApi(opts, env = process.env, platform = process.platform, fetchImpl = globalThis.fetch) {
  return new OpenBotApi({
    directory: opts.automationDir || automationDirectory(env, platform),
    env,
    platform,
    fetchImpl,
  });
}

/** Resolve an exact id or a unique name that ignores case. */
export function resolveAgent(agents, reference) {
  const text = String(reference ?? "").trim();
  const byId = agents.find((agent) => agent.id === text);
  if (byId) return byId;
  const lower = text.toLocaleLowerCase();
  const named = agents.filter((agent) => String(agent.name ?? "").trim().toLocaleLowerCase() === lower);
  if (named.length === 1) return named[0];
  if (named.length > 1) {
    throw new UsageError(`Hay ${named.length} agentes que se llaman "${text}". Usá el ID.`);
  }
  const available = agents.map((agent) => agent.name).join(", ");
  throw new UsageError(
    `No hay ningún agente con Local scripts activado que se llame "${text}".${available ? ` Disponibles: ${available}.` : ""}`,
  );
}

function pendingSummary(pending) {
  const parts = [];
  if (pending?.prompts) parts.push(`${pending.prompts} ${pending.prompts === 1 ? "pregunta" : "preguntas"}`);
  if (pending?.approvals) parts.push(`${pending.approvals} ${pending.approvals === 1 ? "permiso" : "permisos"}`);
  if (pending?.browserTakeovers) parts.push(`${pending.browserTakeovers} navegador`);
  return parts.length ? parts.join(", ") : "—";
}

/** Human table for `status`. Colors are used only when colors are enabled. */
export function formatStatusTable(snapshot, config, colors) {
  const rows = snapshot.agents.map((entry) => {
    const glyph = config.glyphs[entry.display] ?? "";
    const label = `${glyph} ${config.labels[entry.display] ?? entry.display}`.trim();
    return {
      name: entry.name,
      status: label,
      display: entry.display,
      detail: entry.detail,
      pending: pendingSummary(entry.pending),
      id: entry.id,
    };
  });
  const headers = { name: "AGENTE", status: "ESTADO", detail: "DETALLE", pending: "ESPERA", id: "ID" };
  const limits = { name: 28, status: 18, detail: 46, pending: 22 };
  const widths = {};
  for (const key of Object.keys(limits)) {
    const longest = Math.max(displayWidth(headers[key]), ...rows.map((row) => displayWidth(row[key])));
    widths[key] = Math.min(limits[key], Math.max(4, longest));
  }
  const paint = (text, color) => style(text, color, {});
  const lines = [];
  const headerLine = ["name", "status", "detail", "pending", "id"]
    .map((key, index) => (key === "id" ? headers[key] : padToWidth(headers[key], widths[key])))
    .join("  ");
  lines.push(paint(headerLine.replace(/\s+$/u, ""), colors.dim));
  for (const row of rows) {
    const cells = [
      padToWidth(row.name, widths.name),
      padToWidth(row.status, widths.status),
      padToWidth(row.detail, widths.detail),
      padToWidth(row.pending, widths.pending),
      row.id,
    ];
    const statusColor = colors[row.display] ?? "";
    const statusCell = style(cells[1], statusColor, { bold: true });
    lines.push(`${cells[0]}  ${statusCell}  ${cells[2]}  ${cells[3]}  ${cells[4]}`.replace(/\s+$/u, ""));
  }
  return lines.join("\n");
}

function printWarnings(warnings, stderr) {
  for (const warning of warnings) stderr.write(`Aviso de configuración: ${warning}\n`);
}

function helpText() {
  return `openbot-terminal ${VERSION} — cliente de terminal para OpenBot

Uso:
  openbot-terminal [opciones]                 Panel con agentes, chat y permisos
  openbot-terminal watch <agente> [opciones]  Un agente por panel (tmux, Herdr, Rex)
  openbot-terminal status [--agent <ref>] [--json]
  openbot-terminal osc [--agent <ref>] [--once] [opciones]
  openbot-terminal login <email>              Inicia sesión de cuenta (envía un código)
  openbot-terminal verify <código>            Confirma el código del correo
  openbot-terminal servers                    Lista los servidores remotos de la cuenta
  openbot-terminal config <path|init|show>
  openbot-terminal help | version

Opciones generales:
  -a, --agent <ref>         Agente por ID o nombre único (sin distinguir mayúsculas)
      --server <ref>        Servidor remoto por nombre o ID (usa la cuenta y Signal)
      --config <archivo>    Archivo de configuración (por defecto el del perfil)
      --automation-dir <d>  Carpeta con url y token (o OPENBOT_AUTOMATION_DIR)
      --layout <modo>       auto | dashboard | single
      --single, --dashboard Atajos de --layout
      --sidebar-width <n>   Ancho del panel de agentes (18-60)
      --theme <tema>        default | contrast | mono
      --no-color            Sin colores (también con NO_COLOR=1)
      --readonly            No envía mensajes ni responde preguntas o permisos
      --interval <ms>       Intervalo de actualización (250-60000)
      --no-osc              No emite OSC 7501
      --osc-app <nombre>    app= de OSC 7501 (por defecto openbot)
      --osc-title <texto>   title= de OSC 7501 (por defecto según el modo)
      --no-osc-agents       Solo el registro raíz (sin un registro por agente)
      --force-osc           Emite OSC aunque stdout no sea una terminal (pruebas)
      --json                Salida JSON para status
      --once                Una sola lectura para osc
      --force               Reemplaza un archivo existente en config init
  -h, --help                Muestra esta ayuda
  -v, --version             Muestra la versión

Teclas en la interfaz (se pueden cambiar en config.json › keys):
  Tab / Shift+Tab   Agente siguiente / anterior
  Ctrl+B            Mostrar u ocultar el panel de agentes
  PgUp / PgDn       Desplazar la conversación
  Ctrl+G            Ver preguntas pospuestas     Ctrl+A  Ver permisos pospuestos
  Enter             Enviar mensaje               Ctrl+J  Nueva línea en el mensaje
  ↑ / ↓             Historial del mensaje        Alt+↑ / Alt+↓  Desplazar de a una línea
  Ctrl+C / Ctrl+Q   Salir (envía state=clear)
  En pregunta: ↑↓ elegir, 1-9 responder, Espacio marcar (opción múltiple), Enter enviar, Esc posponer
  En permiso:  A aprobar, R rechazar, Esc posponer
`;
}

function configHelp() {
  return `Uso: openbot-terminal config <orden>

  path    Imprime la ruta del archivo de configuración
  init    Crea el archivo con los valores por defecto (--force para reemplazarlo)
  show    Imprime la configuración efectiva en JSON
`;
}

async function runStatus({ opts, positionals, api, config, colors, env, platform, stdout, stderr }) {
  if (positionals.length > 0) throw new UsageError("status no lleva argumentos posicionales; usá --agent <ref>.");
  const now = Date.now();
  const osc = { app: config.osc.app, title: config.osc.title };
  let filter = null;
  try {
    if (opts.agent) {
      const agents = await api.listAgents();
      filter = resolveAgent(agents, opts.agent).id;
      const snapshot = await collectSnapshotFor(api, { now, osc, filter, agents });
      return emitStatus(snapshot, { opts, config, colors, stdout, exitCode: null });
    }
    const snapshot = await collectSnapshot(api, { now, osc });
    return emitStatus(snapshot, { opts, config, colors, stdout, exitCode: null });
  } catch (error) {
    if (error instanceof UsageError) {
      if (opts.json) stdout.write(`${JSON.stringify({ ok: false, error: error.message, exitCode: 2 })}\n`);
      else stderr.write(`${error.message}\n`);
      return 2;
    }
    const message = error instanceof Error ? error.message : String(error);
    if (opts.json) stdout.write(`${JSON.stringify({ ok: false, error: message, exitCode: 5 })}\n`);
    else stderr.write(`${message}\n`);
    return 5;
  }
}

async function collectSnapshotFor(api, { now, osc, filter, agents }) {
  // Filter before pending requests: collectSnapshot lists agents itself, so use a small view.
  const subset = agents.filter((agent) => agent.id === filter);
  const view = {
    listAgents: async () => subset,
    getPending: (id) => api.getPending(id),
  };
  return collectSnapshot(view, { now, osc });
}

function emitStatus(snapshot, { opts, config, colors, stdout }) {
  const needsPerson = snapshot.counts["needs-person"] > 0;
  const exitCode = needsPerson ? 3 : 0;
  if (opts.json) {
    stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          checkedAt: new Date().toISOString(),
          counts: snapshot.counts,
          agents: snapshot.agents,
          oscRoot: snapshot.oscRoot,
        },
        null,
        2,
      )}\n`,
    );
    return exitCode;
  }
  if (snapshot.agents.length === 0) {
    stdout.write("No hay agentes con Local scripts activados.\n");
    return 0;
  }
  stdout.write(`${formatStatusTable(snapshot, config, colors)}\n`);
  return exitCode;
}

async function runConfig({ opts, positionals, env, platform, stdout, stderr }) {
  const action = positionals[0] ?? "path";
  if (positionals.length > 1) throw new UsageError("config acepta una sola orden: path, init o show.");
  const path = opts.config || env.OPENBOT_TERMINAL_CONFIG || defaultConfigPath(env, platform);
  if (action === "path") {
    stdout.write(`${path}\n`);
    return 0;
  }
  if (action === "init") {
    let created;
    try {
      created = writeExampleConfig(path, { force: Boolean(opts.force) });
    } catch (error) {
      stderr.write(`No se pudo escribir ${path}: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
    if (!created) {
      stderr.write(`Ya existe ${path}. Usá --force para reemplazarlo.\n`);
      return 1;
    }
    stdout.write(`Configuración creada en ${path}\n`);
    return 0;
  }
  if (action === "show") {
    try {
      const { config, path: loadedPath, exists, warnings } = buildConfig(opts, { env, platform });
      for (const warning of warnings) stderr.write(`Aviso de configuración: ${warning}\n`);
      stdout.write(`${JSON.stringify({ path: loadedPath, exists, config }, null, 2)}\n`);
      return 0;
    } catch (error) {
      stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      return 2;
    }
  }
  throw new UsageError(`Orden desconocida para config: ${action}.\n${configHelp()}`);
}

function makeReporter({ write, config, enabled }) {
  return new Osc7501Reporter({ write, enabled, app: config.osc.app });
}

async function ensureAgent(api, reference) {
  const agents = await api.listAgents();
  return { agents, agent: resolveAgent(agents, reference) };
}

async function runTuiCommand({ opts, positionals, api, config, colors, stdout, stderr, command }) {
  if (!stdout.isTTY) {
    throw new UsageError("La interfaz interactiva necesita una terminal (TTY). Para scripts usá `status`.");
  }
  let agentRef = opts.agent ?? null;
  if (command === "watch") {
    if (positionals.length > 1) throw new UsageError("watch acepta un solo agente: watch <agente>.");
    if (positionals.length === 1 && opts.agent) {
      throw new UsageError("Usá `watch <agente>` o `--agent <ref>`, no los dos.");
    }
    agentRef = positionals[0] ?? agentRef;
    if (!agentRef) throw new UsageError("watch necesita un agente: openbot-terminal watch <agente>.");
    if (config.layout !== "single") {
      // Watch is always one agent per pane; an explicit conflicting layout is a mistake.
      if (opts.layout && opts.layout !== "single") throw new UsageError("watch usa layout single.");
      config.layout = "single";
    }
  } else if (positionals.length > 0) {
    throw new UsageError(`Argumento inesperado: ${positionals[0]}.`);
  }

  let agents = null;
  if (agentRef) {
    try {
      const resolved = await ensureAgent(api, agentRef);
      agents = resolved.agents;
      agentRef = resolved.agent.id;
    } catch (error) {
      if (error instanceof UsageError) {
        stderr.write(`${error.message}\n`);
        return 2;
      }
      stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      return 5;
    }
  } else {
    try {
      agents = await api.listAgents();
    } catch (error) {
      stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      return 5;
    }
  }
  if (agents.length === 0 && command === "watch") {
    stderr.write("No hay agentes con Local scripts activados.\n");
    return 5;
  }
  printWarnings(config._warnings ?? [], stderr);

  const oscEnabled = Boolean(stdout.isTTY) && config.osc.enabled && !opts.noOsc;
  const reporter = makeReporter({ write: (frame) => stdout.write(frame), config, enabled: oscEnabled });
  const app = new TerminalApp({
    api,
    config,
    colors,
    reporter,
    agentRef,
    columns: stdout.columns || 100,
  });
  const code = await runTui(app, { input: process.stdin, output: stdout });
  return code;
}

async function runOscCommand({ opts, positionals, api, config, colors, stdout, stderr, command }) {
  if (positionals.length > 0) throw new UsageError("osc no lleva argumentos posicionales; usá --agent <ref>.");
  const enabled = config.osc.enabled && !opts.noOsc && (Boolean(stdout.isTTY) || opts.forceOsc);
  if (!enabled) {
    throw new UsageError(
      "OSC 7501 está desactivado (stdout no es una terminal, o lo apagó la configuración o --no-osc). Usá --force-osc solo para pruebas.",
    );
  }
  let agentRef = opts.agent ?? null;
  if (agentRef) {
    try {
      agentRef = (await ensureAgent(api, agentRef)).agent.id;
    } catch (error) {
      if (error instanceof UsageError) {
        stderr.write(`${error.message}\n`);
        return 2;
      }
      // OpenBot may start later: keep polling with the raw name or ID.
      if (opts.once) {
        stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        return 5;
      }
    }
    if (config.layout !== "single") config.layout = "single";
  }
  const reporter = makeReporter({ write: (frame) => stdout.write(frame), config, enabled: true });
  const app = new TerminalApp({
    api,
    config,
    colors,
    reporter,
    agentRef,
    intervalMs: config.intervalMs,
    keepAlive: !opts.once,
    columns: stdout.columns || 100,
  });
  if (opts.once) {
    await app.pollOnce();
    return app.connection.ok ? 0 : 5;
  }
  let stopped = false;
  let resolveStop;
  const waitStop = new Promise((resolve) => {
    resolveStop = resolve;
  });
  const requestStop = () => {
    if (stopped) return;
    stopped = true;
    try {
      app.stop();
    } catch {
      // Ignore.
    }
    resolveStop();
  };
  const onOutputError = () => requestStop();
  process.on("SIGINT", requestStop);
  process.on("SIGTERM", requestStop);
  process.on("SIGHUP", requestStop);
  stdout.on("error", onOutputError);
  void app.start();
  await waitStop;
  process.off("SIGINT", requestStop);
  process.off("SIGTERM", requestStop);
  process.off("SIGHUP", requestStop);
  stdout.off("error", onOutputError);
  if (app.connection && !app.connection.ok && stderr.isTTY) {
    // The poll loop already reports failures in the TUI; here keep stdout clean.
  }
  return 0;
}

/**
 * Run the CLI. Returns the exit code. Never calls process.exit itself.
 * @param {string[]} argv
 * @param {{ stdout, stderr, env, platform, fetchImpl, api, exit }} io
 */
export async function main(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const platform = io.platform ?? process.platform;
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  const { command, positionals, opts } = parsed;

  if (opts.version || command === "version") {
    stdout.write(`openbot-terminal ${VERSION}\n`);
    return 0;
  }
  if (command === "help" || opts.help) {
    if (command === "config" || (command === "help" && positionals[0] === "config")) stdout.write(configHelp());
    else stdout.write(helpText());
    return 0;
  }

  // Account commands never need a running OpenBot.
  if (command === "login" || command === "verify" || command === "servers") {
    const log = (line) => stdout.write(`${line}\n`);
    try {
      const options = { env, platform, fetchImpl: io.fetchImpl ?? globalThis.fetch };
      if (command === "login") await commandLogin(positionals, log, options);
      else if (command === "verify") await commandVerify(positionals, log, options);
      else await commandServers(positionals, log, options);
      return 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      stderr.write(`${message}\n`);
      return message.startsWith("Uso:") ? 2 : 1;
    }
  }

  // Config commands never need a running OpenBot.
  if (command === "config") {
    try {
      return await runConfig({ opts, positionals, env, platform, stdout, stderr });
    } catch (error) {
      if (error instanceof UsageError) {
        stderr.write(`${error.message}\n`);
        return 2;
      }
      throw error;
    }
  }

  let loaded;
  try {
    loaded = buildConfig(opts, { env, platform });
  } catch (error) {
    stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  const config = loaded.config;
  // Keep warnings with the config so each command prints them once.
  Object.defineProperty(config, "_warnings", { value: loaded.warnings, enumerable: false, configurable: true });
  const colors = resolveColors(config, env);
  let api;
  try {
    if (io.api) api = io.api;
    else if (opts.server !== undefined) {
      if (!String(opts.server).trim()) throw new UsageError("Falta el valor de --server.");
      api = await connectRemoteApi({
        serverRef: String(opts.server).trim(),
        env,
        platform,
        fetchImpl: io.fetchImpl ?? globalThis.fetch,
      });
    } else {
      api = makeApi(opts, env, platform, io.fetchImpl ?? globalThis.fetch);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      stderr.write(`${error.message}\n`);
      return 2;
    }
    stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 5;
  }

  const context = { opts, positionals, api, config, colors, env, platform, stdout, stderr, command };
  try {
    switch (command) {
      case "tui":
      case "watch": {
        const code = await runTuiCommand(context);
        io.exit?.(code);
        return code;
      }
      case "status":
        printWarnings(loaded.warnings, stderr);
        return await runStatus(context);
      case "osc":
        printWarnings(loaded.warnings, stderr);
        return await runOscCommand(context);
      default:
        throw new UsageError(`Comando desconocido: ${command}`);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      stderr.write(`${error.message}\n`);
      return 2;
    }
    stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    await api.close?.();
  }
}

export { helpText, normalizeTranscript };
