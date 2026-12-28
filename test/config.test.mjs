import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_CONFIG,
  THEMES,
  automationDirectory,
  configDirectory,
  defaultConfigPath,
  loadConfig,
  normalizeConfig,
  resolveColors,
  writeExampleConfig,
} from "../src/config.mjs";

test("platform config directories and paths", () => {
  assert.equal(configDirectory({ XDG_CONFIG_HOME: "/xdg" }, "linux"), "/xdg/OpenBot");
  assert.equal(configDirectory({ HOME: "/home/ada" }, "linux"), "/home/ada/.config/OpenBot");
  assert.equal(
    configDirectory({ HOME: "/Users/ada" }, "darwin"),
    "/Users/ada/Library/Application Support/OpenBot",
  );
  assert.equal(configDirectory({ APPDATA: "C:\\Users\\ada\\AppData\\Roaming" }, "win32"), "C:\\Users\\ada\\AppData\\Roaming\\OpenBot");
  assert.equal(defaultConfigPath({ HOME: "/home/ada" }, "linux"), "/home/ada/.config/OpenBot/terminal/config.json");
  assert.equal(automationDirectory({ HOME: "/home/ada" }, "linux"), "/home/ada/.config/OpenBot/automation");
  assert.equal(automationDirectory({ OPENBOT_AUTOMATION_DIR: "/custom" }, "linux"), "/custom");
});

test("defaults are complete and frozen at the top level", () => {
  assert.equal(DEFAULT_CONFIG.intervalMs, 1000);
  assert.equal(DEFAULT_CONFIG.layout, "auto");
  assert.equal(DEFAULT_CONFIG.osc.enabled, true);
  assert.equal(DEFAULT_CONFIG.osc.app, "openbot");
  assert.equal(DEFAULT_CONFIG.osc.title, "");
  assert.equal(DEFAULT_CONFIG.keys.toggleSidebar, "ctrl+b");
  assert.equal(Object.isFrozen(DEFAULT_CONFIG), true);
});

test("normalizeConfig merges partial objects and reports unknown keys", () => {
  const { config, warnings } = normalizeConfig({ osc: { agent: true, title: "Mi título" }, tema: "x" });
  assert.equal(config.osc.title, "Mi título");
  assert.equal(config.osc.enabled, true);
  assert.equal(config.osc.app, "openbot");
  assert.equal(config.osc.agents, true);
  assert.equal(config.theme, "default");
  assert.equal(warnings.length, 2);
  assert.ok(warnings.some((line) => line.includes("osc.agent")));
  assert.ok(warnings.some((line) => line.includes("tema")));
  // The defaults are not mutated.
  assert.equal(DEFAULT_CONFIG.osc.title, "");
});

test("normalizeConfig falls back on wrong types", () => {
  const { config, warnings } = normalizeConfig({
    intervalMs: "fast",
    layout: 7,
    sidebarWidth: null,
    theme: true,
    glyphs: "x",
    labels: [],
    osc: "yes",
    keys: 3,
    color: "yes",
  });
  assert.equal(config.intervalMs, 1000);
  assert.equal(config.layout, "auto");
  assert.equal(config.sidebarWidth, 30);
  assert.equal(config.theme, "default");
  assert.deepEqual(config.glyphs, DEFAULT_CONFIG.glyphs);
  assert.deepEqual(config.labels, DEFAULT_CONFIG.labels);
  assert.equal(config.osc.enabled, true);
  assert.deepEqual(config.keys, DEFAULT_CONFIG.keys);
  assert.equal(config.color, true);
  assert.ok(warnings.length >= 8);
  const badOsc = normalizeConfig({ osc: { app: "bad app" } });
  assert.equal(badOsc.config.osc.app, "openbot");
  assert.equal(badOsc.warnings.length, 1);
  assert.equal(normalizeConfig({ osc: { app: "custom-app_1.0+" } }).config.osc.app, "custom-app_1.0+");
});

test("normalizeConfig clamps numbers and validates layout and theme", () => {
  assert.equal(normalizeConfig({ intervalMs: 10 }).config.intervalMs, 250);
  assert.equal(normalizeConfig({ intervalMs: 1e9 }).config.intervalMs, 60000);
  assert.equal(normalizeConfig({ sidebarWidth: 2 }).config.sidebarWidth, 18);
  assert.equal(normalizeConfig({ sidebarWidth: 500 }).config.sidebarWidth, 60);
  assert.equal(normalizeConfig({ transcriptLimit: 1 }).config.transcriptLimit, 20);
  assert.equal(normalizeConfig({ transcriptLimit: 1e9 }).config.transcriptLimit, 2000);
  assert.equal(normalizeConfig({ layout: "single" }).config.layout, "single");
  assert.equal(normalizeConfig({ layout: "grid" }).config.layout, "auto");
  assert.equal(normalizeConfig({ layout: "grid" }).warnings.length, 1);
  assert.equal(normalizeConfig({ theme: "mono" }).config.theme, "mono");
  assert.equal(normalizeConfig({ theme: "nope" }).config.theme, "default");
  assert.equal(normalizeConfig({ theme: "nope" }).warnings.length, 1);
  assert.equal(normalizeConfig(null).warnings.length, 0);
  assert.equal(normalizeConfig("text").warnings.length, 1);
  assert.equal(normalizeConfig({ glyphs: { ready: "OK" }, labels: { ready: "ready" } }).config.glyphs.working, "◐");
  assert.equal(normalizeConfig({ glyphs: { ready: 4 } }).config.glyphs.ready, "✓");
});

test("resolveColors merges themes, overrides, NO_COLOR and color=false", () => {
  const base = normalizeConfig({}).config;
  const colors = resolveColors(base, {});
  assert.equal(colors.working, THEMES.default.working);
  const custom = normalizeConfig({ colors: { working: "#ff0000", ready: "cyan" } }).config;
  const merged = resolveColors(custom, {});
  assert.equal(merged.working, "#ff0000");
  assert.equal(merged.ready, "cyan");
  assert.equal(merged.error, THEMES.default.error);
  assert.equal(resolveColors(normalizeConfig({ theme: "mono" }).config, {}).working, "");
  const noColor = resolveColors(base, { NO_COLOR: "1" });
  assert.ok(Object.values(noColor).every((value) => value === ""));
  const off = resolveColors(normalizeConfig({ color: false }).config, {});
  assert.ok(Object.values(off).every((value) => value === ""));
});

test("loadConfig returns defaults when the default file is absent", () => {
  const env = { HOME: "/nonexistent-openbot-home-for-tests" };
  const loaded = loadConfig({ env, platform: "linux" });
  assert.equal(loaded.exists, false);
  assert.equal(loaded.path, "/nonexistent-openbot-home-for-tests/.config/OpenBot/terminal/config.json");
  assert.equal(loaded.config.intervalMs, 1000);
  assert.deepEqual(loaded.warnings, []);
  assert.throws(() => loadConfig({ env, platform: "linux", explicitPath: "/definitely/missing.json" }), /Configuration file does not exist/);
});

test("loadConfig reads files, merges defaults, and validates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "openbot-terminal-config-"));
  try {
    const path = join(dir, "config.json");
    await writeFile(path, JSON.stringify({ intervalMs: 750, osc: { app: "mi-app" }, keys: { nextAgent: "ctrl+n" } }));
    const loaded = loadConfig({ env: { OPENBOT_TERMINAL_CONFIG: path }, platform: "linux" });
    assert.equal(loaded.exists, true);
    assert.equal(loaded.config.intervalMs, 750);
    assert.equal(loaded.config.osc.app, "mi-app");
    assert.equal(loaded.config.osc.enabled, true);
    assert.equal(loaded.config.keys.nextAgent, "ctrl+n");
    assert.equal(loaded.config.keys.prevAgent, "shift+tab");
    assert.deepEqual(loaded.warnings, []);

    await writeFile(path, JSON.stringify({ intervalMs: 750, desconocida: 1 }));
    const warned = loadConfig({ explicitPath: path, env: {} });
    assert.equal(warned.warnings.length, 1);

    await writeFile(path, "{ roto");
    assert.throws(() => loadConfig({ explicitPath: path, env: {} }), /Could not read configuration/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("writeExampleConfig creates, protects and overwrites the example", async () => {
  const dir = await mkdtemp(join(tmpdir(), "openbot-terminal-example-"));
  try {
    const path = join(dir, "nested", "config.json");
    assert.equal(writeExampleConfig(path), true);
    const written = JSON.parse(await readFile(path, "utf8"));
    assert.equal(written.intervalMs, DEFAULT_CONFIG.intervalMs);
    assert.equal(written._comentario, undefined);
    const loaded = loadConfig({ explicitPath: path, env: {} });
    assert.deepEqual(loaded.warnings, []);
    assert.equal(writeExampleConfig(path), false);
    await writeFile(path, "{}");
    assert.equal(writeExampleConfig(path, { force: true }), true);
    const again = JSON.parse(await readFile(path, "utf8"));
    assert.equal(again.osc.app, "openbot");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
