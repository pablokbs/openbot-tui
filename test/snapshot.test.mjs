import test from "node:test";
import assert from "node:assert/strict";
import { collectSnapshot } from "../src/snapshot.mjs";
import { startFakeOpenBot } from "./fake-openbot.mjs";

test("collectSnapshot reports the state, the detail and the counts", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent({
    id: "agent-1",
    name: "Ada",
    status: "working",
    turnStartedAt: new Date(Date.now() - 65000).toISOString(),
  });
  fake.addAgent({ id: "agent-2", name: "Rex", status: "ready" });
  const zoe = fake.addAgent({ id: "agent-3", name: "Zoe", status: "needs-person" });
  fake.queuePrompt(zoe.id, {
    requestId: "p1",
    questions: [{ id: "q", question: "¿Cuál build?", options: [{ label: "Debug" }] }],
  });

  const snapshot = await collectSnapshot(fake.api(), { osc: { app: "openbot" } });
  assert.equal(snapshot.agents.length, 3);
  assert.equal(snapshot.counts.working, 1);
  assert.equal(snapshot.counts.ready, 1);
  assert.equal(snapshot.counts["needs-person"], 1);

  const adaEntry = snapshot.agents[0];
  assert.equal(adaEntry.id, "agent-1");
  assert.equal(adaEntry.display, "working");
  assert.match(adaEntry.detail, /trabajando 1m/u);
  assert.deepEqual(adaEntry.pending, { prompts: 0, approvals: 0, browserTakeovers: 0 });
  assert.equal(adaEntry.osc.state, "working");

  const zoeEntry = snapshot.agents[2];
  assert.equal(zoeEntry.display, "needs-person");
  assert.equal(zoeEntry.pending.prompts, 1);
  assert.equal(zoeEntry.osc.state, "blocked");
  assert.equal(zoeEntry.osc.kind, "question");

  // The root record takes the highest priority: blocked wins over working.
  assert.equal(snapshot.oscRoot.state, "blocked");
  assert.equal(snapshot.oscRoot.kind, "question");
  assert.equal(snapshot.oscRoot.app, "openbot");
  assert.match(snapshot.oscRoot.msg, /Zoe/u);
  assert.ok(ada);
});

test("collectSnapshot keeps the list status when the pending route fails", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  fake.addAgent({ id: "agent-1", name: "Ada", status: "needs-person" });

  const api = {
    listAgents: () => fake.api().listAgents(),
    getPending: async () => {
      throw new Error("pending down");
    },
  };
  const snapshot = await collectSnapshot(api, {});
  const entry = snapshot.agents[0];
  assert.equal(entry.display, "needs-person");
  assert.match(entry.detail, /sin detalle/u);
  assert.equal(entry.osc.state, "blocked");
  assert.equal(entry.pendingError, "pending down");
});

test("collectSnapshot treats a detached question as a working agent", async (t) => {
  const fake = await startFakeOpenBot();
  t.after(() => fake.stop());
  const ada = fake.addAgent({ id: "agent-1", name: "Ada", status: "ready" });
  fake.queuePrompt(ada.id, {
    requestId: "p1",
    detached: true,
    questions: [{ id: "q", question: "?", options: [{ label: "Sí" }] }],
  });
  const snapshot = await collectSnapshot(fake.api(), {});
  assert.equal(snapshot.agents[0].display, "ready");
  assert.equal(snapshot.agents[0].pending.prompts, 1);
  assert.equal(snapshot.agents[0].osc.state, "idle");
});
