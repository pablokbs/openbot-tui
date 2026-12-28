// Local proof-of-concept tests against a fake OpenBot network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import {
  authenticationTranscript,
  createEd25519Identity,
  deriveRelayKeys,
  x25519PublicKey,
} from "./remote-transport.mjs";
import { run } from "./remote-poc.mjs";
import {
  ACCOUNT_EMAIL,
  CAPABILITY,
  HOST_ID,
  HOST_NAME,
  LOGIN_CODE,
  MAX_FRAME_PAYLOAD,
  SESSION_TOKEN,
  FakeWebSocket,
  createHarness,
  fakeErrors,
  setupEnvironment,
} from "./fake-openbot.mjs";


test("relay key derivation lets client and host encrypt in both directions", () => {
  const clientSecret = randomBytes(32);
  const hostSecret = randomBytes(32);
  const clientKeys = deriveRelayKeys("client", "conn-1", clientSecret, x25519PublicKey(hostSecret));
  const hostKeys = deriveRelayKeys("host", "conn-1", hostSecret, x25519PublicKey(clientSecret));
  assert.equal(clientKeys.binding.clientFingerprint, hostKeys.binding.clientFingerprint);
  assert.equal(clientKeys.binding.hostFingerprint, hostKeys.binding.hostFingerprint);
  assert.equal(clientKeys.binding.localFingerprint, hostKeys.binding.remoteFingerprint);
  const fromClient = clientKeys.tx.encrypt(Buffer.from("hola host"));
  assert.equal(hostKeys.rx.decrypt(fromClient).toString("utf8"), "hola host");
  const fromHost = hostKeys.tx.encrypt(Buffer.from("hola cliente"));
  assert.equal(clientKeys.rx.decrypt(fromHost).toString("utf8"), "hola cliente");
  assert.throws(() => clientKeys.rx.decrypt(fromHost), /unable to authenticate|authenticate data|Unsupported state/u);
});

test("authentication transcript has the fixed Team protocol v2 shape", () => {
  const transcript = authenticationTranscript({
    hostId: "host-1",
    sessionId: "session-1",
    ticket: "ticket-1",
    clientPublicKey: "pem",
    clientNonce: "nonce-a",
    hostNonce: "nonce-b",
    clientFingerprint: "team-relay-v1:client",
    hostFingerprint: "team-relay-v1:host",
  });
  assert.equal(
    transcript,
    JSON.stringify([
      "openbot-team-v2-auth",
      "host-1",
      "session-1",
      "ticket-1",
      "pem",
      "nonce-a",
      "nonce-b",
      "team-relay-v1:client",
      "team-relay-v1:host",
    ]),
  );
});

async function signIn() {
  await run(["login", ACCOUNT_EMAIL], () => {});
  await run(["verify", LOGIN_CODE], () => {});
  fakeErrors.length = 0;
}

test("login, verify, hosts and probe work end to end against the fake OpenBot", async (t) => {
  const harness = await createHarness();
  const { authFile } = await setupEnvironment(harness, t);

  const loginLogs = [];
  await run(["login", ACCOUNT_EMAIL], (line) => loginLogs.push(line));
  assert(loginLogs.some((line) => line.includes(`Código enviado a ${ACCOUNT_EMAIL}`)));
  const pending = JSON.parse(await readFile(authFile, "utf8"));
  assert.equal(pending.email, ACCOUNT_EMAIL);
  assert.equal(typeof pending.challengeId, "string");
  assert.equal(pending.sessionToken, undefined);
  assert.equal((await stat(authFile)).mode & 0o777, 0o600);

  await assert.rejects(() => run(["verify", "000000"], () => {}), /invalid_code/u);
  const verifyLogs = [];
  await run(["verify", LOGIN_CODE], (line) => verifyLogs.push(line));
  assert(verifyLogs.some((line) => line.includes("Sesión iniciada")));
  const signedIn = JSON.parse(await readFile(authFile, "utf8"));
  assert.equal(signedIn.sessionToken, SESSION_TOKEN);
  assert.equal(signedIn.user.email, ACCOUNT_EMAIL);
  assert.equal((await stat(authFile)).mode & 0o777, 0o600);

  const hostLogs = [];
  await run(["hosts"], (line) => hostLogs.push(line));
  assert(hostLogs.some((line) => line.includes(HOST_NAME) && line.includes(HOST_ID)));

  globalThis.WebSocket = FakeWebSocket;
  const probeLogs = [];
  await run(["probe", "--host", HOST_NAME, "--agent", "Desarrollador"], (line) => probeLogs.push(line));
  assert.deepEqual(fakeErrors, []);
  const output = probeLogs.join("\n");
  assert.match(output, /Servidor: Servidor de prueba/u);
  assert.match(output, /Relay cifrado: OK/u);
  assert.match(output, /Autenticación Team API: OK \(firma del servidor verificada\)/u);
  assert.match(output, /Compatibilidad: HTTP 200, app 0\.96\.9-test/u);
  assert.match(output, /Agentes visibles: 2/u);
  assert.match(output, /Conversación de Desarrollador: revisión 42, 2 mensajes recientes/u);
  assert.match(output, /Prueba de concepto completada\./u);

  assert.equal(harness.state.signalHello?.teamRelay, true);
  assert.equal(harness.state.relayRequests, 1);
  assert.equal(harness.state.relayConnected, 1);
  assert.equal(harness.state.ticketRequests, 1);
  assert.equal(harness.state.hostAuthInitSeen, 1);
  assert.equal(harness.state.hostAuthenticated, true);
  assert.deepEqual(
    harness.state.requests.map((request) => request.path.split("?")[0]),
    ["/v1/compatibility", "/v1/agents", "/v1/agents/agent-1/conversation-page"],
  );
  assert.equal(harness.state.sessionEnded, true);
  assert(harness.state.largeResponseBytes > MAX_FRAME_PAYLOAD);
  // The client acknowledges at least one 16 KiB window after the large response.
  assert(harness.state.acks.length > 0);
  assert(harness.state.acks.reduce((sum, bytes) => sum + bytes, 0) >= 16 * 1024);
});

test("probe rejects a host signature from a key that is not in the directory", async (t) => {
  const harness = await createHarness({ signingIdentity: createEd25519Identity() });
  await setupEnvironment(harness, t);
  await signIn();

  await assert.rejects(
    () => run(["probe", "--host", HOST_NAME], () => {}),
    /Host signature verification failed/u,
  );
  assert.deepEqual(fakeErrors, []);
  assert.equal(harness.state.hostAuthInitSeen, 1);
  assert.equal(harness.state.hostAuthenticated, false);
  assert.equal(harness.state.sessionEnded, true);
});

test("probe reports a host that does not offer the team relay", async (t) => {
  const harness = await createHarness({ relayAvailable: false });
  await setupEnvironment(harness, t);
  await signIn();

  await assert.rejects(
    () => run(["probe", "--host", HOST_NAME], () => {}),
    /no ofrece el relay team-relay-v1/u,
  );
  assert.deepEqual(fakeErrors, []);
  assert.equal(harness.state.relayRequests, 1);
  assert.equal(harness.state.relayConnected, 0);
  assert.equal(harness.state.sessionEnded, true);
});
