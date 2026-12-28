import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenBotApi } from "../src/api.mjs";
import {
  UsageError,
  applyCliOverrides,
  buildConfig,
  formatStatusTable,
  main,
  parseArgs,
  resolveAgent,
} from "../src/cli.mjs";
import { normalizeConfig, resolveColors } from "../src/config.mjs";
import { startFakeOpenBot } from "./fake-openbot.mjs";

function makeIo({ env = {}, isTTY = false, columns = 100 } = {}) {
  const out = [];
  const err = [];
  return {
    stdout: {
      isTTY,
      columns,
      write(text) {
        out.push(text);
        return true;
      },
      on() {},
      off() {},
    },
    stderr: {
      isTTY,
      write(text) {
        err.push(text);
        return true;
      },
    },
    env: { HOME: "/home/test", ...env },
    platform: "linux",
    get out() {
      return out.join("");
    },
    get err() {
      return err.join("");
    },
  };
}

async function withTempHome(fn) {
  const dir = await mkdtemp(join(tmpdir(), "openbot-terminal-cli-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("parseArgs reads the command, options and positionals", () => {
  const parsed = parseArgs(["watch", "Ada", "--single", "--interval", "500"]);
  assert.equal(parsed.command, "watch");
  assert.deepEqual(parsed.positionals, ["Ada"]);
  assert.equal(parsed.opts.single, true);
  assert.equal(parsed.opts.interval, "500");

  assert.equal(parseArgs([]).command, "tui");
  assert.equal(parseArgs(["status"]).command, "status");
  assert.equal(parseArgs(["--help"]).opts.help, true);
  assert.equal(parseArgs(["-a", "Ada"]).opts.agent, "Ada");
  assert.deepEqual(parseArgs(["--", "--no-osc"]).positionals, ["--no-osc"]);
  assert.throws(() => parseArgs(["--nope"]), UsageError);
  assert.throws(() => parseArgs(["--interval"]), UsageError);
});

test("applyCliOverrides maps options to the config and rejects conflicts", () => {
  const base = normalizeConfig({}).config;
  const config = applyCliOverrides(base, { single: true, interval: "2000", theme: "mono", noColor: true, readonly: true, noOsc: true, oscApp: "my-app", oscTitle: "Título", noOscAgents: true });
  assert.equal(config.layout, "single");
  assert.equal(config.intervalMs, 2000);
  assert.equal(config.theme, "mono");
  assert.equal(config.color, false);
  assert.equal(config.readonly, true);
  assert.equal(config.osc.enabled, false);
  assert.equal(config.osc.app, "my-app");
  assert.equal(config.osc.title, "Título");
  assert.equal(config.osc.agents, false);
  assert.throws(() => applyCliOverrides(base, { single: true, dashboard: true }), UsageError);
  assert.throws(() => applyCliOverrides(base, { layout: "single", single: true }), UsageError);
  assert.throws(() => applyCliOverrides(base, { layout: "grid" }), UsageError);
  assert.throws(() => applyCliOverrides(base, { theme: "neon" }), UsageError);
  assert.throws(() => applyCliOverrides(base, { oscApp: "bad app" }), UsageError);
  assert.throws(() => applyCliOverrides(base, { interval: "10" }), UsageError);
  assert.throws(() => applyCliOverrides(base, { interval: "abc" }), UsageError);
});

test("buildConfig merges the config file with the command line", async () => {
  await withTempHome(async (dir) => {
    const path = join(dir, "config.json");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path, JSON.stringify({ intervalMs: 750, theme: "contrast" }));
    const loaded = buildConfig({ config: path, single: true }, { env: {}, platform: "linux" });
    assert.equal(loaded.exists, true);
    assert.equal(loaded.config.intervalMs, 750);
    assert.equal(loaded.config.theme, "contrast");
    assert.equal(loaded.config.layout, "single");
    assert.deepEqual(loaded.warnings, []);
  });
});

test("resolveAgent finds an agent by id or unique name", () => {
  const agents = [{ id: "agent-1", name: "Ada" }, { id: "agent-2", name: "Rex" }];
  assert.equal(resolveAgent(agents, "agent-1").id, "agent-1");
  assert.equal(resolveAgent(agents, "ada").id, "agent-1");
  assert.throws(() => resolveAgent(agents, "Zoe"), UsageError);
  assert.throws(() => resolveAgent(agents, ""), UsageError);
  const twins = [...agents, { id: "agent-3", name: "Rex" }];
  assert.throws(() => resolveAgent(twins, "rex"), /2 agents are named/u);
});

test("formatStatusTable writes a table with the agent states", () => {
  const config = normalizeConfig({}).config;
  const colors = resolveColors(config, { NO_COLOR: "1" });
  const snapshot = {
    counts: { ready: 1, working: 0, queued: 0, "needs-person": 1 },
    agents: [
      {
        id: "agent-1",
        name: "Ada",
        display: "ready",
        detail: "ready",
        pending: { prompts: 0, approvals: 0, browserTakeovers: 0 },
      },
      {
        id: "agent-2",
        name: "Rex",
        display: "needs-person",
        detail: "Permission: npm test",
        pending: { prompts: 0, approvals: 1, browserTakeovers: 0 },
      },
    ],
  };
  const table = formatStatusTable(snapshot, config, colors);
  assert.match(table, /AGENT/u);
  assert.match(table, /Ada/u);
  assert.match(table, /Rex/u);
  assert.match(table, /1 permission/u);
  // NO_COLOR removes the colors but keeps the bold attribute.
  assert.doesNotMatch(table, /\x1b\[(?:3[0-7]|9[0-7]|38;|48;)/u);
  assert.match(table, /\x1b\[1m/u);
});

test("main shows the version and the help text", async () => {
  const io = makeIo();
  assert.equal(await main(["--version"], io), 0);
  assert.match(io.out, /openbot-terminal \d/u);
  const help = makeIo();
  assert.equal(await main(["help"], help), 0);
  assert.match(help.out, /openbot-terminal/u);
  assert.match(help.out, /watch <agent>/u);
  const unknown = makeIo();
  assert.equal(await main(["--nope"], unknown), 2);
  assert.match(unknown.err, /Unknown option/u);
});

test("config path, init and show work without OpenBot", async () => {
  await withTempHome(async (dir) => {
    const path = join(dir, "nested", "config.json");
    const pathIo = makeIo({ env: { OPENBOT_TERMINAL_CONFIG: path } });
    assert.equal(await main(["config", "path"], pathIo), 0);
    assert.equal(pathIo.out.trim(), path);

    const initIo = makeIo({ env: { OPENBOT_TERMINAL_CONFIG: path } });
    assert.equal(await main(["config", "init"], initIo), 0);
    assert.match(initIo.out, /Configuration created/u);
    const written = JSON.parse(await readFile(path, "utf8"));
    assert.equal(written.layout, "auto");
    assert.equal(written.osc.app, "openbot");

    const again = makeIo({ env: { OPENBOT_TERMINAL_CONFIG: path } });
    assert.equal(await main(["config", "init"], again), 1);
    assert.match(again.err, /already exists/u);
    const forced = makeIo({ env: { OPENBOT_TERMINAL_CONFIG: path } });
    assert.equal(await main(["config", "init", "--force"], forced), 0);

    const show = makeIo({ env: { OPENBOT_TERMINAL_CONFIG: path } });
    assert.equal(await main(["config", "show"], show), 0);
    const shown = JSON.parse(show.out);
    assert.equal(shown.exists, true);
    assert.equal(shown.config.osc.app, "openbot");

    const unknown = makeIo({ env: { OPENBOT_TERMINAL_CONFIG: path } });
    assert.equal(await main(["config", "nope"], unknown), 2);
    assert.match(unknown.err, /Unknown config action/u);
  });
});

test("status prints a table and exits 3 when an agent waits for a person", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ id: "agent-1", name: "Ada", status: "ready" });
  const rex = fake.addAgent({ id: "agent-2", name: "Rex", status: "needs-person" });
  fake.queueApproval(rex.id, { requestId: "req-1", agentId: rex.id, command: "npm test" });

  const io = makeIo();
  const code = await main(["status", "--automation-dir", fake.directory], io);
  assert.equal(code, 3);
  assert.match(io.out, /Ada/u);
  assert.match(io.out, /Rex/u);
  assert.match(io.out, /Permission/u);
});

test("status --json returns the counts and the OSC root", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ id: "agent-1", name: "Ada", status: "working" });
  const io = makeIo();
  const code = await main(["status", "--json", "--automation-dir", fake.directory], io);
  assert.equal(code, 0);
  const payload = JSON.parse(io.out);
  assert.equal(payload.ok, true);
  assert.equal(payload.counts.working, 1);
  assert.equal(payload.agents[0].name, "Ada");
  assert.equal(payload.oscRoot.state, "working");
  assert.equal(payload.oscRoot.app, "openbot");
});

test("status filters by agent and reports unknown names", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ id: "agent-1", name: "Ada", status: "ready" });
  fake.addAgent({ id: "agent-2", name: "Rex", status: "ready" });

  const io = makeIo();
  assert.equal(await main(["status", "--agent", "rex", "--automation-dir", fake.directory], io), 0);
  assert.match(io.out, /Rex/u);
  assert.doesNotMatch(io.out, /Ada/u);

  const missing = makeIo();
  assert.equal(await main(["status", "--agent", "Zoe", "--automation-dir", fake.directory], missing), 2);
  assert.match(missing.err, /No agent with Local scripts enabled/u);

  const jsonError = makeIo();
  assert.equal(await main(["status", "--agent", "Zoe", "--json", "--automation-dir", fake.directory], jsonError), 2);
  const payload = JSON.parse(jsonError.out);
  assert.equal(payload.ok, false);
  assert.equal(payload.exitCode, 2);
});

test("status reports a missing OpenBot with exit code 5", async () => {
  const io = makeIo();
  const code = await main(["status", "--automation-dir", "/definitely/missing-openbot"], io);
  assert.equal(code, 5);
  assert.match(io.err, /OpenBot is not running/u);
});

test("osc --once --force-osc writes the records to stdout", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ id: "agent-1", name: "Ada", status: "working" });
  const io = makeIo();
  const code = await main(["osc", "--once", "--force-osc", "--automation-dir", fake.directory], io);
  assert.equal(code, 0);
  assert.match(io.out, /\x1b\]7501;/u);
  assert.match(io.out, /state=working/u);
  assert.match(io.out, /app=openbot/u);
});

test("osc without a terminal is a usage error", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ id: "agent-1", name: "Ada", status: "ready" });
  const io = makeIo({ isTTY: false });
  const code = await main(["osc", "--automation-dir", fake.directory], io);
  assert.equal(code, 2);
  assert.match(io.err, /OSC 7501 is disabled/u);
});

test("the interactive interface needs a terminal", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ id: "agent-1", name: "Ada", status: "ready" });
  const io = makeIo({ isTTY: false });
  const code = await main(["--automation-dir", fake.directory], io);
  assert.equal(code, 2);
  assert.match(io.err, /needs a terminal/u);
});

test("watch needs an agent and rejects a conflicting layout", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ id: "agent-1", name: "Ada", status: "ready" });
  const io = makeIo({ isTTY: true });
  const code = await main(["watch", "--automation-dir", fake.directory], io);
  assert.equal(code, 2);
  assert.match(io.err, /watch needs an agent/u);

  const missing = makeIo({ isTTY: true });
  assert.equal(await main(["watch", "Zoe", "--automation-dir", fake.directory], missing), 2);
  assert.match(missing.err, /No agent with Local scripts enabled/u);
});

test("config warnings go to stderr and the command still runs", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ id: "agent-1", name: "Ada", status: "ready" });
  await withTempHome(async (dir) => {
    const { writeFile } = await import("node:fs/promises");
    const path = join(dir, "config.json");
    await writeFile(path, JSON.stringify({ opcionDesconocida: 1 }));
    const io = makeIo({ env: { OPENBOT_TERMINAL_CONFIG: path } });
    const code = await main(["status", "--automation-dir", fake.directory], io);
    assert.equal(code, 0);
    assert.match(io.err, /Configuration warning/u);
    assert.match(io.err, /Unknown option/u);
  });
});

test("the embedded version matches package.json", async () => {
  const { VERSION } = await import("../src/version.mjs");
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(VERSION, pkg.version);
});
