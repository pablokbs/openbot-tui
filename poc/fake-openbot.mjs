// Fake OpenBot account API, Signal, team-relay-v1 and host peer for tests.
// Adapted from the transport proof of concept tests.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  base64url,
  deriveRelayKeys,
  fromBase64url,
  signEd25519,
  verifyEd25519,
  x25519PublicKey,
  authenticationTranscript,
  createEd25519Identity,
} from "../src/remote/transport.mjs";

export const SIGNAL_URL = "ws://signal.openbot.test/connect";
export const RELAY_URL = "ws://signal.openbot.test/v1/team-relay";
export const SESSION_TOKEN = "session-token-test";
export const HOST_ID = "host-test-1";
export const HOST_NAME = "Servidor de prueba";
export const TICKET = "ticket-test-abcdef0123456789";
export const RELAY_GRANT = `r_${"A".repeat(43)}`;
export const ACCOUNT_EMAIL = "prueba@example.com";
export const LOGIN_CODE = "123456";
export const CAPABILITY = "long-capability-lists-v1";
export const FRAME_LIMIT = 32 * 1024;
const TAG_BYTES = 16;
export const TEXT = 128;
export const MAX_FRAME_PAYLOAD = FRAME_LIMIT - TAG_BYTES - 1;
export const FRAME_HEADER_BYTES = 17;

function cloneBinary(data) {
  if (data instanceof ArrayBuffer) return data.slice(0);
  const view = ArrayBuffer.isView(data) ? data : Buffer.from(data);
  const copy = new Uint8Array(view.byteLength);
  copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return copy.buffer;
}

export class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  #listeners = new Map();
  #handler = null;
  #connection = null;

  constructor(url) {
    this.url = String(url);
    this.readyState = FakeWebSocket.CONNECTING;
    this.binaryType = "blob";
    const handler = fakeRoutes.get(this.url);
    if (!handler) {
      queueMicrotask(() => {
        this.readyState = FakeWebSocket.CLOSED;
        this.#emit("error", {});
        this.#emit("close", { code: 1006 });
      });
      return;
    }
    this.#handler = handler;
    this.#connection = {
      url: this.url,
      send: (data) => {
        const copied = typeof data === "string" ? data : cloneBinary(data);
        queueMicrotask(() => {
          if (this.readyState !== FakeWebSocket.OPEN) return;
          this.#emit("message", { data: copied });
        });
      },
      close: () => {
        if (this.readyState >= FakeWebSocket.CLOSING) return;
        this.readyState = FakeWebSocket.CLOSED;
        queueMicrotask(() => this.#emit("close", { code: 1000, wasClean: true }));
      },
    };
    queueMicrotask(() => {
      if (this.readyState !== FakeWebSocket.CONNECTING) return;
      this.readyState = FakeWebSocket.OPEN;
      this.#emit("open", {});
      try {
        handler.open?.(this.#connection);
      } catch (error) {
        fakeErrors.push(error);
        this.#fail();
      }
    });
  }

  addEventListener(type, callback) {
    const list = this.#listeners.get(type) ?? [];
    list.push(callback);
    this.#listeners.set(type, list);
  }

  #emit(type, event) {
    for (const callback of [...(this.#listeners.get(type) ?? [])]) callback(event);
  }

  #fail() {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.#emit("error", {});
    this.#emit("close", { code: 1006 });
  }

  send(data) {
    if (this.readyState !== FakeWebSocket.OPEN) throw new Error("Fake WebSocket is not open.");
    const copied = typeof data === "string" ? data : cloneBinary(data);
    const handler = this.#handler;
    queueMicrotask(() => {
      try {
        handler.message?.(this.#connection, copied);
      } catch (error) {
        fakeErrors.push(error);
        this.#fail();
      }
    });
  }

  close() {
    if (this.readyState >= FakeWebSocket.CLOSING) return;
    this.readyState = FakeWebSocket.CLOSED;
    queueMicrotask(() => this.#emit("close", { code: 1000, wasClean: true }));
    try {
      this.#handler?.close?.(this.#connection);
    } catch {
      // ignore
    }
  }
}

export const fakeRoutes = new Map();
export const fakeErrors = [];
export const realWebSocket = globalThis.WebSocket;

function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function jsonResponse(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(text),
  });
  response.end(text);
}

export async function createHarness({ signingIdentity = null, relayAvailable = true } = {}) {
  const hostIdentity = createEd25519Identity();
  const hostSigner = signingIdentity ?? hostIdentity;
  const state = {
    hostIdentity,
    clientPublicKey: null,
    sessionId: null,
    challenges: new Map(),
    sessions: new Map(),
    sessionEnded: false,
    ticketRequests: 0,
    signalHello: null,
    signalConnectionId: null,
    relayRequests: 0,
    relayConnected: 0,
    hostAuthInitSeen: 0,
    hostAuthenticated: false,
    requests: [],
    acks: [],
    largeResponseBytes: 0,
    hostNonce: null,
    clientNonce: null,
    authCapabilities: null,
    authAbsent: null,
    snapshotRequests: 0,
    eventSequence: 0,
    eventAcks: [],
    sentMessages: [],
    uploads: [],
    attachments: [],
    fileChunkBytes: 0,
    promptResponses: [],
    approvalResponses: [],
    agentWaits: [],
    relayConnections: [],
    snapshot: {
      agents: [
        {
          id: "agent-1",
          name: "Desarrollador",
          notifications: false,
          preview: "",
          updatedAt: null,
          avatarSeed: "agent-1",
          avatarHue: null,
          avatarUrl: null,
        },
        {
          id: "agent-2",
          name: "Diseñador",
          notifications: false,
          preview: "",
          updatedAt: null,
          avatarSeed: "agent-2",
          avatarHue: null,
          avatarUrl: null,
        },
      ],
      activeTurns: [{ agentId: "agent-2", threadId: "thread-2", turnId: "turn-2" }],
      work: [],
      latestMessages: [],
      attentionComplete: true,
      pendingPrompts: [
        {
          requestId: "prompt-1",
          agentId: "agent-1",
          threadId: "thread-1",
          turnId: "turn-1",
          questions: [
            {
              id: "q1",
              header: "Pregunta",
              question: "¿Seguir con la prueba?",
              isSecret: false,
              options: [
                { label: "Sí", description: "Continuar" },
                { label: "No", description: "Detener" },
              ],
              multiSelect: false,
            },
          ],
        },
      ],
      pendingApprovals: [
        {
          requestId: "approval-1",
          agentId: "agent-1",
          threadId: "thread-1",
          turnId: "turn-1",
          kind: "command",
          command: "bun test",
          cwd: "/home/ada/proyecto",
          reason: "Ejecutar la suite",
          grantRoot: null,
          permissions: null,
          truncated: false,
        },
      ],
      pendingBrowserTakeovers: [],
      failedTurns: [],
    },
  };

  function sendHostText(hostConnection, keys, text, channelIndex = 0) {
    const payload = Buffer.from(text, "utf8");
    const sendRecord = (record) => {
      assert(record.length <= FRAME_LIMIT, "relay record exceeds the frame limit");
      hostConnection.send(keys.tx.encrypt(record));
    };
    if (payload.length <= MAX_FRAME_PAYLOAD) {
      sendRecord(Buffer.concat([Buffer.from([channelIndex | TEXT]), payload]));
      return;
    }
    const maximumChunk = MAX_FRAME_PAYLOAD - FRAME_HEADER_BYTES;
    const messageId = 0x12345678;
    for (let offset = 0; offset < payload.length; offset += maximumChunk) {
      const chunk = payload.subarray(offset, Math.min(payload.length, offset + maximumChunk));
      const frame = Buffer.alloc(FRAME_HEADER_BYTES + chunk.length);
      frame.writeUInt32BE(0x4f425732, 0);
      frame.writeUInt32BE(messageId, 4);
      frame.writeUInt32BE(payload.length, 8);
      frame.writeUInt32BE(offset, 12);
      frame[16] = 1;
      chunk.copy(frame, FRAME_HEADER_BYTES);
      const record = Buffer.alloc(1 + frame.length);
      record[0] = channelIndex;
      frame.copy(record, 1);
      sendRecord(record);
    }
  }

  function sendHostEvent(connection, keys, payload) {
    state.eventSequence += 1;
    const frame = { version: 2, type: "event", sequence: state.eventSequence, payload };
    sendHostText(connection, keys, JSON.stringify(frame), 1);
  }

  function routeTeamApi(method, path, body, payload = {}) {
    const url = new URL(path, "http://host.test");
    if (method === "GET" && url.pathname === "/v1/compatibility") {
      return {
        status: 200,
        body: {
          appVersion: "0.96.9-test",
          protocol: { minimum: 1, maximum: 10 },
          capabilities: [CAPABILITY, "capability-baseline-v1", "pending-prompts-v1"],
        },
      };
    }
    if (method === "GET" && url.pathname === "/v1/agents") {
      return {
        status: 200,
        body: [
          { id: "agent-1", name: "Desarrollador", title: "Agente de prueba", provider: "opencode", model: "m" },
          { id: "agent-2", name: "Diseñador", title: "Diseño", provider: "opencode", model: "m" },
        ],
      };
    }
    const conversation = url.pathname.match(/^\/v1\/agents\/([^/]+)\/conversation-page$/u);
    if (method === "GET" && conversation) {
      const agentId = decodeURIComponent(conversation[1]);
      if (agentId !== "agent-1" && agentId !== "agent-2") {
        return { status: 404, body: { error: "not_found", message: "Unknown agent." } };
      }
      if (agentId === "agent-2") {
        return {
          status: 200,
          body: {
            botId: "agent-2",
            threadId: "thread-2",
            activeTurnId: "turn-2",
            revision: 3,
            messages: [
              {
                id: "message-3",
                author: "user",
                text: "Diseñá una portada",
                createdAt: "2026-01-02T10:00:00.000Z",
                status: "completed",
              },
            ],
            references: {},
            readState: {},
            pageInfo: { hasOlder: false, olderCursor: null },
          },
        };
      }
      const before = url.searchParams.get("before");
      if (before === "cursor-1") {
        return {
          status: 200,
          body: {
            botId: "agent-1",
            threadId: "thread-1",
            activeTurnId: null,
            revision: 42,
            messages: [
              {
                id: "message-0",
                author: "user",
                text: "Mensaje anterior",
                createdAt: "2026-01-01T09:59:00.000Z",
                status: "completed",
              },
            ],
            references: {},
            readState: {},
            pageInfo: { hasOlder: false, olderCursor: null },
          },
        };
      }
      const big = `Respuesta extensa ${"x".repeat(90_000)}`;
      const body = {
        botId: "agent-1",
        threadId: "thread-1",
        activeTurnId: null,
        revision: 42,
        messages: [
          {
            id: "message-1",
            author: "user",
            text: "Hola desde el cliente remoto",
            createdAt: "2026-01-01T10:00:00.000Z",
            status: "completed",
          },
          {
            id: "message-2",
            author: "assistant",
            text: big,
            createdAt: "2026-01-01T10:00:05.000Z",
            status: "completed",
          },
        ],
        references: {},
        readState: {},
        pageInfo: { hasOlder: true, olderCursor: "cursor-1" },
      };
      state.largeResponseBytes = Buffer.byteLength(JSON.stringify(body));
      assert(state.largeResponseBytes > MAX_FRAME_PAYLOAD, "test response must need fragmentation");
      return { status: 200, body };
    }
    if (method === "POST" && url.pathname === "/v1/attachments") {
      assert.equal(payload.body, null);
      const transferId = payload.bodyTransferId;
      const upload = state.uploads.find((item) => item.transferId === transferId && item.complete);
      if (!upload) return { status: 404, body: { error: "attachment_not_found", message: "Unknown transfer." } };
      const mimeType = url.searchParams.get("mime") || upload.mimeType;
      const name = url.searchParams.get("name") || upload.name;
      const attachment = {
        id: `att-${state.attachments.length + 1}`,
        name,
        size: upload.bytes.length,
        kind: mimeType.startsWith("image/") ? "image" : "file",
        mimeType,
        previewKind: mimeType.startsWith("image/") ? "image" : "file",
        previewUrl: `https://files.openbot.test/${state.attachments.length + 1}/${encodeURIComponent(name)}`,
      };
      state.attachments.push(attachment);
      return { status: 201, body: attachment };
    }
    const messages = url.pathname.match(/^\/v1\/agents\/([^/]+)\/messages$/u);
    if (method === "POST" && messages) {
      const agentId = decodeURIComponent(messages[1]);
      assert.equal(typeof body?.text, "string");
      if (Array.isArray(body.attachmentDraftIds)) {
        for (const id of body.attachmentDraftIds) {
          assert(state.attachments.some((item) => item.id === id), `unknown attachment draft ${id}`);
        }
      }
      state.sentMessages.push({ agentId, ...body });
      return {
        status: 200,
        body: {
          messageId: "message-sent-1",
          deliveries: [{ id: "delivery-1", recipientBotId: agentId, status: "queued", position: 1 }],
        },
      };
    }
    if (method === "POST" && url.pathname === "/v1/agent-prompts/list") {
      return { status: 200, body: { prompts: state.snapshot.pendingPrompts } };
    }
    if (method === "POST" && url.pathname === "/v1/agent-waits/list") {
      return { status: 200, body: { agentId: body.agentId, waits: state.agentWaits } };
    }
    if (method === "POST" && url.pathname === "/v1/prompts/respond") {
      state.promptResponses.push(body);
      return { status: 204, body: null };
    }
    if (method === "POST" && url.pathname === "/v1/approvals/respond") {
      state.approvalResponses.push(body);
      return { status: 204, body: null };
    }
    return { status: 404, body: { error: "not_found", message: "No such test route." } };
  }

  const signalHandler = {
    open() {},
    message(connection, data) {
      assert.equal(typeof data, "string");
      const message = JSON.parse(data);
      if (message.type === "hello") {
        state.signalHello = message;
        assert.equal(message.version, 1);
        assert.equal(message.peer, "client");
        assert.equal(message.teamRelay, true);
        assert.equal(message.goAway, true);
        assert.equal(message.token, TICKET);
        state.signalConnectionId = "connection-test-1";
        connection.send(
          JSON.stringify({
            type: "ready",
            version: 1,
            connectionId: state.signalConnectionId,
            resumeToken: "resume-test",
            iceServers: [],
            capabilities: ["team-relay-v1"],
          }),
        );
        return;
      }
      if (message.type === "team-relay-request") {
        state.relayRequests += 1;
        assert.equal(message.version, 1);
        assert.equal(message.connectionId, state.signalConnectionId);
        if (!relayAvailable) {
          connection.send(
            JSON.stringify({
              type: "team-relay-unavailable",
              version: 1,
              connectionId: state.signalConnectionId,
            }),
          );
          return;
        }
        connection.send(
          JSON.stringify({
            type: "team-relay-grant",
            version: 1,
            connectionId: state.signalConnectionId,
            grant: RELAY_GRANT,
          }),
        );
        return;
      }
      throw new Error(`Unexpected Signal message: ${message.type}`);
    },
  };

  let relayPhase = "grant";
  let relayKeys = null;
  let hostConnection = null;
  const inboundFrames = new Map();

  function handleFileControl(connection, keys, frame) {
    if (frame.type === "file-open") {
      assert.equal(typeof frame.transferId, "string");
      assert.equal(typeof frame.name, "string");
      assert.equal(typeof frame.mimeType, "string");
      assert(Number.isSafeInteger(frame.size) && frame.size >= 0);
      assert.match(frame.sha256, /^[0-9a-f]{64}$/u);
      state.uploads.push({
        transferId: frame.transferId,
        name: frame.name,
        mimeType: frame.mimeType,
        size: frame.size,
        sha256: frame.sha256,
        bytes: Buffer.alloc(0),
        complete: false,
      });
      sendHostText(
        connection,
        keys,
        JSON.stringify({ version: 2, type: "file-ack", transferId: frame.transferId, receivedThrough: 0 }),
        2,
      );
      return;
    }
    if (frame.type === "file-complete") {
      const upload = state.uploads.find((item) => item.transferId === frame.transferId);
      assert(upload, "file-complete for unknown transfer");
      assert.equal(upload.bytes.length, upload.size);
      assert.equal(createHash("sha256").update(upload.bytes).digest("hex"), upload.sha256);
      upload.complete = true;
      return;
    }
    throw new Error(`Unexpected files control frame: ${frame.type}`);
  }

  function handleFileChunk(connection, keys, buffer) {
    assert(buffer.length >= 10, "file chunk is too short");
    assert.equal(buffer[0], 2);
    const idLength = buffer[1];
    assert(idLength > 0 && buffer.length >= 10 + idLength);
    const transferId = buffer.subarray(2, 2 + idLength).toString("utf8");
    const offset = Number(buffer.readBigUInt64BE(2 + idLength));
    const chunk = buffer.subarray(10 + idLength);
    const upload = state.uploads.find((item) => item.transferId === transferId);
    assert(upload, "file chunk for unknown transfer");
    assert.equal(offset, upload.bytes.length, "file chunks must be contiguous");
    assert(offset + chunk.length <= upload.size);
    upload.bytes = Buffer.concat([upload.bytes, chunk]);
    state.fileChunkBytes += chunk.length;
    sendHostText(
      connection,
      keys,
      JSON.stringify({
        version: 2,
        type: "file-ack",
        transferId,
        receivedThrough: upload.bytes.length,
      }),
      2,
    );
  }

  function handleFileBinaryFrame(connection, keys, payload) {
    assert(payload.length >= FRAME_HEADER_BYTES, "binary payload frame is too short");
    assert.equal(payload.readUInt32BE(0), 0x4f425732);
    const messageId = payload.readUInt32BE(4);
    const totalBytes = payload.readUInt32BE(8);
    const offset = payload.readUInt32BE(12);
    const type = payload[16];
    const chunk = payload.subarray(FRAME_HEADER_BYTES);
    assert.equal(type, 2, "files channel binary payloads must use FRAME_BINARY");
    let assembly = inboundFrames.get(messageId);
    if (offset === 0) {
      assembly = { bytes: Buffer.alloc(totalBytes), received: 0, totalBytes };
      inboundFrames.set(messageId, assembly);
    }
    assert(assembly, "binary payload must start at offset 0");
    assert.equal(offset, assembly.received);
    chunk.copy(assembly.bytes, offset);
    assembly.received += chunk.length;
    assert(assembly.received <= assembly.totalBytes);
    if (assembly.received === assembly.totalBytes) {
      inboundFrames.delete(messageId);
      handleFileChunk(connection, keys, assembly.bytes);
    }
  }

  function handleHostRecord(connection, keys, record) {
    const header = record[0];
    if (header === 255) {
      assert.equal(record.length, 5);
      state.acks.push(record.readUInt32BE(1));
      return;
    }
    if (header === 254) {
      connection.send(keys.tx.encrypt(Buffer.from([253])));
      return;
    }
    if (header === 253) return;
    const channelIndex = header & 127;
    const isText = Boolean(header & TEXT);
    if (channelIndex === 2 && !isText) {
      handleFileBinaryFrame(connection, keys, record.subarray(1));
      return;
    }
    assert.equal(isText, true, "client control records are expected as text");
    const frame = JSON.parse(record.subarray(1).toString("utf8"));
    assert.equal(frame.version, 2);
    if (channelIndex === 2) {
      handleFileControl(connection, keys, frame);
      return;
    }
    if (channelIndex === 1) {
      if (frame.type === "event-control") {
        assert.equal(frame.control?.type, "runtime-snapshot-request");
        state.snapshotRequests += 1;
        sendHostEvent(connection, keys, { type: "runtime-snapshot", snapshot: state.snapshot });
        return;
      }
      if (frame.type === "event-ack") {
        assert(Number.isSafeInteger(frame.throughSequence));
        state.eventAcks.push(frame.throughSequence);
        return;
      }
      throw new Error(`Unexpected Team events frame: ${frame.type}`);
    }
    assert.equal(channelIndex, 0, "unexpected relay channel for test record");
    if (frame.type === "auth-init") {
      state.hostAuthInitSeen += 1;
      assert.equal(frame.ticket, TICKET);
      assert.equal(typeof state.clientPublicKey, "string");
      assert.equal(frame.clientPublicKey, state.clientPublicKey);
      const binding = keys.binding;
      const transcript = authenticationTranscript({
        hostId: HOST_ID,
        sessionId: state.sessionId,
        ticket: frame.ticket,
        clientPublicKey: frame.clientPublicKey,
        clientNonce: frame.clientNonce,
        clientFingerprint: binding.clientFingerprint,
        hostFingerprint: binding.hostFingerprint,
      });
      assert.equal(verifyEd25519(frame.clientPublicKey, transcript, fromBase64url(frame.signature)), true);
      state.clientNonce = frame.clientNonce;
      state.hostNonce = base64url(randomBytes(32));
      const responseTranscript = authenticationTranscript({
        hostId: HOST_ID,
        sessionId: state.sessionId,
        ticket: frame.ticket,
        clientPublicKey: frame.clientPublicKey,
        clientNonce: frame.clientNonce,
        hostNonce: state.hostNonce,
        clientFingerprint: binding.clientFingerprint,
        hostFingerprint: binding.hostFingerprint,
      });
      const signature = signEd25519(hostSigner.privateKey, responseTranscript);
      sendHostText(
        connection,
        keys,
        JSON.stringify({
          version: 2,
          type: "auth-ready",
          clientNonce: frame.clientNonce,
          hostNonce: state.hostNonce,
          signature: base64url(signature),
        }),
      );
      return;
    }
    if (frame.type === "auth-complete") {
      assert.equal(frame.clientNonce, state.clientNonce);
      assert.equal(frame.hostNonce, state.hostNonce);
      assert(Array.isArray(frame.compatibilityRequest.capabilities));
      state.authCapabilities = frame.compatibilityRequest.capabilities.slice();
      state.authAbsent = frame.compatibilityRequest.absent ?? null;
      assert(
        frame.compatibilityRequest.capabilities.includes(CAPABILITY) ||
          frame.compatibilityRequest.capabilities.includes("capability-baseline-v1"),
      );
      state.hostAuthenticated = true;
      sendHostText(
        connection,
        keys,
        JSON.stringify({
          version: 2,
          type: "auth-confirmed",
          clientNonce: frame.clientNonce,
          hostNonce: frame.hostNonce,
          compatibility: {
            status: 200,
            body: { appVersion: "0.96.9-test", protocol: { minimum: 1, maximum: 10 }, capabilities: [CAPABILITY] },
          },
        }),
      );
      return;
    }
    if (frame.type === "request") {
      assert.equal(state.hostAuthenticated, true);
      assert.equal(frame.operation, "http.request");
      assert(Array.isArray(frame.payload.capabilities));
      assert(
        frame.payload.capabilities.includes(CAPABILITY) ||
          frame.payload.capabilities.includes("capability-baseline-v1"),
      );
      state.requests.push({
        method: frame.payload.method,
        path: frame.payload.path,
        body: frame.payload.body,
        bodyTransferId: frame.payload.bodyTransferId ?? null,
        contentType: frame.payload.contentType ?? null,
        capabilities: frame.payload.capabilities.slice(),
        absent: frame.payload.absent ?? null,
      });
      const result = routeTeamApi(frame.payload.method, frame.payload.path, frame.payload.body, frame.payload);
      sendHostText(
        connection,
        keys,
        JSON.stringify({ version: 2, type: "response", requestId: frame.requestId, result }),
      );
      return;
    }
    throw new Error(`Unexpected Team frame: ${frame.type}`);
  }

  const relayHandler = {
    open() {
      // Each relay socket runs its own grant → keys handshake.
      relayPhase = "grant";
      relayKeys = null;
    },
    message(connection, data) {
      if (relayPhase === "grant") {
        assert.equal(data, RELAY_GRANT);
        connection.send("ready");
        relayPhase = "keys";
        return;
      }
      if (relayPhase === "keys") {
        assert.notEqual(typeof data, "string");
        const clientPublic = Buffer.from(data);
        assert.equal(clientPublic.length, 32);
        const hostSecret = randomBytes(32);
        const hostPublic = x25519PublicKey(hostSecret);
        connection.send(hostPublic);
        relayKeys = deriveRelayKeys("host", state.signalConnectionId, hostSecret, clientPublic);
        hostConnection = connection;
        state.relayConnections.push(connection);
        relayPhase = "records";
        state.relayConnected += 1;
        return;
      }
      assert.equal(relayPhase, "records");
      const sealed = Buffer.from(data);
      assert(sealed.length <= FRAME_LIMIT);
      const record = relayKeys.rx.decrypt(sealed);
      handleHostRecord(connection, relayKeys, record);
    },
  };

  fakeRoutes.set(SIGNAL_URL, signalHandler);
  fakeRoutes.set(RELAY_URL, relayHandler);

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const raw = await readRequestBody(request);
      const body = raw ? JSON.parse(raw) : null;
      if (request.method === "POST" && url.pathname === "/v1/auth/email/start") {
        const key = request.headers["idempotency-key"];
        assert.equal(typeof key, "string");
        assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
        assert.equal(body.email, ACCOUNT_EMAIL);
        const challengeId = key;
        state.challenges.set(challengeId, ACCOUNT_EMAIL);
        jsonResponse(response, 200, {
          challengeId,
          expiresAt: Date.now() + 10 * 60_000,
          resendAt: Date.now() + 30_000,
        });
        return;
      }
      if (request.method === "POST" && url.pathname === "/v1/auth/email/verify") {
        assert.equal(state.challenges.get(body.challengeId), ACCOUNT_EMAIL);
        if (body.code !== LOGIN_CODE) {
          jsonResponse(response, 400, { error: { code: "invalid_code", message: "The code is invalid." } });
          return;
        }
        jsonResponse(response, 200, {
          sessionToken: SESSION_TOKEN,
          user: { id: "user-test-1", email: ACCOUNT_EMAIL, name: "Usuario de prueba" },
        });
        return;
      }
      assert.equal(request.headers.authorization, `Bearer ${SESSION_TOKEN}`);
      if (request.method === "GET" && url.pathname === "/v2/remote/hosts/") {
        jsonResponse(response, 200, {
          hosts: [
            {
              hostId: HOST_ID,
              name: HOST_NAME,
              devicePublicKey: hostIdentity.publicKeyPem,
              role: "owner",
              hosted: true,
              membershipId: "membership-1",
              authEpoch: 1,
            },
          ],
        });
        return;
      }
      if (request.method === "POST" && url.pathname === "/v2/remote/sessions/") {
        assert.equal(body.hostId, HOST_ID);
        assert.equal(typeof body.clientPublicKey, "string");
        assert.match(body.clientPublicKey, /BEGIN PUBLIC KEY/u);
        const sessionId = `session-test-${state.sessions.size + 1}`;
        state.sessions.set(sessionId, { clientPublicKey: body.clientPublicKey });
        state.clientPublicKey = body.clientPublicKey;
        state.sessionId = sessionId;
        jsonResponse(response, 200, { sessionId, hostId: HOST_ID, expiresAt: Date.now() + 60_000 });
        return;
      }
      const ticketMatch = url.pathname.match(/^\/v2\/remote\/sessions\/([^/]+)\/ticket$/u);
      if (request.method === "POST" && ticketMatch) {
        state.ticketRequests += 1;
        const session = state.sessions.get(decodeURIComponent(ticketMatch[1]));
        assert(session);
        assert.equal(body.clientPublicKey, session.clientPublicKey);
        jsonResponse(response, 200, {
          ticket: TICKET,
          expiresAt: Date.now() + 60_000,
          signalUrl: SIGNAL_URL,
        });
        return;
      }
      const endMatch = url.pathname.match(/^\/v2\/remote\/sessions\/([^/]+)\/end$/u);
      if (request.method === "POST" && endMatch) {
        state.sessionEnded = true;
        jsonResponse(response, 200, {});
        return;
      }
      jsonResponse(response, 404, { error: "not_found" });
    } catch (error) {
      fakeErrors.push(error);
      jsonResponse(response, 500, { error: "test_harness_error" });
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const apiUrl = `http://127.0.0.1:${address.port}`;
  return {
    state,
    apiUrl,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export async function setupRemoteEnvironment(harness, t) {
  fakeErrors.length = 0;
  const home = await mkdtemp(join(tmpdir(), "openbot-remote-test-"));
  const names = [
    "HOME",
    "XDG_CONFIG_HOME",
    "APPDATA",
    "USERPROFILE",
    "OPENBOT_ACCOUNT_API_URL",
    "OPENBOT_ACCOUNT_TOKEN",
    "OPENBOT_TERMINAL_ACCOUNT_FILE",
    "OPENBOT_TERMINAL_IDENTITY_FILE",
    "OPENBOT_TERMINAL_POC_AUTH",
    "OPENBOT_AUTOMATION_DIR",
  ];
  const saved = new Map(names.map((name) => [name, process.env[name]]));
  process.env.HOME = home;
  delete process.env.XDG_CONFIG_HOME;
  delete process.env.APPDATA;
  delete process.env.USERPROFILE;
  process.env.OPENBOT_ACCOUNT_API_URL = harness.apiUrl;
  delete process.env.OPENBOT_ACCOUNT_TOKEN;
  delete process.env.OPENBOT_TERMINAL_ACCOUNT_FILE;
  delete process.env.OPENBOT_TERMINAL_IDENTITY_FILE;
  delete process.env.OPENBOT_TERMINAL_POC_AUTH;
  delete process.env.OPENBOT_AUTOMATION_DIR;
  globalThis.WebSocket = FakeWebSocket;
  const directory = join(home, ".config", "OpenBot", "terminal");
  t.after(async () => {
    globalThis.WebSocket = realWebSocket;
    fakeRoutes.clear();
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await harness.close();
    await rm(home, { recursive: true, force: true });
  });
  return {
    home,
    directory,
    env: { ...process.env, HOME: home, OPENBOT_ACCOUNT_API_URL: harness.apiUrl },
    authFile: join(directory, "remote-auth.json"),
    identityFile: join(directory, "remote-identity.json"),
  };
}

export async function setupEnvironment(harness, t) {
  fakeErrors.length = 0;
  const directory = await mkdtemp(join(tmpdir(), "openbot-poc-test-"));
  const authFile = join(directory, "poc-auth.json");
  const savedApiUrl = process.env.OPENBOT_ACCOUNT_API_URL;
  const savedAuthFile = process.env.OPENBOT_TERMINAL_POC_AUTH;
  const savedToken = process.env.OPENBOT_ACCOUNT_TOKEN;
  process.env.OPENBOT_ACCOUNT_API_URL = harness.apiUrl;
  process.env.OPENBOT_TERMINAL_POC_AUTH = authFile;
  delete process.env.OPENBOT_ACCOUNT_TOKEN;
  globalThis.WebSocket = FakeWebSocket;
  t.after(async () => {
    globalThis.WebSocket = realWebSocket;
    fakeRoutes.clear();
    if (savedApiUrl === undefined) delete process.env.OPENBOT_ACCOUNT_API_URL;
    else process.env.OPENBOT_ACCOUNT_API_URL = savedApiUrl;
    if (savedAuthFile === undefined) delete process.env.OPENBOT_TERMINAL_POC_AUTH;
    else process.env.OPENBOT_TERMINAL_POC_AUTH = savedAuthFile;
    if (savedToken === undefined) delete process.env.OPENBOT_ACCOUNT_TOKEN;
    else process.env.OPENBOT_ACCOUNT_TOKEN = savedToken;
    await harness.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, authFile };
}
