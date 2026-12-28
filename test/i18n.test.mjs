import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeConfig } from "../src/config.mjs";
import {
  CATALOG_KEYS,
  DEFAULT_LOCALE,
  createTranslator,
  localeFromEnv,
  normalizeLocale,
  resolveLocale,
} from "../src/i18n.mjs";
import { main } from "../src/cli.mjs";
import { startFakeOpenBot } from "./fake-openbot.mjs";

function captureIo(env = {}) {
  let out = "";
  let err = "";
  return {
    stdout: {
      isTTY: false,
      columns: 100,
      write(text) {
        out += text;
        return true;
      },
      on() {},
      off() {},
    },
    stderr: {
      isTTY: false,
      write(text) {
        err += text;
        return true;
      },
    },
    env,
    platform: "linux",
    get out() {
      return out;
    },
    get err() {
      return err;
    },
  };
}

test("English is the default locale and Spanish is opt-in", () => {
  assert.equal(DEFAULT_LOCALE, "en");
  assert.equal(resolveLocale(), "en");
  assert.equal(resolveLocale("es-AR"), "es");
  assert.equal(resolveLocale("en_US"), "en");
  assert.equal(normalizeLocale("fr"), null);
  assert.equal(localeFromEnv({}), "en");
  assert.equal(localeFromEnv({ OPENBOT_TUI_LANG: "es" }), "es");
  assert.equal(localeFromEnv({ OPENBOT_TUI_LANG: "es_AR" }), "es");

  assert.equal(createTranslator()("status.working"), "working");
  assert.equal(createTranslator("en")("status.done"), "Task finished");
  assert.equal(createTranslator("es")("status.done"), "Tarea terminada");
  assert.equal(createTranslator("es")("render.footerApprovalsPending", { count: 2 }), "2 permiso(s) pendiente(s) · Ctrl+A ");
});

test("English and Spanish catalogs have the same keys", () => {
  assert.deepEqual(Object.keys(CATALOG_KEYS.es).sort(), Object.keys(CATALOG_KEYS.en).sort());
  for (const [key, value] of Object.entries(CATALOG_KEYS.en)) {
    assert.equal(typeof value, "string", `English value for ${key}`);
    assert.equal(typeof CATALOG_KEYS.es[key], "string", `Spanish value for ${key}`);
  }
});

test("configuration defaults to English and accepts language", () => {
  assert.equal(normalizeConfig({}).config.language, "en");
  assert.equal(normalizeConfig({ language: "es" }).config.language, "es");
  assert.equal(normalizeConfig({}, undefined, { OPENBOT_TUI_LANG: "es" }).config.language, "es");
  const invalid = normalizeConfig({ language: "fr" }, undefined, {});
  assert.equal(invalid.config.language, "en");
  assert.ok(invalid.warnings.some((warning) => /Unknown language "fr"/u.test(warning)));
});

test("the CLI shows English by default and Spanish with --lang, env or config", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent({ id: "agent-1", name: "Ada", status: "needs-person" });
  fake.queueApproval(ada.id, { requestId: "req-1", agentId: ada.id, command: "npm test" });

  const english = captureIo();
  assert.equal(await main(["status", "--lang", "en", "--automation-dir", fake.directory], english), 3);
  assert.match(english.out, /AGENT/u);
  assert.match(english.out, /Permission: npm test/u);

  const spanish = captureIo();
  assert.equal(await main(["status", "--lang", "es", "--automation-dir", fake.directory], spanish), 3);
  assert.match(spanish.out, /AGENTE/u);
  assert.match(spanish.out, /Permiso: npm test/u);

  const viaEnv = captureIo({ OPENBOT_TUI_LANG: "es" });
  assert.equal(await main(["status", "--automation-dir", fake.directory], viaEnv), 3);
  assert.match(viaEnv.out, /AGENTE/u);

  const dir = await mkdtemp(join(tmpdir(), "openbot-i18n-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  await writeFile(path, JSON.stringify({ language: "es" }));
  const viaConfig = captureIo();
  assert.equal(await main(["status", "--config", path, "--automation-dir", fake.directory], viaConfig), 3);
  assert.match(viaConfig.out, /AGENTE/u);

  const helpEs = captureIo();
  assert.equal(await main(["help", "--lang", "es"], helpEs), 0);
  assert.match(helpEs.out, /Uso:/u);
  const helpEn = captureIo();
  assert.equal(await main(["help"], helpEn), 0);
  assert.match(helpEn.out, /Usage:/u);
});
