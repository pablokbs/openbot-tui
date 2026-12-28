// Integration tests for the remote OpenBot backend against the fake network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { ApiError } from "../src/api.mjs";
import { main } from "../src/cli.mjs";
import { commandLogin, commandServers, commandVerify, selectRemoteHost } from "../src/remote/account.mjs";
import { connectRemoteApi, REMOTE_CAPABILITIES } from "../src/remote-api.mjs";
import {
  ACCOUNT_EMAIL,
  HOST_ID,
  HOST_NAME,
  LOGIN_CODE,
  SESSION_TOKEN,
  createHarness,
  fakeErrors,
  setupRemoteEnvironment,
} from "../poc/fake-openbot.mjs";

function makeIo(env) {
  const out = [];
  const err = [];
  return {
    stdout: {
      isTTY: false,
      columns: 100,
      write(text) {
        out.push(text);
        return true;
      },
      on() {},
      off() {},
    },
    stderr: {
      isTTY: false,
      write(text) {
        err.push(text);
        return true;
      },
    },
    env: { HOME: env.HOME, OPENBOT_ACCOUNT_API_URL: env.OPENBOT_ACCOUNT_API_URL },
    platform: "linux",
    get out() {
      return out.join("");
    },
    get err() {
      return err.join("");
    },
  };
}

async function signIn(env) {
  await commandLogin([ACCOUNT_EMAIL], () => {}, { env, platform: "linux" });
  await commandVerify([LOGIN_CODE], () => {}, { env, platform: "linux" });
  fakeErrors.length = 0;
}

async function assertPrivateFile(file) {
  assert.equal((await stat(file)).mode & 0o777, 0o600);
}

test("CLI account commands sign in and list remote servers", async (t) => {
  const harness = await createHarness();
  const { env, authFile } = await setupRemoteEnvironment(harness, t);

  const login = makeIo(env);
  assert.equal(await main(["login", ACCOUNT_EMAIL], login), 0);
  assert.match(login.out, new RegExp(`Code sent to ${ACCOUNT_EMAIL}`, "u"));
  assert.match(login.out, /openbot-terminal verify/u);
  const pending = JSON.parse(await readFile(authFile, "utf8"));
  assert.equal(pending.email, ACCOUNT_EMAIL);
  assert.equal(pending.sessionToken, undefined);
  await assertPrivateFile(authFile);

  const bad = makeIo(env);
  assert.equal(await main(["verify", "000000"], bad), 1);
  assert.match(bad.err, /invalid_code/u);

  const verify = makeIo(env);
  assert.equal(await main(["verify", LOGIN_CODE], verify), 0);
  assert.match(verify.out, /Signed in as/u);
  const signedIn = JSON.parse(await readFile(authFile, "utf8"));
  assert.equal(signedIn.sessionToken, SESSION_TOKEN);
  assert.equal(signedIn.user.email, ACCOUNT_EMAIL);
  await assertPrivateFile(authFile);

  const servers = makeIo(env);
  assert.equal(await main(["servers"], servers), 0);
  assert.match(servers.out, new RegExp(HOST_NAME, "u"));
  assert.match(servers.out, new RegExp(HOST_ID, "u"));

  const list = makeIo(env);
  assert.equal(await main(["servers"], list), 0);
  assert.deepEqual(fakeErrors, []);
});

test("account helpers reject an ambiguous server choice without connecting", () => {
  const hosts = [
    { hostId: "host-1", name: "Casa", devicePublicKey: "pem-1" },
    { hostId: "host-2", name: "Oficina", devicePublicKey: "pem-2" },
  ];
  assert.equal(selectRemoteHost(hosts, "casa").hostId, "host-1");
  assert.equal(selectRemoteHost(hosts, "host-2").name, "Oficina");
  assert.throws(() => selectRemoteHost(hosts, "servidor"), /was not found/u);
  assert.throws(() => selectRemoteHost(hosts, undefined), /Choose one with --server/u);
  assert.throws(() => selectRemoteHost(hosts, "a"), /matches several servers/u);
});

test("connectRemoteApi speaks protocol 10 and adapts Team API routes", async (t) => {
  const harness = await createHarness();
  const { env, authFile, identityFile } = await setupRemoteEnvironment(harness, t);
  await signIn(env);

  const debugLogs = [];
  const api = await connectRemoteApi({
    serverRef: HOST_NAME,
    env,
    platform: "linux",
    debug: (line) => debugLogs.push(line),
  });
  try {
    assert.equal(api.server.hostId, HOST_ID);
    assert.equal(api.supportsDelivery, false);
    assert.deepEqual(api.session.capabilities, REMOTE_CAPABILITIES);
    assert.ok(harness.state.authCapabilities.includes("capability-baseline-v1"));
    assert.ok(harness.state.authCapabilities.includes("pending-prompts-v1"));
    assert.ok(harness.state.authCapabilities.includes("pending-approval-v1"));
    assert.deepEqual(harness.state.authAbsent, []);
    assert.ok(debugLogs.some((line) => line.includes("remote: relay and Team API authentication ready")));
    await assertPrivateFile(identityFile);
    await assertPrivateFile(authFile);

    const agents = await api.listAgents();
    assert.equal(agents.length, 2);
    assert.deepEqual(
      agents.map((agent) => [agent.id, agent.status]),
      [
        ["agent-1", "needs-person"],
        ["agent-2", "working"],
      ],
    );
    assert.ok(harness.state.snapshotRequests >= 1);
    assert.ok(harness.state.eventAcks.includes(1));

    const pendingA = await api.getPending("agent-1");
    assert.equal(pendingA.prompts.length, 1);
    assert.equal(pendingA.prompts[0].requestId, "prompt-1");
    assert.equal(pendingA.prompts[0].questions[0].question, "¿Seguir con la prueba?");
    assert.equal(pendingA.approvals.length, 1);
    assert.equal(pendingA.approvals[0].command, "bun test");
    assert.equal(pendingA.browserTakeovers.length, 0);
    const pendingB = await api.getPending("agent-2");
    assert.deepEqual(pendingB, { prompts: [], approvals: [], browserTakeovers: [] });

    const page = await api.getConversation("agent-1", { limit: 3 });
    assert.deepEqual(
      page.messages.map((message) => message.id),
      ["message-0", "message-1", "message-2"],
    );
    assert.ok(
      harness.state.requests.some(
        (request) =>
          request.path === "/v1/agents/agent-1/conversation-page?limit=1&before=cursor-1",
      ),
    );

    const receipt = await api.sendMessage("agent-1", "Hola desde el terminal remoto");
    assert.equal(receipt.messageId, "message-sent-1");
    assert.equal(receipt.deliveries[0].recipientAgentId, "agent-1");
    assert.deepEqual(harness.state.sentMessages, [
      { agentId: "agent-1", text: "Hola desde el terminal remoto" },
    ]);

    assert.equal(await api.answerPrompt("agent-1", "prompt-1", { q1: ["Sí"] }), null);
    assert.deepEqual(harness.state.promptResponses, [{ requestId: "prompt-1", answers: { q1: ["Sí"] } }]);
    assert.equal(await api.respondApproval("agent-1", "approval-1", "accept"), null);
    assert.deepEqual(harness.state.approvalResponses, [{ requestId: "approval-1", decision: "accept" }]);

    await assert.rejects(
      () => api.getDelivery("agent-1", "delivery-1"),
      (error) => error instanceof ApiError && error.code === "unsupported" && error.status === 404,
    );

    assert.ok(harness.state.requests.length > 0);
    for (const request of harness.state.requests) {
      assert.ok(request.capabilities.includes("capability-baseline-v1"));
      assert.deepEqual(request.absent, []);
    }
    assert.deepEqual(fakeErrors, []);
  } finally {
    await api.close();
  }
  assert.equal(harness.state.sessionEnded, true);
  assert.equal(harness.state.relayConnected, 1);
});

test("CLI status --server reads the remote snapshot and closes the session", async (t) => {
  const harness = await createHarness();
  const { env } = await setupRemoteEnvironment(harness, t);
  await signIn(env);

  const io = makeIo(env);
  const code = await main(["status", "--server", HOST_NAME, "--json"], io);
  assert.equal(code, 3);
  assert.equal(io.err, "");
  const snapshot = JSON.parse(io.out);
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.counts["needs-person"], 1);
  assert.equal(snapshot.counts.working, 1);
  assert.equal(snapshot.agents.length, 2);
  assert.equal(snapshot.agents[0].id, "agent-1");
  assert.equal(snapshot.agents[0].display, "needs-person");
  assert.equal(snapshot.agents[0].pending.prompts, 1);
  assert.equal(snapshot.agents[0].pending.approvals, 1);
  assert.equal(snapshot.agents[1].display, "working");
  assert.equal(harness.state.sessionEnded, true);
  assert.ok(harness.state.snapshotRequests >= 1);
  assert.deepEqual(fakeErrors, []);
});

test("CLI status --server reports a missing account session", async (t) => {
  const harness = await createHarness();
  const { env } = await setupRemoteEnvironment(harness, t);
  const io = makeIo(env);
  const code = await main(["status", "--server", HOST_NAME], io);
  assert.equal(code, 5);
  assert.match(io.err, /No account session/u);
  assert.deepEqual(fakeErrors, []);
});

test("connectRemoteApi uploads a screenshot over the files channel and sends it", async (t) => {
  const harness = await createHarness();
  const { env } = await setupRemoteEnvironment(harness, t);
  await signIn(env);
  const api = await connectRemoteApi({ serverRef: HOST_NAME, env, platform: "linux" });
  try {
    const bytes = Buffer.alloc(130 * 1024, 0x5a);
    const attachment = await api.uploadAttachment({
      name: "screenshot.png",
      mimeType: "image/png",
      bytes,
    });
    assert.equal(attachment.id, "att-1");
    assert.equal(attachment.name, "screenshot.png");
    assert.equal(attachment.mimeType, "image/png");
    assert.equal(attachment.kind, "image");
    assert.equal(attachment.size, bytes.length);
    assert.equal(harness.state.uploads.length, 1);
    assert.equal(harness.state.uploads[0].complete, true);
    assert.equal(harness.state.fileChunkBytes, bytes.length);
    assert.deepEqual(harness.state.uploads[0].bytes, bytes);

    const receipt = await api.sendMessage("agent-1", "", undefined, {
      attachmentDraftIds: [attachment.id],
    });
    assert.equal(receipt.messageId, "message-sent-1");
    assert.deepEqual(harness.state.sentMessages, [
      { agentId: "agent-1", text: "", attachmentDraftIds: ["att-1"] },
    ]);
    const uploadRequest = harness.state.requests.find((request) => request.path.startsWith("/v1/attachments"));
    assert.ok(uploadRequest);
    assert.equal(uploadRequest.method, "POST");
    assert.equal(uploadRequest.body, null);
    assert.equal(uploadRequest.bodyTransferId, harness.state.uploads[0].transferId);
    assert.equal(uploadRequest.contentType, "image/png");
    assert.match(uploadRequest.path, /name=screenshot\.png/u);
    assert.match(uploadRequest.path, /mime=image%2Fpng/u);
    assert.deepEqual(fakeErrors, []);
  } finally {
    await api.close();
  }
});

test("remote lists agent waits and reconnects after a relay drop", async (t) => {
  const harness = await createHarness();
  const { env } = await setupRemoteEnvironment(harness, t);
  await signIn(env);

  const api = await connectRemoteApi({
    serverRef: HOST_NAME,
    env,
    platform: "linux",
    reconnectBaseMs: 10,
  });
  try {
    harness.state.agentWaits = [
      {
        id: "wait-1",
        agentId: "agent-2",
        note: "Waiting for FiltracionesAR",
        requestMessageId: "message-1",
        requestText: "Pasame el numero",
        routineId: null,
        createdAt: "2026-12-28T12:00:00.000Z",
        wokenAt: null,
        wakeDeliveryId: null,
      },
      {
        id: "wait-2",
        agentId: "agent-2",
        note: "",
        requestMessageId: "message-2",
        requestText: "otro",
        routineId: null,
        createdAt: "2026-12-28T12:01:00.000Z",
        wokenAt: "2026-12-28T12:02:00.000Z",
        wakeDeliveryId: "delivery-9",
      },
    ];
    const waits = await api.getAgentWaits("agent-2");
    assert.equal(waits.supported, true);
    assert.deepEqual(waits.waits.map((wait) => wait.id), ["wait-1"]);
    const request = harness.state.requests.find((item) => item.path === "/v1/agent-waits/list");
    assert.deepEqual(request.body, { agentId: "agent-2" });
    assert.ok(request.capabilities.includes("agent-waits-v1"));

    // A relay drop (network blip or another client taking over) reconnects.
    assert.ok(api.connection.ok);
    const relayConnection = harness.state.relayConnections.at(-1);
    assert.ok(relayConnection, "fake relay connection exists");
    relayConnection.close();
    await waitFor(() => api.connection.ok === true && api.session.relay.open, "reconnect");
    const agents = await api.listAgents();
    assert.equal(agents.length, 2);
  } finally {
    await api.close();
  }
  assert.equal(harness.state.sessionEnded, true);
  assert.deepEqual(fakeErrors, []);
});

async function waitFor(condition, label) {
  for (let i = 0; i < 200; i += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timeout waiting for ${label}`);
}
