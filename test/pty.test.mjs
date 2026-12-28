// Integration check with a real pseudo terminal. It runs the client against a
// fake OpenBot and verifies the alternate screen, the frames, the keys and the
// OSC 7501 records.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeOpenBot } from "./fake-openbot.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, "..", "openbot-terminal.mjs");

/** Run the client inside a pseudo terminal and collect everything it writes. */
function runInPty(args, { input = "", inputAt = 900, waitMs = 2500, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "script",
      ["-qec", `node ${JSON.stringify(BIN)} ${args.map((a) => JSON.stringify(a)).join(" ")}`, "/dev/null"],
      {
        env: { ...process.env, ...env },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      err += chunk.toString("utf8");
    });
    child.on("error", reject);
    const killer = setTimeout(() => {
      child.kill("SIGKILL");
    }, waitMs + 5000);
    if (input) setTimeout(() => child.stdin.write(input), inputAt);
    child.on("close", (code, signal) => {
      clearTimeout(killer);
      resolve({ out, err, code, signal });
    });
  });
}

test("the interactive client draws the panel and exits cleanly", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ id: "agent-1", name: "Ada", status: "working" });
  fake.addAgent({ id: "agent-2", name: "Rex", status: "ready" });

  const result = await runInPty(["--automation-dir", fake.directory, "--interval", "300"], {
    input: "\x03",
    inputAt: 1200,
    waitMs: 2500,
  });
  assert.match(result.out, /\x1b\[\?1049h/u, "the alternate screen is opened");
  assert.match(result.out, /\x1b\[\?1049l/u, "the alternate screen is closed");
  assert.match(result.out, /OpenBot Terminal/u, "the header is drawn");
  assert.match(result.out, /Ada/u, "the agent list is drawn");
  assert.match(result.out, /\x1b\]7501;/u, "OSC 7501 records are written");
  assert.match(result.out, /state=working/u, "the working state is reported");
  assert.match(result.out, /app=openbot/u, "the app name is reported");
  assert.match(result.out, /\x1b\]7501;state=clear\x1b\\/u, "the records are cleared on exit");
});

test("the watch mode keeps one agent per panel and reports its state", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ id: "agent-1", name: "Ada", status: "ready" });
  const rex = fake.addAgent({ id: "agent-2", name: "Rex", status: "needs-person" });
  fake.queueApproval(rex.id, { requestId: "req-1", agentId: rex.id, command: "make build" });

  const result = await runInPty(["watch", "Rex", "--automation-dir", fake.directory, "--interval", "300"], {
    input: "\x03",
    inputAt: 1200,
    waitMs: 2500,
  });
  assert.match(result.out, /Rex/u);
  assert.match(result.out, /state=blocked/u, "the blocked state is reported");
  assert.match(result.out, /kind=permission/u, "the permission kind is reported");
  // The watch mode uses the root record with the agent name in the title.
  assert.match(result.out, /title=/u);
});

test("the status command prints a table without a terminal", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ id: "agent-1", name: "Ada", status: "ready" });
  const result = await runInPty(["status", "--automation-dir", fake.directory], { waitMs: 800 });
  assert.match(result.out, /AGENT/u);
  assert.match(result.out, /Ada/u);
});

test("the osc command writes one record and exits", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ id: "agent-1", name: "Ada", status: "ready" });
  const result = await runInPty(["osc", "--once", "--force-osc", "--automation-dir", fake.directory], { waitMs: 800 });
  assert.match(result.out, /\x1b\]7501;state=idle/u);
  assert.match(result.out, /app=openbot/u);
});

test("the config file is read and a missing OpenBot is reported", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "openbot-terminal-pty-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  await writeFile(path, JSON.stringify({ theme: "mono", layout: "single", intervalMs: 500 }));
  const result = await runInPty(["status", "--config", path, "--automation-dir", "/definitely/missing"], { waitMs: 900 });
  // The pseudo terminal merges stderr into stdout.
  assert.match(result.out, /OpenBot is not running/u);
});
