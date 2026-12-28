// Configuration, themes and platform paths for openbot-terminal.
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createTranslator, localeFromEnv, localeLabels, normalizeLocale, resolveLocale } from "./i18n.mjs";

export const DISPLAY_STATUS_KEYS = ["ready", "working", "queued", "needs-person"];

export const THEMES = {
  default: {
    accent: "cyan",
    user: "bright-cyan",
    assistant: "bright-white",
    assistantName: "magenta",
    system: "gray",
    ready: "green",
    working: "yellow",
    queued: "blue",
    "needs-person": "bright-red",
    error: "bright-red",
    success: "green",
    border: "gray",
    dim: "gray",
    header: "bright-white",
    prompt: "bright-yellow",
    approval: "bright-yellow",
    toast: "bright-cyan",
  },
  contrast: {
    accent: "bright-cyan",
    user: "bright-cyan",
    assistant: "white",
    assistantName: "bright-magenta",
    system: "bright-white",
    ready: "bright-green",
    working: "bright-yellow",
    queued: "bright-blue",
    "needs-person": "bright-red",
    error: "bright-red",
    success: "bright-green",
    border: "bright-white",
    dim: "white",
    header: "black",
    prompt: "bright-yellow",
    approval: "bright-yellow",
    toast: "bright-cyan",
  },
  mono: {
    accent: "",
    user: "",
    assistant: "",
    assistantName: "",
    system: "",
    ready: "",
    working: "",
    queued: "",
    "needs-person": "",
    error: "",
    success: "",
    border: "",
    dim: "",
    header: "",
    prompt: "",
    approval: "",
    toast: "",
  },
};

export const DEFAULT_CONFIG = Object.freeze({
  intervalMs: 1000,
  layout: "auto",
  sidebarWidth: 30,
  theme: "default",
  colors: {},
  color: true,
  language: "en",
  glyphs: { ready: "✓", working: "◐", queued: "…", "needs-person": "▲" },
  labels: localeLabels("en"),
  osc: { enabled: true, app: "openbot", title: "", agents: true },
  keys: {
    nextAgent: "tab",
    prevAgent: "shift+tab",
    toggleSidebar: "ctrl+b",
    quit: "ctrl+c",
    quitAlt: "ctrl+q",
    scrollUp: "alt+up",
    scrollDown: "alt+down",
    pageUp: "pageup",
    pageDown: "pagedown",
    prompts: "ctrl+g",
    approvals: "ctrl+a",
  },
  transcriptLimit: 200,
  readonly: false,
});

export function configDirectory(env = process.env, platform = process.platform) {
  if (platform === "win32") {
    const base = env.APPDATA ?? `${env.USERPROFILE ?? homedir()}\\AppData\\Roaming`;
    return `${base.replace(/[\\/]+$/u, "")}\\OpenBot`;
  }
  if (platform === "darwin") return join(env.HOME ?? homedir(), "Library", "Application Support", "OpenBot");
  return join(env.XDG_CONFIG_HOME ?? join(env.HOME ?? homedir(), ".config"), "OpenBot");
}

export function defaultConfigPath(env = process.env, platform = process.platform) {
  return join(configDirectory(env, platform), "terminal", "config.json");
}

export function automationDirectory(env = process.env, platform = process.platform) {
  return env.OPENBOT_AUTOMATION_DIR || join(configDirectory(env, platform), "automation");
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function mergeKnown(defaults, input, prefix, warnings, t) {
  if (input === undefined) return structuredClone(defaults);
  if (!isRecord(input)) {
    warnings.push(t("config.warningObject", { prefix: prefix || "config" }));
    return structuredClone(defaults);
  }
  const result = structuredClone(defaults);
  for (const [key, value] of Object.entries(input)) {
    if (!(key in defaults)) {
      warnings.push(t("config.warningUnknown", { option: `${prefix ? `${prefix}.` : ""}${key}` }));
      continue;
    }
    const fallback = defaults[key];
    if (isRecord(fallback)) {
      result[key] = mergeKnown(fallback, value, prefix ? `${prefix}.${key}` : key, warnings, t);
    } else if (typeof fallback === typeof value) {
      result[key] = value;
    } else {
      warnings.push(
        t("config.warningType", {
          option: `${prefix ? `${prefix}.` : ""}${key}`,
          fallback: JSON.stringify(fallback),
        }),
      );
    }
  }
  return result;
}

/** Merge user settings over defaults. Never throws on bad values; reports warnings instead. */
export function normalizeConfig(input, base = DEFAULT_CONFIG, env = process.env) {
  const inputRecord = isRecord(input) ? input : {};
  const rawLanguage = "language" in inputRecord ? inputRecord.language : undefined;
  let language;
  if (rawLanguage !== undefined && normalizeLocale(rawLanguage) === null) {
    language = "en";
  } else {
    language = resolveLocale(rawLanguage, env?.OPENBOT_TUI_LANG, base.language, "en");
  }
  const t = createTranslator(language);
  const warnings = [];
  if (rawLanguage !== undefined && normalizeLocale(rawLanguage) === null) {
    warnings.push(t("config.warningLanguage", { language: String(rawLanguage) }));
  }
  let raw = input;
  let colorsInput;
  let hasColors = false;
  let labelsInput;
  let hasLabels = false;
  if (isRecord(input)) {
    // Color roles are free-form keys, so they bypass the fixed key merge.
    const { colors, labels, language: _language, ...rest } = input;
    raw = rest;
    if ("colors" in input) {
      hasColors = true;
      colorsInput = colors;
    }
    if ("labels" in input) {
      hasLabels = true;
      labelsInput = labels;
    }
  }
  const baseWithLanguage = { ...base, language, labels: localeLabels(language) };
  const config = mergeKnown(baseWithLanguage, raw ?? {}, "", warnings, t);
  config.labels = localeLabels(language);
  if (hasLabels && isRecord(labelsInput)) {
    for (const [role, value] of Object.entries(labelsInput)) {
      if (typeof value === "string") config.labels[role] = value;
    }
  }
  if (hasColors) {
    if (isRecord(colorsInput)) {
      const valid = {};
      for (const [role, value] of Object.entries(colorsInput)) {
        if (typeof value === "string") valid[role] = value;
        else warnings.push(t("config.warningColorValue", { role }));
      }
      config.colors = valid;
    } else {
      warnings.push(t("config.warningColorsType"));
      config.colors = { ...(base.colors ?? {}) };
    }
  }
  if (!Number.isFinite(config.intervalMs)) config.intervalMs = DEFAULT_CONFIG.intervalMs;
  config.intervalMs = Math.min(60000, Math.max(250, Math.round(config.intervalMs)));
  if (!["auto", "dashboard", "single"].includes(config.layout)) {
    warnings.push(t("config.warningLayout"));
    config.layout = "auto";
  }
  if (!Number.isFinite(config.sidebarWidth)) config.sidebarWidth = DEFAULT_CONFIG.sidebarWidth;
  config.sidebarWidth = Math.min(60, Math.max(18, Math.round(config.sidebarWidth)));
  if (!Number.isFinite(config.transcriptLimit)) config.transcriptLimit = DEFAULT_CONFIG.transcriptLimit;
  config.transcriptLimit = Math.min(2000, Math.max(20, Math.round(config.transcriptLimit)));
  if (!(config.theme in THEMES)) {
    warnings.push(t("config.warningTheme", { theme: config.theme }));
    config.theme = "default";
  }
  for (const key of DISPLAY_STATUS_KEYS) {
    if (typeof config.glyphs[key] !== "string") config.glyphs[key] = DEFAULT_CONFIG.glyphs[key];
    if (typeof config.labels[key] !== "string") config.labels[key] = localeLabels(language)[key];
  }
  if (typeof config.osc.app !== "string" || !/^[A-Za-z0-9_.+-]{1,32}$/.test(config.osc.app)) {
    warnings.push(t("config.warningOscApp"));
    config.osc.app = "openbot";
  }
  return { config, warnings };
}

/** Colors for a theme plus user overrides. NO_COLOR and config.color=false remove all colors. */
export function resolveColors(config, env = process.env) {
  const base = THEMES[config.theme] ?? THEMES.default;
  const colors = { ...base };
  for (const [role, value] of Object.entries(config.colors ?? {})) {
    if (typeof value === "string") colors[role] = value;
  }
  const colorEnabled = config.color !== false && !("NO_COLOR" in env);
  if (!colorEnabled) return Object.fromEntries(Object.keys(colors).map((key) => [key, ""]));
  return colors;
}

export function loadConfig({ explicitPath, env = process.env, platform = process.platform } = {}) {
  const path = explicitPath || env.OPENBOT_TERMINAL_CONFIG || defaultConfigPath(env, platform);
  const t = createTranslator(localeFromEnv(env));
  if (!existsSync(path)) {
    if (explicitPath) throw new Error(t("config.notFound", { path }));
    return {
      config: normalizeConfig({}, DEFAULT_CONFIG, env).config,
      path,
      exists: false,
      warnings: [],
    };
  }
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(t("config.readFailed", { path, message: error.message }));
  }
  const { config, warnings } = normalizeConfig(raw, DEFAULT_CONFIG, env);
  return { config, path, exists: true, warnings };
}

export function writeExampleConfig(path, { force = false } = {}) {
  if (existsSync(path) && !force) return false;
  mkdirSync(dirname(path), { recursive: true });
  const example = {
    intervalMs: 1000,
    layout: "auto",
    sidebarWidth: 30,
    theme: "default",
    language: DEFAULT_CONFIG.language,
    color: true,
    colors: {},
    glyphs: DEFAULT_CONFIG.glyphs,
    labels: DEFAULT_CONFIG.labels,
    osc: DEFAULT_CONFIG.osc,
    keys: DEFAULT_CONFIG.keys,
    transcriptLimit: 200,
    readonly: false,
  };
  writeFileSync(path, `${JSON.stringify(example, null, 2)}\n`, { mode: 0o600 });
  return true;
}
