// Small message catalog. English is the default; Spanish is opt-in.
export const DEFAULT_LOCALE = "en";
export const SUPPORTED_LOCALES = Object.freeze(["en", "es"]);

const ALIASES = {
  en: "en",
  "en-us": "en",
  "en-gb": "en",
  "en-au": "en",
  es: "es",
  "es-ar": "es",
  "es-es": "es",
  "es-mx": "es",
};

export function normalizeLocale(value) {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase().replace(/_/gu, "-");
  if (ALIASES[key]) return ALIASES[key];
  return ALIASES[key.split("-")[0]] ?? null;
}

/** Pick the first supported locale from the candidates, or English. */
export function resolveLocale(...candidates) {
  for (const candidate of candidates) {
    const normalized = normalizeLocale(candidate);
    if (normalized) return normalized;
  }
  return DEFAULT_LOCALE;
}

export function localeFromEnv(env = process.env) {
  return resolveLocale(env?.OPENBOT_TUI_LANG, DEFAULT_LOCALE);
}

const EN = {
  "common.you": "You",
  "common.system": "System",
  "common.otherAgent": "Another agent",
  "common.agent": "Agent",
  "common.account": "account",
  "common.action": "action",
  "common.unknown": "unknown",

  "status.ready": "ready",
  "status.working": "working",
  "status.queued": "queued",
  "status.needsPerson": "waiting",
  "status.connected": "connected",
  "status.disconnected": "disconnected",
  "status.waitingForPerson": "Waiting for a person",
  "status.waitingNoDetail": "waiting for a person (no detail)",
  "status.permission": "Permission: {what}",
  "status.requiresOpenBot": "Needs OpenBot to answer",
  "status.question": "Question: {question}",
  "status.pendingQuestion": "Pending question",
  "status.requiresBrowser": "Needs browser action in OpenBot",
  "status.workingElapsed": "working {elapsed}",
  "status.workingShort": "working",
  "status.queuedCount": "queued ({count})",
  "status.queuedShort": "queued",
  "status.readyShort": "ready",
  "status.workingMsg": "Working{queued}",
  "status.queuedSuffix": " · {count} queued",
  "status.queuedMsgCount": "Queued ({count})",
  "status.queuedMsg": "Queued",
  "status.done": "Task finished",
  "status.idle": "Ready to work",
  "status.rootWorking": "{count} working",
  "status.rootDone": "{count} finished",
  "status.rootEmpty": "No agents with Local scripts enabled",
  "status.rootReady": "{count} agents ready",

  "api.notRunning":
    'OpenBot is not running, or no agent has "Local scripts" enabled (missing files in {directory}).',
  "api.timeout": "OpenBot did not respond in time ({method} {path}).",
  "api.unreachable": "OpenBot does not respond at {url}.",
  "api.httpError": "OpenBot responded HTTP {status} for {method} {path}.",
  "api.attachmentsUnsupported":
    "Attachments require remote mode (--server). The local automation server does not accept uploads.",
  "api.remoteAttachmentInvalid": "The remote server returned an invalid attachment.",

  "render.noAgent": "no agent",
  "render.noAgents": "no agents",
  "render.noConnection": "No connection: {error}",
  "render.historyUnsupported":
    "Your version of OpenBot does not expose this agent's history. Showing only this session.",
  "render.emptyAgent": "No messages with {name} yet. Type below and press Enter.",
  "render.emptyNoAgents": "No agent has Local scripts enabled.",
  "render.thinking": "Thinking",
  "render.thinkingLines": "{count} lines",
  "render.notSent": "not sent",
  "render.sending": "sending…",
  "render.typing": "typing…",
  "render.waitingDetail": "waiting · {count}",
  "render.waitingNote": "⧗ Waiting for another agent ({count}): {note}",
  "render.inputTitle": " Message to {name} ",
  "render.inputPlaceholder": "Type a message and press Enter…",
  "render.readonlyInput": "Read-only mode: messages are not sent.",
  "render.sendingBanner": "Sending…",
  "render.uploadingBanner": "Uploading attachment…",
  "render.attachmentLine": "⎙ {name} ({size})",
  "render.promptRule": "? Question from {name}{counter}",
  "render.promptPrivate":
    "This question is private or needs special permissions. Answer it from OpenBot; it cannot be answered from the terminal.",
  "render.escPostpone": "Esc to postpone",
  "render.promptOptionsHintMulti": "↑↓ move · Space toggle · Enter send · Esc postpone",
  "render.promptOptionsHintSingle": "↑↓ choose · 1-9 answer · Enter send · Esc postpone",
  "render.promptHintMulti": "Type one option per line · Enter answer · Esc postpone",
  "render.promptHintReady": "Enter answer · Esc postpone",
  "render.promptHintEmpty": "Type your answer · Esc postpone",
  "render.approvalRule": "▲ Permission required by {name} ",
  "render.kind": "Type",
  "render.command": "Command",
  "render.cwd": "Folder",
  "render.reason": "Reason",
  "render.writeIn": "Writes in",
  "render.permissions": "Permissions",
  "render.approvalActions": "[A] Approve   [R] Reject   [Esc] Postpone",
  "render.footerPostpone": "Esc postpone",
  "render.footerApproval": "A approve · R reject · Esc postpone",
  "render.footerReadonly": "Tab switch agent · Ctrl+B panel · Ctrl+C quit",
  "render.footerDashboard":
    "Tab agent · Ctrl+B panel · PgUp/PgDn scroll · Ctrl+G questions · Ctrl+A permissions · Ctrl+V screenshot · Ctrl+C quit",
  "render.footerSingleMany":
    "Tab switch agent ({count}) · PgUp/PgDn scroll · Ctrl+V screenshot · Ctrl+C quit",
  "render.footerSingle": "PgUp/PgDn scroll · Ctrl+V screenshot · Ctrl+C quit",
  "render.footerScroll": "scroll -{offset} · Alt+↓ back to bottom ",
  "render.footerApprovalsPending": "{count} pending permission(s) · Ctrl+A ",
  "render.footerPromptsPending": "{count} pending question(s) · Ctrl+G ",
  "render.footerPromptHidden": " ▲ {count} question(s) waiting · Ctrl+G to answer",
  "render.footerApprovalHidden": " ▲ {count} permission(s) waiting · Ctrl+A to review",
  "render.sidebarTitle": " Agents ({count})",
  "render.sidebarPosition": " {index}/{total} · Tab to switch",

  "app.readonlySend": "Read-only mode: messages cannot be sent.",
  "app.readonlyPrompt": "Read-only mode: questions cannot be answered.",
  "app.readonlyApproval": "Read-only mode: permissions cannot be answered.",
  "app.answerSent": "Answer sent.",
  "app.answerFailed": "Could not answer: {message}",
  "app.promptOnlyOpenBot": "This question can only be answered from OpenBot.",
  "app.chooseOption": "Choose at least one option with Space or a number.",
  "app.writeAnswer": "Type an answer before sending.",
  "app.writeOption": "Type at least one option.",
  "app.approvalAccepted": "Permission approved.",
  "app.approvalRejected": "Permission rejected.",
  "app.approvalFailed": "Could not answer the permission: {message}",
  "app.sendFailed": "Could not send: {message}",
  "app.noPrompts": "No pending questions.",
  "app.noApprovals": "No pending permissions.",
  "app.taskFailed": "The task for {name} failed: {reason}",
  "app.taskFailedReason.cancelled": "The task was cancelled",
  "app.taskFailedReason.interrupted": "The task was interrupted",
  "app.taskFailedReason.failed": "The task failed",
  "app.doneDefault": "Task finished",
  "app.systemTaskError": "The task for {name} ended with an error: {reason}",
  "app.clipboardAdded": "Screenshot attached: {name} ({size})",
  "app.clipboardNoImage": "No image in the clipboard.",
  "app.clipboardUnavailable": "Could not read the clipboard: {message}",
  "app.clipboardUnsupported": "Clipboard images are not supported on this system.",
  "app.clipboardTooLarge": "The image is too large ({size}). Maximum {max}.",
  "app.attachmentLimit": "You can attach up to {count} images.",
  "app.uploadFailed": "Could not upload the image: {message}",
  "app.attachmentRemoved": "Attachment removed: {name}",

  "config.warningObject": "{prefix} must be an object; using default values.",
  "config.warningUnknown": "Unknown option: {option}.",
  "config.warningType": "{option} has an invalid type; using {fallback}.",
  "config.warningColorsType": "colors must be an object; using the theme colors.",
  "config.warningColorValue": "colors.{role} must be text; ignored.",
  "config.warningLayout": 'layout must be "auto", "dashboard" or "single"; using "auto".',
  "config.warningTheme": 'Unknown theme "{theme}"; using "default".',
  "config.warningOscApp": 'osc.app is invalid; using "openbot".',
  "config.warningLanguage": 'Unknown language "{language}"; using "en".',
  "config.notFound": "Configuration file does not exist: {path}",
  "config.readFailed": "Could not read configuration {path}: {message}",

  "cli.missingValue": "Missing value for {option}.",
  "cli.unknownOption": "Unknown option: {option}",
  "cli.numberInteger": "{name} must be an integer.",
  "cli.numberRange": "{name} must be between {min} and {max}.",
  "cli.layoutConflict": "Use --single or --dashboard, not both.",
  "cli.layoutBoth": "Use --layout or --single/--dashboard, not both.",
  "cli.layoutInvalid": '--layout must be "auto", "dashboard" or "single".',
  "cli.themeUnknown": 'Unknown theme "{theme}". Themes: {themes}.',
  "cli.oscAppInvalid": "--osc-app must have 1 to 32 characters: letters, numbers, _, ., + or -.",
  "cli.languageInvalid": '--lang must be "en" or "es".',
  "cli.agentAmbiguous": '{count} agents are named "{name}". Use the ID.',
  "cli.agentNotFound": 'No agent with Local scripts enabled is named "{name}".{available}',
  "cli.availableAgents": " Available: {names}.",
  "cli.pendingPrompts": "{count} {count, plural}",
  "cli.promptSingular": "question",
  "cli.promptPlural": "questions",
  "cli.approvalSingular": "permission",
  "cli.approvalPlural": "permissions",
  "cli.browser": "browser",
  "cli.headerName": "AGENT",
  "cli.headerStatus": "STATUS",
  "cli.headerDetail": "DETAIL",
  "cli.headerPending": "WAITING",
  "cli.headerId": "ID",
  "cli.configWarningPrefix": "Configuration warning: {warning}",
  "cli.statusNoPositionals": "status takes no positional arguments; use --agent <ref>.",
  "cli.noAgents": "No agents have Local scripts enabled.",
  "cli.configOneAction": "config accepts one action: path, init or show.",
  "cli.configWriteFailed": "Could not write {path}: {message}",
  "cli.configExists": "{path} already exists. Use --force to replace it.",
  "cli.configCreated": "Configuration created at {path}",
  "cli.configUnknownAction": "Unknown config action: {action}.\n{help}",
  "cli.tuiNeedsTty": "The interactive interface needs a terminal (TTY). For scripts, use `status`.",
  "cli.watchOneAgent": "watch accepts one agent: watch <agent>.",
  "cli.watchOrAgent": "Use `watch <agent>` or `--agent <ref>`, not both.",
  "cli.watchNeedsAgent": "watch needs an agent: openbot-terminal watch <agent>.",
  "cli.watchSingleLayout": "watch uses the single layout.",
  "cli.unexpectedArgument": "Unexpected argument: {argument}.",
  "cli.oscNoPositionals": "osc takes no positional arguments; use --agent <ref>.",
  "cli.oscDisabled":
    "OSC 7501 is disabled (stdout is not a terminal, or it was turned off by the configuration or --no-osc). Use --force-osc only for tests.",
  "cli.serverMissing": "Missing value for --server.",
  "cli.unknownCommand": "Unknown command: {command}.",
  "cli.configPath": "Use: openbot-terminal config <action>",
  "cli.help": `openbot-terminal {version} — terminal client for OpenBot

Usage:
  openbot-terminal [options]                 Panel with agents, chat and permissions
  openbot-terminal watch <agent> [options]   One agent per pane (tmux, Herdr, Rex)
  openbot-terminal status [--agent <ref>] [--json]
  openbot-terminal osc [--agent <ref>] [--once] [options]
  openbot-terminal login <email>             Start account sign-in (sends a code)
  openbot-terminal verify <code>             Confirm the email code
  openbot-terminal servers                   List the account's remote servers
  openbot-terminal config <path|init|show>
  openbot-terminal help | version

General options:
  -a, --agent <ref>         Agent by ID or unique name (case-insensitive)
      --server <ref>        Remote server by name or ID (uses the account and Signal)
      --config <file>       Configuration file (defaults to the profile one)
      --automation-dir <d>  Folder with url and token (or OPENBOT_AUTOMATION_DIR)
      --layout <mode>       auto | dashboard | single
      --single, --dashboard Shortcuts for --layout
      --sidebar-width <n>   Agent panel width (18-60)
      --theme <theme>       default | contrast | mono
      --lang <code>         Interface language: en | es (default: en)
      --no-color            No colors (also with NO_COLOR=1)
      --readonly            Do not send messages or answer questions or permissions
      --interval <ms>       Refresh interval (250-60000)
      --no-osc              Do not emit OSC 7501
      --osc-app <name>      app= for OSC 7501 (default openbot)
      --osc-title <text>    title= for OSC 7501 (default depends on mode)
      --no-osc-agents       Only the root record (no per-agent record)
      --force-osc           Emit OSC even when stdout is not a terminal (tests)
      --json                JSON output for status
      --once                Single read for osc
      --force               Replace an existing file in config init
  -h, --help                Show this help
  -v, --version             Show the version

Keys in the interface (editable in config.json › keys):
  Tab / Shift+Tab   Next / previous agent
  Ctrl+B            Show or hide the agent panel
  PgUp / PgDn       Scroll the conversation
  Ctrl+G            Show postponed questions  Ctrl+A  Show postponed permissions
  Ctrl+V            Paste a screenshot from the clipboard
  Enter             Send message                Ctrl+J  New line in the message
  ↑ / ↓             Message history             Alt+↑ / Alt+↓  Scroll one line
  Ctrl+C / Ctrl+Q   Quit (sends state=clear)
  In a question: ↑↓ choose, 1-9 answer, Space toggle (multi-select), Enter send, Esc postpone
  In a permission: A approve, R reject, Esc postpone
`,
  "cli.configHelp": `Usage: openbot-terminal config <action>

  path    Print the configuration file path
  init    Create the file with default values (--force to replace it)
  show    Print the effective configuration as JSON
`,

  "account.notSignedIn": "No account session. Run: openbot-terminal login <email> and then verify <code>.",
  "account.invalidChallenge": "The account service returned an invalid challenge.",
  "account.loginUsage": "Usage: login <email>",
  "account.codeSent": "Code sent to {email}. It expires at {expires}.",
  "account.devCode": "Development code: {code}",
  "account.nextStep": "Then run: openbot-terminal verify <code>",
  "account.verifyUsage": "Usage: verify <code>",
  "account.noPendingCode": "There is no pending code. Run openbot-terminal login <email>.",
  "account.codeExpired": "The code expired. Run openbot-terminal login <email> again.",
  "account.noSession": "The account service did not return a session.",
  "account.signedIn": "Signed in as {label}.",
  "account.hostAmbiguous": '"{name}" matches several servers: {names}',
  "account.hostNotFound": 'Server "{name}" was not found.',
  "account.hostNeedsKey": "The account has no remote servers with a public key.",
  "account.multipleHosts": "The account has {count} servers. Choose one with --server <name|id>.",
  "account.noServers": "The account has no remote servers.",
  "account.hosted": "hosted",
  "account.own": "own",
  "account.hasKey": "has public key",
  "account.noKey": "no public key",
  "account.invalidJson": "File {file} does not contain valid JSON.",
  "account.unreachable": "Could not connect to {url} ({detail}).",
  "account.invalidIdentity": "The remote identity in {file} is invalid.",
  "account.identityNoKey": "The remote identity in {file} has no private key.",

  "transport.requestTimeout": "Request timed out: {method} {path}",
  "transport.notAuthenticated": "The team session is not authenticated.",
  "transport.closed": "The team session is closed.",
  "transport.relayClosed": "Relay closed.",
  "signal.timeout": "Signal did not respond in time.",
  "signal.connectFailed": "Could not connect to Signal.",
  "signal.closed": "Signal closed the connection ({code}).",
  "signal.rejected": "Signal rejected the connection: {code}{detail}",
  "signal.noRelay": "The server does not offer the team-relay-v1 relay (older version or private network mode).",
  "remote.deliveryUnsupported": "Delivery tracking is not available in remote mode.",
  "remote.connectionLost": "Connection lost; reconnecting…",
  "remote.invalidResponse": "The remote server returned an invalid response for {method} {path}.",
  "remote.invalidSession": "The directory did not return a remote session.",
  "remote.invalidTicket": "The directory did not return a Signal ticket.",
  "remote.sessionTakenOver": "Another session took over this server connection; reconnecting…",
  "signal.noCode": "no code",
  "tui.needsTty": "The interactive interface needs a terminal (TTY). For scripts, use `status` or `osc`.",
  "tui.drawError": "Error while drawing: {message}",
  "tui.error": "Error: {message}",
};

const ES = {
  "common.you": "Tú",
  "common.system": "Sistema",
  "common.otherAgent": "Otro agente",
  "common.agent": "Agente",
  "common.account": "cuenta",
  "common.action": "acción",
  "common.unknown": "desconocido",

  "status.ready": "listo",
  "status.working": "trabajando",
  "status.queued": "en cola",
  "status.needsPerson": "espera",
  "status.connected": "conectado",
  "status.disconnected": "sin conexión",
  "status.waitingForPerson": "Espera a una persona",
  "status.waitingNoDetail": "esperando a una persona (sin detalle)",
  "status.permission": "Permiso: {what}",
  "status.requiresOpenBot": "Requiere abrir OpenBot para responder",
  "status.question": "Pregunta: {question}",
  "status.pendingQuestion": "Pregunta pendiente",
  "status.requiresBrowser": "Requiere acción en OpenBot (navegador)",
  "status.workingElapsed": "trabajando {elapsed}",
  "status.workingShort": "trabajando",
  "status.queuedCount": "en cola ({count})",
  "status.queuedShort": "en cola",
  "status.readyShort": "listo",
  "status.workingMsg": "Trabajando{queued}",
  "status.queuedSuffix": " · {count} en cola",
  "status.queuedMsgCount": "En cola ({count})",
  "status.queuedMsg": "En cola",
  "status.done": "Tarea terminada",
  "status.idle": "Listo para trabajar",
  "status.rootWorking": "{count} trabajando",
  "status.rootDone": "{count} terminaron",
  "status.rootEmpty": "Sin agentes con Local scripts activados",
  "status.rootReady": "{count} agentes listos",

  "api.notRunning":
    'OpenBot no está corriendo, o ningún agente tiene "Local scripts" activado (faltan archivos en {directory}).',
  "api.timeout": "OpenBot no respondió a tiempo ({method} {path}).",
  "api.unreachable": "OpenBot no responde en {url}.",
  "api.httpError": "OpenBot respondió HTTP {status} para {method} {path}.",
  "api.attachmentsUnsupported":
    "Los adjuntos solo están disponibles en modo remoto (--server). El servidor local de automatización no acepta subidas.",
  "api.remoteAttachmentInvalid": "El servidor remoto devolvió un adjunto inválido.",

  "render.noAgent": "sin agente",
  "render.noAgents": "sin agentes",
  "render.noConnection": "Sin conexión: {error}",
  "render.historyUnsupported":
    "Tu versión de OpenBot no expone el historial de este agente. Se muestra solo lo de esta sesión.",
  "render.emptyAgent": "No hay mensajes con {name} todavía. Escribí abajo y presioná Enter.",
  "render.emptyNoAgents": "No hay ningún agente con Local scripts activado.",
  "render.thinking": "Pensando",
  "render.thinkingLines": "{count} líneas",
  "render.notSent": "no enviado",
  "render.sending": "enviando…",
  "render.typing": "escribiendo…",
  "render.waitingDetail": "esperando · {count}",
  "render.waitingNote": "⧗ Esperando a otro agente ({count}): {note}",
  "render.inputTitle": " Mensaje para {name} ",
  "render.inputPlaceholder": "Escribí un mensaje y presioná Enter…",
  "render.readonlyInput": "Modo solo lectura: no se envían mensajes.",
  "render.sendingBanner": "Enviando…",
  "render.uploadingBanner": "Subiendo adjunto…",
  "render.attachmentLine": "⎙ {name} ({size})",
  "render.promptRule": "? Pregunta de {name}{counter}",
  "render.promptPrivate":
    "Esta pregunta es privada o necesita permisos especiales. Respondela desde OpenBot; desde la terminal no se puede.",
  "render.escPostpone": "Esc para posponer",
  "render.promptOptionsHintMulti": "↑↓ mover · Espacio marcar · Enter enviar · Esc posponer",
  "render.promptOptionsHintSingle": "↑↓ elegir · 1-9 responder · Enter enviar · Esc posponer",
  "render.promptHintMulti": "Escribí una opción por línea · Enter responder · Esc posponer",
  "render.promptHintReady": "Enter responder · Esc posponer",
  "render.promptHintEmpty": "Escribí tu respuesta · Esc posponer",
  "render.approvalRule": "▲ Permiso requerido por {name} ",
  "render.kind": "Tipo",
  "render.command": "Comando",
  "render.cwd": "Carpeta",
  "render.reason": "Motivo",
  "render.writeIn": "Escribe en",
  "render.permissions": "Permisos",
  "render.approvalActions": "[A] Aprobar   [R] Rechazar   [Esc] Posponer",
  "render.footerPostpone": "Esc posponer",
  "render.footerApproval": "A aprobar · R rechazar · Esc posponer",
  "render.footerReadonly": "Tab cambiar agente · Ctrl+B panel · Ctrl+C salir",
  "render.footerDashboard":
    "Tab agente · Ctrl+B panel · PgUp/PgDn scroll · Ctrl+G preguntas · Ctrl+A permisos · Ctrl+V captura · Ctrl+C salir",
  "render.footerSingleMany":
    "Tab cambiar agente ({count}) · PgUp/PgDn scroll · Ctrl+V captura · Ctrl+C salir",
  "render.footerSingle": "PgUp/PgDn scroll · Ctrl+V captura · Ctrl+C salir",
  "render.footerScroll": "scroll -{offset} · Alt+↓ para volver ",
  "render.footerApprovalsPending": "{count} permiso(s) pendiente(s) · Ctrl+A ",
  "render.footerPromptsPending": "{count} pregunta(s) pendiente(s) · Ctrl+G ",
  "render.footerPromptHidden": " ▲ Hay {count} pregunta(s) esperando · Ctrl+G para responder",
  "render.footerApprovalHidden": " ▲ Hay {count} permiso(s) esperando · Ctrl+A para revisar",
  "render.sidebarTitle": " Agentes ({count})",
  "render.sidebarPosition": " {index}/{total} · Tab para cambiar",

  "app.readonlySend": "Modo solo lectura: no se pueden enviar mensajes.",
  "app.readonlyPrompt": "Modo solo lectura: no se pueden responder preguntas.",
  "app.readonlyApproval": "Modo solo lectura: no se pueden responder permisos.",
  "app.answerSent": "Respuesta enviada.",
  "app.answerFailed": "No se pudo responder: {message}",
  "app.promptOnlyOpenBot": "Esta pregunta solo se puede responder desde OpenBot.",
  "app.chooseOption": "Elegí al menos una opción con Espacio o un número.",
  "app.writeAnswer": "Escribí una respuesta antes de enviar.",
  "app.writeOption": "Escribí al menos una opción.",
  "app.approvalAccepted": "Permiso aprobado.",
  "app.approvalRejected": "Permiso rechazado.",
  "app.approvalFailed": "No se pudo responder el permiso: {message}",
  "app.sendFailed": "No se pudo enviar: {message}",
  "app.noPrompts": "No hay preguntas pendientes.",
  "app.noApprovals": "No hay permisos pendientes.",
  "app.taskFailed": "La tarea de {name} falló: {reason}",
  "app.taskFailedReason.cancelled": "La tarea fue cancelada",
  "app.taskFailedReason.interrupted": "La tarea fue interrumpida",
  "app.taskFailedReason.failed": "La tarea falló",
  "app.doneDefault": "Tarea terminada",
  "app.systemTaskError": "La tarea de {name} terminó con error: {reason}",
  "app.clipboardAdded": "Captura adjuntada: {name} ({size})",
  "app.clipboardNoImage": "No hay ninguna imagen en el portapapeles.",
  "app.clipboardUnavailable": "No se pudo leer el portapapeles: {message}",
  "app.clipboardUnsupported": "Las imágenes del portapapeles no están soportadas en este sistema.",
  "app.clipboardTooLarge": "La imagen es demasiado grande ({size}). Máximo {max}.",
  "app.attachmentLimit": "Podés adjuntar hasta {count} imágenes.",
  "app.uploadFailed": "No se pudo subir la imagen: {message}",
  "app.attachmentRemoved": "Adjunto quitado: {name}",

  "config.warningObject": "{prefix} debe ser un objeto; se usan los valores por defecto.",
  "config.warningUnknown": "Opción desconocida: {option}.",
  "config.warningType": "{option} tiene un tipo inválido; se usa {fallback}.",
  "config.warningColorsType": "colors debe ser un objeto; se usan los colores del tema.",
  "config.warningColorValue": "colors.{role} debe ser un texto; se ignora.",
  "config.warningLayout": 'layout debe ser "auto", "dashboard" o "single"; se usa "auto".',
  "config.warningTheme": 'Tema desconocido "{theme}"; se usa "default".',
  "config.warningOscApp": 'osc.app no es válido; se usa "openbot".',
  "config.warningLanguage": 'Idioma desconocido "{language}"; se usa "en".',
  "config.notFound": "No existe el archivo de configuración: {path}",
  "config.readFailed": "No se pudo leer la configuración {path}: {message}",

  "cli.missingValue": "Falta el valor de {option}.",
  "cli.unknownOption": "Opción desconocida: {option}",
  "cli.numberInteger": "{name} debe ser un número entero.",
  "cli.numberRange": "{name} debe estar entre {min} y {max}.",
  "cli.layoutConflict": "Usá --single o --dashboard, no los dos.",
  "cli.layoutBoth": "Usá --layout o --single/--dashboard, no ambos.",
  "cli.layoutInvalid": '--layout debe ser "auto", "dashboard" o "single".',
  "cli.themeUnknown": 'Tema desconocido "{theme}". Temas: {themes}.',
  "cli.oscAppInvalid": "--osc-app debe tener 1 a 32 caracteres: letras, números, _, ., + o -.",
  "cli.languageInvalid": '--lang debe ser "en" o "es".',
  "cli.agentAmbiguous": 'Hay {count} agentes que se llaman "{name}". Usá el ID.',
  "cli.agentNotFound": 'No hay ningún agente con Local scripts activado que se llame "{name}".{available}',
  "cli.availableAgents": " Disponibles: {names}.",
  "cli.promptSingular": "pregunta",
  "cli.promptPlural": "preguntas",
  "cli.approvalSingular": "permiso",
  "cli.approvalPlural": "permisos",
  "cli.browser": "navegador",
  "cli.headerName": "AGENTE",
  "cli.headerStatus": "ESTADO",
  "cli.headerDetail": "DETALLE",
  "cli.headerPending": "ESPERA",
  "cli.headerId": "ID",
  "cli.configWarningPrefix": "Aviso de configuración: {warning}",
  "cli.statusNoPositionals": "status no lleva argumentos posicionales; usá --agent <ref>.",
  "cli.noAgents": "No hay agentes con Local scripts activados.",
  "cli.configOneAction": "config acepta una sola orden: path, init o show.",
  "cli.configWriteFailed": "No se pudo escribir {path}: {message}",
  "cli.configExists": "Ya existe {path}. Usá --force para reemplazarlo.",
  "cli.configCreated": "Configuración creada en {path}",
  "cli.configUnknownAction": "Orden desconocida para config: {action}.\n{help}",
  "cli.tuiNeedsTty": "La interfaz interactiva necesita una terminal (TTY). Para scripts usá `status`.",
  "cli.watchOneAgent": "watch acepta un solo agente: watch <agente>.",
  "cli.watchOrAgent": "Usá `watch <agente>` o `--agent <ref>`, no los dos.",
  "cli.watchNeedsAgent": "watch necesita un agente: openbot-terminal watch <agente>.",
  "cli.watchSingleLayout": "watch usa layout single.",
  "cli.unexpectedArgument": "Argumento inesperado: {argument}.",
  "cli.oscNoPositionals": "osc no lleva argumentos posicionales; usá --agent <ref>.",
  "cli.oscDisabled":
    "OSC 7501 está desactivado (stdout no es una terminal, o lo apagó la configuración o --no-osc). Usá --force-osc solo para pruebas.",
  "cli.serverMissing": "Falta el valor de --server.",
  "cli.unknownCommand": "Comando desconocido: {command}.",
  "cli.configPath": "Uso: openbot-terminal config <orden>",
  "cli.help": `openbot-terminal {version} — cliente de terminal para OpenBot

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
      --lang <código>       Idioma de la interfaz: en | es (por defecto: en)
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
  Ctrl+V            Pegar una captura del portapapeles
  Enter             Enviar mensaje               Ctrl+J  Nueva línea en el mensaje
  ↑ / ↓             Historial del mensaje        Alt+↑ / Alt+↓  Desplazar de a una línea
  Ctrl+C / Ctrl+Q   Salir (envía state=clear)
  En pregunta: ↑↓ elegir, 1-9 responder, Espacio marcar (opción múltiple), Enter enviar, Esc posponer
  En permiso:  A aprobar, R rechazar, Esc posponer
`,
  "cli.configHelp": `Uso: openbot-terminal config <orden>

  path    Imprime la ruta del archivo de configuración
  init    Crea el archivo con los valores por defecto (--force para reemplazarlo)
  show    Imprime la configuración efectiva en JSON
`,

  "account.notSignedIn": "No hay sesión de cuenta. Ejecutá: openbot-terminal login <email> y luego verify <código>.",
  "account.invalidChallenge": "El servicio de cuentas devolvió un desafío inválido.",
  "account.loginUsage": "Uso: login <email>",
  "account.codeSent": "Código enviado a {email}. Vence a las {expires}.",
  "account.devCode": "Código de desarrollo: {code}",
  "account.nextStep": "Luego ejecutá: openbot-terminal verify <código>",
  "account.verifyUsage": "Uso: verify <código>",
  "account.noPendingCode": "No hay un código pendiente. Ejecutá openbot-terminal login <email>.",
  "account.codeExpired": "El código venció. Ejecutá openbot-terminal login <email> de nuevo.",
  "account.noSession": "El servicio de cuentas no devolvió una sesión.",
  "account.signedIn": "Sesión iniciada como {label}.",
  "account.hostAmbiguous": 'El nombre "{name}" coincide con varios servidores: {names}',
  "account.hostNotFound": 'No se encontró el servidor "{name}".',
  "account.hostNeedsKey": "La cuenta no tiene servidores remotos con clave pública.",
  "account.multipleHosts": "La cuenta tiene {count} servidores. Elegí uno con --server <nombre|id>.",
  "account.noServers": "La cuenta no tiene servidores remotos.",
  "account.hosted": "alojado",
  "account.own": "propio",
  "account.hasKey": "clave pública sí",
  "account.noKey": "sin clave pública",
  "account.invalidJson": "El archivo {file} no tiene JSON válido.",
  "account.unreachable": "No se pudo conectar con {url} ({detail}).",
  "account.invalidIdentity": "La identidad remota en {file} no es válida.",
  "account.identityNoKey": "La identidad remota en {file} no tiene una clave privada.",

  "transport.requestTimeout": "Se agotó el tiempo de espera: {method} {path}",
  "transport.notAuthenticated": "La sesión del equipo no está autenticada.",
  "transport.closed": "La sesión del equipo está cerrada.",
  "transport.relayClosed": "El relay se cerró.",
  "signal.timeout": "Signal no respondió a tiempo.",
  "signal.connectFailed": "No se pudo conectar con Signal.",
  "signal.closed": "Signal cerró la conexión ({code}).",
  "signal.rejected": "Signal rechazó la conexión: {code}{detail}",
  "signal.noRelay": "El servidor no ofrece el relay team-relay-v1 (versión anterior o modo de red privada).",
  "remote.deliveryUnsupported": "El seguimiento de entregas no está disponible en remoto.",
  "remote.connectionLost": "Conexión perdida; reconectando…",
  "remote.invalidResponse": "El servidor remoto devolvió una respuesta inválida para {method} {path}.",
  "remote.invalidSession": "El directorio no devolvió una sesión remota.",
  "remote.invalidTicket": "El directorio no devolvió un ticket de Signal.",
  "remote.sessionTakenOver": "Otra sesión tomó la conexión con este server; reconectando…",
  "signal.noCode": "sin código",
  "tui.needsTty": "La interfaz interactiva necesita una terminal (TTY). Para scripts usá `status` u `osc`.",
  "tui.drawError": "Error al dibujar: {message}",
  "tui.error": "Error: {message}",
};

// Keys that only exist in a locale-invariant form.
const EN_ONLY = {
  "cli.pendingPrompts": "{count} {label}",
};

const CATALOG = { en: { ...EN, ...EN_ONLY }, es: { ...ES, ...EN_ONLY } };

function format(template, vars) {
  if (!vars) return template;
  return String(template).replace(/\{(\w+)\}/gu, (match, key) =>
    Object.hasOwn(vars, key) ? String(vars[key]) : match,
  );
}

export function createTranslator(locale = DEFAULT_LOCALE) {
  const active = normalizeLocale(locale) ?? DEFAULT_LOCALE;
  const table = CATALOG[active] ?? CATALOG.en;
  return function t(key, vars) {
    const template = table[key] ?? CATALOG.en[key] ?? key;
    return format(template, vars);
  };
}

/** Translator for code paths that do not receive an explicit locale. */
export function defaultTranslator(env = process.env) {
  return createTranslator(localeFromEnv(env));
}

export function localeLabels(locale) {
  const t = createTranslator(locale);
  return {
    title: "OpenBot Terminal",
    ready: t("status.ready"),
    working: t("status.working"),
    queued: t("status.queued"),
    "needs-person": t("status.needsPerson"),
    connected: t("status.connected"),
    disconnected: t("status.disconnected"),
  };
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return "?";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export const CATALOG_KEYS = Object.freeze({ en: CATALOG.en, es: CATALOG.es });
