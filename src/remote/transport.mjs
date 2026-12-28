// OpenBot remote transport: Signal relay, team-relay-v1 encryption and the
// Team API v2 authentication and RPC frames used by the desktop app.
// Needs Node 22+ for global WebSocket; Node 20+ has the required crypto.
import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  createHash,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
  sign,
  verify,
} from "node:crypto";
import { inflateRawSync, inflateSync } from "node:zlib";
import { defaultTranslator } from "../i18n.mjs";
import { decryptChaCha20Poly1305, encryptChaCha20Poly1305 } from "./chacha20-poly1305.mjs";

const CHANNELS = ["rpc", "events", "files", "desktop", "egress"];
const ACK = 255;
const PING = 254;
const PONG = 253;
const TEXT = 128;
const TAG_BYTES = 16;
const FRAME_LIMIT = 32 * 1024;
const MAX_FRAME_PAYLOAD = FRAME_LIMIT - TAG_BYTES - 1;
const FRAME_MAGIC = 0x4f425732;
const FRAME_HEADER_BYTES = 17;
const FRAME_TEXT = 1;
const FRAME_BINARY = 2;
const FRAME_DEFLATE_JSON = 3;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_BINARY_BYTES = 64 * 1024;
const ACK_BYTES = 16 * 1024;
const WINDOW_BYTES = 512 * 1024;
const KEEPALIVE_MS = 20_000;
const MAX_ASSEMBLIES = 16;
const ASSEMBLY_IDLE_MS = 30_000;
const HKDF_CONTEXT = "openbot-team-relay-v1";
const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const X25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");

let nativeChaCha20Poly1305 = true;
try {
  createCipheriv("chacha20-poly1305", Buffer.alloc(32), Buffer.alloc(12), { authTagLength: TAG_BYTES });
} catch {
  nativeChaCha20Poly1305 = false;
}

export function base64url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

export function fromBase64url(text) {
  return Buffer.from(text, "base64url");
}

export function hostFingerprint(publicKeyPem) {
  return createHash("sha256").update(publicKeyPem).digest("base64url");
}

export function createEd25519Identity() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString().trim();
  return { privateKey, publicKeyPem };
}

export function exportEd25519PrivateKey(identity) {
  return identity.privateKey.export({ type: "pkcs8", format: "pem" }).toString().trim();
}

export function loadEd25519Identity(privateKeyPem) {
  const privateKey = createPrivateKey(privateKeyPem);
  const publicKeyPem = createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString().trim();
  return { privateKey, publicKeyPem };
}

export function signEd25519(privateKey, message) {
  return sign(null, Buffer.from(message), privateKey);
}

export function verifyEd25519(publicKeyPem, message, signature) {
  return verify(null, Buffer.from(message), publicKeyPem, Buffer.from(signature));
}

function x25519Key(secret) {
  const privateKey = createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, secret]),
    format: "der",
    type: "pkcs8",
  });
  const publicDer = createPublicKey(privateKey).export({ type: "spki", format: "der" });
  return { privateKey, publicRaw: Buffer.from(publicDer.subarray(-32)) };
}

export function x25519PublicKey(secret) {
  return x25519Key(secret).publicRaw;
}

class Direction {
  #sequence = 0;

  constructor(key) {
    this.key = Buffer.from(key);
  }

  #nonce() {
    if (this.#sequence >= 2 ** 32) throw new Error("Relay record limit reached.");
    const nonce = Buffer.alloc(12);
    nonce.writeUInt32BE(this.#sequence++, 8);
    return nonce;
  }

  encrypt(plaintext) {
    const nonce = this.#nonce();
    if (!nativeChaCha20Poly1305) return encryptChaCha20Poly1305(this.key, nonce, plaintext);
    const cipher = createCipheriv("chacha20-poly1305", this.key, nonce, { authTagLength: TAG_BYTES });
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([body, cipher.getAuthTag()]);
  }

  decrypt(record) {
    if (record.length < TAG_BYTES + 1) throw new Error("Relay record is too short.");
    const nonce = this.#nonce();
    if (!nativeChaCha20Poly1305) return decryptChaCha20Poly1305(this.key, nonce, record);
    const decipher = createDecipheriv("chacha20-poly1305", this.key, nonce, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(record.subarray(-TAG_BYTES));
    return Buffer.concat([decipher.update(record.subarray(0, -TAG_BYTES)), decipher.final()]);
  }

  wipe() {
    this.key.fill(0);
  }
}

export function deriveRelayKeys(role, connectionId, secret, remotePublic) {
  if (role !== "client" && role !== "host") throw new Error("Unknown relay role.");
  if (secret.length !== 32 || remotePublic.length !== 32) throw new Error("Invalid X25519 key.");
  const local = x25519Key(secret);
  const localFingerprint = `team-relay-v1:${base64url(local.publicRaw)}`;
  const remoteFingerprint = `team-relay-v1:${base64url(remotePublic)}`;
  const isClient = role === "client";
  const context = Buffer.from(
    JSON.stringify([
      HKDF_CONTEXT,
      connectionId,
      isClient ? localFingerprint : remoteFingerprint,
      isClient ? remoteFingerprint : localFingerprint,
    ]),
  );
  const remoteKey = createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, remotePublic]),
    format: "der",
    type: "spki",
  });
  const shared = diffieHellman({ privateKey: local.privateKey, publicKey: remoteKey });
  const keys = Buffer.from(hkdfSync("sha256", shared, Buffer.alloc(0), context, 64));
  shared.fill(0);
  const toHost = new Direction(keys.subarray(0, 32));
  const toClient = new Direction(keys.subarray(32, 64));
  keys.fill(0);
  return {
    binding: {
      localFingerprint,
      remoteFingerprint,
      clientFingerprint: isClient ? localFingerprint : remoteFingerprint,
      hostFingerprint: isClient ? remoteFingerprint : localFingerprint,
    },
    tx: isClient ? toHost : toClient,
    rx: isClient ? toClient : toHost,
  };
}

function inflateFrame(bytes) {
  try {
    return inflateRawSync(bytes, { maxOutputLength: MAX_JSON_BYTES });
  } catch {
    return inflateSync(bytes, { maxOutputLength: MAX_JSON_BYTES });
  }
}

class PayloadDecoder {
  #assemblies = new Map();
  #bufferedBytes = 0;

  push(data, now = Date.now()) {
    if (typeof data === "string") return data;
    const frame = Buffer.from(data);
    if (frame.length < FRAME_HEADER_BYTES) throw new Error("Invalid payload frame.");
    if (frame.readUInt32BE(0) !== FRAME_MAGIC) throw new Error("Invalid payload frame magic.");
    const messageId = frame.readUInt32BE(4);
    const totalBytes = frame.readUInt32BE(8);
    const offset = frame.readUInt32BE(12);
    const type = frame[16];
    const chunk = frame.subarray(FRAME_HEADER_BYTES);
    const maximum = type === FRAME_BINARY ? MAX_BINARY_BYTES : MAX_JSON_BYTES;
    if (
      (type !== FRAME_TEXT && type !== FRAME_BINARY && type !== FRAME_DEFLATE_JSON) ||
      totalBytes > MAX_JSON_BYTES ||
      frame.length - FRAME_HEADER_BYTES > maximum ||
      offset > totalBytes ||
      offset + chunk.length > totalBytes ||
      (totalBytes > 0 && chunk.length === 0)
    ) {
      this.#delete(messageId);
      throw new Error("Invalid payload frame fields.");
    }
    let assembly = this.#assemblies.get(messageId);
    if (offset === 0) {
      if (assembly) this.#delete(messageId);
      if (this.#assemblies.size >= MAX_ASSEMBLIES || this.#bufferedBytes + totalBytes > 8 * 1024 * 1024) {
        this.#dropIdle(now);
      }
      if (this.#assemblies.size >= MAX_ASSEMBLIES || this.#bufferedBytes + totalBytes > 8 * 1024 * 1024) {
        throw new Error("Too many payload assemblies.");
      }
      assembly = { type, bytes: Buffer.alloc(totalBytes), received: 0, updatedAt: now };
      this.#assemblies.set(messageId, assembly);
      this.#bufferedBytes += totalBytes;
    }
    if (
      !assembly ||
      assembly.type !== type ||
      assembly.bytes.length !== totalBytes ||
      offset !== assembly.received
    ) {
      this.#delete(messageId);
      throw new Error("Payload fragments are not contiguous.");
    }
    assembly.bytes.set(chunk, offset);
    assembly.received += chunk.length;
    assembly.updatedAt = now;
    if (assembly.received !== totalBytes) return undefined;
    const bytes = assembly.bytes;
    this.#delete(messageId);
    if (type === FRAME_TEXT) return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (type === FRAME_DEFLATE_JSON) {
      return new TextDecoder("utf-8", { fatal: true }).decode(inflateFrame(bytes));
    }
    return bytes;
  }

  reset() {
    this.#assemblies.clear();
    this.#bufferedBytes = 0;
  }

  #dropIdle(now) {
    for (const [id, assembly] of this.#assemblies) {
      if (now - assembly.updatedAt >= ASSEMBLY_IDLE_MS) this.#delete(id);
    }
  }

  #delete(id) {
    const assembly = this.#assemblies.get(id);
    if (!assembly) return;
    this.#bufferedBytes -= assembly.bytes.length;
    this.#assemblies.delete(id);
  }
}

function encodePayload(data, maximumPayload) {
  const isText = typeof data === "string";
  let plain;
  if (isText) {
    plain = Buffer.from(data, "utf8");
    if (plain.length > MAX_JSON_BYTES) throw new Error("Payload exceeds the protocol limit.");
    if (plain.length <= maximumPayload) return [data];
  } else {
    if (!(data instanceof Uint8Array || data instanceof ArrayBuffer || Buffer.isBuffer(data))) {
      throw new Error("Unsupported payload type.");
    }
    plain = Buffer.isBuffer(data) ? data : Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data);
    if (plain.length === 0 || plain.length > MAX_BINARY_BYTES) throw new Error("Payload exceeds the protocol limit.");
  }
  const maximumChunk = maximumPayload - FRAME_HEADER_BYTES;
  if (maximumChunk <= 0) throw new Error("Relay frame is too small.");
  const messageId = randomBytes(4).readUInt32BE(0);
  const frames = [];
  for (let offset = 0; offset < plain.length; offset += maximumChunk) {
    const chunk = plain.subarray(offset, Math.min(plain.length, offset + maximumChunk));
    const frame = Buffer.alloc(FRAME_HEADER_BYTES + chunk.length);
    frame.writeUInt32BE(FRAME_MAGIC, 0);
    frame.writeUInt32BE(messageId, 4);
    frame.writeUInt32BE(plain.length, 8);
    frame.writeUInt32BE(offset, 12);
    frame[16] = isText ? FRAME_TEXT : FRAME_BINARY;
    chunk.copy(frame, FRAME_HEADER_BYTES);
    frames.push(frame);
  }
  return frames;
}

// Client side of the encrypted WebSocket relay (team-relay-v1).
export class TeamRelayClient {
  #socket = null;
  #connectResolve = null;
  #connectReject = null;
  #secret = null;
  #keys = null;
  #selected = false;
  #closed = false;
  #deadline = null;
  #heartbeat = null;
  #lastReceived = 0;
  #decoders = CHANNELS.map(() => new PayloadDecoder());
  #unacknowledged = 0;
  #outstanding = 0;
  #drain = null;
  #queues = new Map();

  constructor({ signalUrl, connectionId, grant, onData, onClose, debug = () => {} }) {
    this.signalUrl = signalUrl;
    this.connectionId = connectionId;
    this.grant = grant;
    this.onData = onData;
    this.onClose = onClose;
    this.debug = debug;
    this.binding = null;
  }

  get open() {
    return this.#selected && !this.#closed && this.#socket?.readyState === WebSocket.OPEN;
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.#connectResolve = resolve;
      this.#connectReject = reject;
      const url = new URL("/v1/team-relay", this.signalUrl);
      this.debug(`relay: connecting ${url.href}`);
      const socket = new WebSocket(url.href);
      socket.binaryType = "arraybuffer";
      this.#socket = socket;
      this.#deadline = setTimeout(() => this.#fail(new Error("Relay handshake timed out.")), 20_000);
      socket.addEventListener("open", () => {
        if (this.#closed) return;
        this.debug("relay: socket open, sending grant");
        socket.send(this.grant);
      });
      socket.addEventListener("message", (event) => this.#onMessage(event.data));
      socket.addEventListener("error", () => this.#fail(new Error("Relay WebSocket failed.")));
      socket.addEventListener("close", (event) => {
        if (this.#closed) return;
        this.#fail(new Error(`Relay closed (${event.code || "no code"}).`));
      });
    });
  }

  #onMessage(data) {
    if (this.#closed) return;
    try {
      if (!this.#keys) {
        if (typeof data === "string") {
          if (!this.#secret && data === "ready") {
            this.#secret = randomBytes(32);
            const { publicRaw } = x25519Key(this.#secret);
            this.debug("relay: ready, sending X25519 public key");
            this.#socket.send(publicRaw);
            return;
          }
          throw new Error("Unexpected relay handshake text.");
        }
        const bytes = Buffer.from(data);
        if (!this.#secret || bytes.length !== 32) throw new Error("Invalid relay host key.");
        const derived = deriveRelayKeys("client", this.connectionId, this.#secret, bytes);
        this.#secret.fill(0);
        this.#secret = null;
        this.#keys = derived;
        this.binding = derived.binding;
        this.#selected = true;
        this.#lastReceived = Date.now();
        clearTimeout(this.#deadline);
        this.#heartbeat = setInterval(() => this.#tick(), KEEPALIVE_MS);
        this.#heartbeat.unref?.();
        this.debug("relay: encrypted channel established");
        this.#connectResolve?.(derived.binding);
        this.#connectResolve = null;
        this.#connectReject = null;
        return;
      }
      if (typeof data === "string") throw new Error("Unexpected clear-text relay data.");
      const bytes = Buffer.from(data);
      if (bytes.length > FRAME_LIMIT) throw new Error("Relay record exceeds the limit.");
      const record = this.#keys.rx.decrypt(bytes);
      this.#lastReceived = Date.now();
      this.#handleRecord(record);
    } catch (error) {
      this.#fail(error);
    }
  }

  #handleRecord(record) {
    const header = record[0];
    if (header === undefined) throw new Error("Empty relay record.");
    if (header === PING || header === PONG) {
      if (record.length !== 1) throw new Error("Invalid relay keepalive.");
      if (header === PING) this.#writeRecord(Buffer.from([PONG]));
      return;
    }
    if (header === ACK) {
      if (record.length !== 5) throw new Error("Invalid relay acknowledgement.");
      const bytes = record.readUInt32BE(1);
      if (bytes < ACK_BYTES || bytes > this.#outstanding) {
        throw new Error("Invalid relay acknowledgement count.");
      }
      this.#outstanding -= bytes;
      this.#wakeAckWaiters();
      return;
    }
    const index = header & 127;
    const channel = CHANNELS[index];
    if (!channel) throw new Error("Unknown relay channel.");
    const decoder = this.#decoders[index];
    const payload = record.subarray(1);
    const decoded = decoder.push(header & TEXT ? new TextDecoder("utf-8", { fatal: true }).decode(payload) : payload);
    this.#unacknowledged += record.length;
    if (this.#unacknowledged >= ACK_BYTES) {
      const ack = Buffer.alloc(5);
      ack[0] = ACK;
      ack.writeUInt32BE(this.#unacknowledged, 1);
      this.#writeRecord(ack);
      this.#unacknowledged = 0;
    }
    if (decoded !== undefined) this.onData?.(channel, decoded);
  }

  #tick() {
    if (!this.open) return;
    const silence = Date.now() - this.#lastReceived;
    if (silence >= KEEPALIVE_MS * 2) {
      this.#fail(new Error("Relay keepalive timed out."));
    } else if (silence >= KEEPALIVE_MS) {
      try {
        this.#writeRecord(Buffer.from([PING]));
      } catch (error) {
        this.#fail(error);
      }
    }
  }

  #writeRecord(record) {
    if (!this.#keys || !this.open) throw new Error("Relay channel is not open.");
    const sealed = this.#keys.tx.encrypt(record);
    this.#socket.send(sealed);
  }

  #wakeAckWaiters() {
    if (!this.#drain) return;
    const drain = this.#drain;
    this.#drain = null;
    clearTimeout(drain.timer);
    drain.resolve();
  }

  #waitForAck() {
    if (!this.#drain) {
      let release = () => {};
      const promise = new Promise((resolve) => {
        release = resolve;
      });
      const timer = setTimeout(() => this.#fail(new Error("Relay acknowledgement timed out.")), 60_000);
      timer.unref?.();
      this.#drain = { promise, resolve: release, timer };
    }
    return this.#drain.promise;
  }

  send(channel, data) {
    const index = CHANNELS.indexOf(channel);
    if (index < 0) return Promise.reject(new Error("Unknown relay channel."));
    const previous = this.#queues.get(channel) ?? Promise.resolve();
    const sent = previous.then(async () => {
      if (!this.open) throw new Error("Relay channel is not open.");
      const frames = encodePayload(data, MAX_FRAME_PAYLOAD);
      for (const frame of frames) {
        const isText = typeof frame === "string";
        const payload = Buffer.from(frame);
        const record = Buffer.alloc(payload.length + 1);
        record[0] = index | (isText ? TEXT : 0);
        payload.copy(record, 1);
        while (this.open && this.#outstanding + record.length > WINDOW_BYTES) {
          await this.#waitForAck();
        }
        if (!this.open) throw new Error("Relay channel closed while sending.");
        this.#writeRecord(record);
        this.#outstanding += record.length;
      }
    });
    this.#queues.set(channel, sent.catch(() => undefined));
    return sent.catch((error) => {
      this.#fail(error);
      throw error;
    });
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#deadline);
    clearInterval(this.#heartbeat);
    for (const decoder of this.#decoders) decoder.reset();
    this.#wakeAckWaiters();
    try {
      this.#socket?.close();
    } catch {
      // ignore
    }
    this.#secret?.fill(0);
    this.#keys?.tx.wipe();
    this.#keys?.rx.wipe();
    this.#keys = null;
  }

  #fail(error) {
    if (this.#closed) return;
    const reason = error instanceof Error ? error : new Error(String(error));
    this.#connectReject?.(reason);
    this.#connectResolve = null;
    this.#connectReject = null;
    this.#wakeAckWaiters();
    const callback = this.onClose;
    this.close();
    callback?.(reason);
  }
}

export function authenticationTranscript({
  hostId,
  sessionId,
  ticket,
  clientPublicKey,
  clientNonce,
  hostNonce = "",
  clientFingerprint,
  hostFingerprint,
}) {
  return JSON.stringify([
    "openbot-team-v2-auth",
    hostId,
    sessionId,
    ticket,
    clientPublicKey,
    clientNonce,
    hostNonce,
    clientFingerprint,
    hostFingerprint,
  ]);
}

// Team API v2 over a connected relay.
export class TeamSession {
  #authenticated = false;
  #pending = new Map();
  #hostNonce = null;
  #authPromise = null;
  #authResolve = null;
  #authReject = null;
  #closed = false;
  #snapshot = null;
  #snapshotWaiters = [];
  #lastEventSequence = 0;
  #uploads = new Map();

  constructor({
    relay,
    hostId,
    sessionId,
    ticket,
    hostPublicKey,
    identity,
    clientNonce = base64url(randomBytes(32)),
    capabilityMarker = "long-capability-lists-v1",
    capabilities = null,
    absent = null,
    debug = () => {},
    onClosed = null,
  }) {
    this.relay = relay;
    this.hostId = hostId;
    this.sessionId = sessionId;
    this.ticket = ticket;
    this.hostPublicKey = hostPublicKey;
    this.identity = identity;
    this.clientNonce = clientNonce;
    this.capabilityMarker = capabilityMarker;
    this.capabilities =
      Array.isArray(capabilities) && capabilities.length > 0 ? [...capabilities] : [capabilityMarker];
    this.absent = Array.isArray(absent) ? [...absent] : null;
    this.debug = debug;
    this.t = defaultTranslator();
    this.onClosed = onClosed;
    this.binding = null;
    this.compatibility = null;
    this.events = [];
    this.snapshot = null;
    relay.onData = (channel, data) => this.#onData(channel, data);
    relay.onClose = (error) => this.#onClose(error);
  }

  authenticate() {
    if (this.#authPromise) return this.#authPromise;
    this.#authPromise = new Promise((resolve, reject) => {
      this.#authResolve = resolve;
      this.#authReject = reject;
      this.#sendAuthInit().catch((error) => this.#fail(error));
    });
    return this.#authPromise;
  }

  async #sendAuthInit() {
    this.binding = this.relay.binding;
    const transcript = authenticationTranscript({
      hostId: this.hostId,
      sessionId: this.sessionId,
      ticket: this.ticket,
      clientPublicKey: this.identity.publicKeyPem,
      clientNonce: this.clientNonce,
      clientFingerprint: this.binding.clientFingerprint,
      hostFingerprint: this.binding.hostFingerprint,
    });
    const signature = signEd25519(this.identity.privateKey, transcript);
    const frame = {
      version: 2,
      type: "auth-init",
      ticket: this.ticket,
      clientPublicKey: this.identity.publicKeyPem,
      clientNonce: this.clientNonce,
      signature: base64url(signature),
    };
    this.debug("team: sending auth-init");
    await this.relay.send("rpc", JSON.stringify(frame));
  }

  #onData(channel, data) {
    if (this.#closed) return;
    if (channel === "files") {
      this.#onFileData(data);
      return;
    }
    if (channel === "rpc") {
      if (typeof data !== "string") return this.#fail(new Error("Team RPC data is not text."));
      let frame;
      try {
        frame = JSON.parse(data);
      } catch {
        return this.#fail(new Error("Invalid Team RPC JSON."));
      }
      this.#onRpcFrame(frame);
      return;
    }
    if (channel === "events") {
      if (typeof data !== "string") return;
      this.events.push(data);
      if (this.events.length > 200) this.events.splice(0, this.events.length - 200);
      let frame;
      try {
        frame = JSON.parse(data);
      } catch {
        return;
      }
      if (frame.type === "event-reset" && Number.isSafeInteger(frame.nextSequence)) {
        this.#lastEventSequence = frame.nextSequence - 1;
        return;
      }
      if (frame.type !== "event" || !Number.isSafeInteger(frame.sequence)) return;
      this.#lastEventSequence = frame.sequence;
      this.#handleEventPayload(frame.payload);
      this.relay
        .send("events", JSON.stringify({ version: 2, type: "event-ack", throughSequence: frame.sequence }))
        .catch(() => {});
    }
  }

  #onFileData(data) {
    if (typeof data !== "string") return;
    let frame;
    try {
      frame = JSON.parse(data);
    } catch {
      return;
    }
    if (!frame || frame.version !== 2 || typeof frame.transferId !== "string") return;
    const upload = this.#uploads.get(frame.transferId);
    if (!upload) return;
    if (frame.type === "file-ack" && Number.isSafeInteger(frame.receivedThrough)) {
      upload.ack(frame.receivedThrough);
    } else if (frame.type === "file-cancel") {
      upload.cancel(typeof frame.reason === "string" ? frame.reason : "cancelled");
    }
  }

  #handleEventPayload(payload) {
    if (!payload || typeof payload !== "object") return;
    if (payload.type !== "runtime-snapshot" || !payload.snapshot || typeof payload.snapshot !== "object") return;
    this.snapshot = payload.snapshot;
    const waiters = this.#snapshotWaiters;
    this.#snapshotWaiters = [];
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      if (waiter.retry) clearTimeout(waiter.retry);
      waiter.resolve(payload.snapshot);
    }
  }

  requestRuntimeSnapshot(timeoutMs = 8_000) {
    if (this.#closed) return Promise.reject(new Error("The team session is closed."));
    if (!this.#authenticated) return Promise.reject(new Error("The team session is not authenticated."));
    const frame = {
      version: 2,
      type: "event-control",
      control: { type: "runtime-snapshot-request" },
    };
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null, retry: null };
      const sendControl = () =>
        this.relay.send("events", JSON.stringify(frame)).catch((error) => {
          this.#discardSnapshotWaiter(waiter);
          reject(error);
        });
      waiter.timer = setTimeout(() => {
        this.#discardSnapshotWaiter(waiter);
        reject(new Error("The host did not send a runtime snapshot in time."));
      }, timeoutMs);
      // The host can drop the first control while its local events socket is
      // still connecting. The first snapshot usually comes automatically after
      // that socket opens; a second request covers the remaining cases.
      waiter.retry = setTimeout(() => {
        waiter.retry = null;
        if (this.#snapshotWaiters.includes(waiter)) sendControl();
      }, Math.min(1_500, Math.floor(timeoutMs / 2)));
      this.#snapshotWaiters.push(waiter);
      sendControl();
    });
  }

  #discardSnapshotWaiter(waiter) {
    clearTimeout(waiter.timer);
    if (waiter.retry) clearTimeout(waiter.retry);
    waiter.retry = null;
    this.#snapshotWaiters = this.#snapshotWaiters.filter((item) => item !== waiter);
  }

  #onRpcFrame(frame) {
    if (frame.version !== 2 || typeof frame.type !== "string") {
      this.#fail(new Error("Invalid Team RPC frame."));
      return;
    }
    if (frame.type === "auth-ready") {
      this.#handleAuthReady(frame).catch((error) => this.#fail(error));
      return;
    }
    if (frame.type === "auth-confirmed") {
      this.#handleAuthConfirmed(frame);
      return;
    }
    if (frame.type === "response") {
      const pending = this.#pending.get(frame.requestId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.#pending.delete(frame.requestId);
      if (frame.error) {
        const error = new Error(frame.error.message || "The host refused the request.");
        error.code = frame.error.code;
        error.status = frame.error.status;
        pending.reject(error);
      } else if (!frame.result || typeof frame.result.status !== "number") {
        pending.reject(new Error("The host returned an invalid HTTP response."));
      } else {
        pending.resolve({
          status: frame.result.status,
          body: frame.result.body,
          revision: frame.result.revision,
        });
      }
    }
  }

  async #handleAuthReady(frame) {
    if (frame.clientNonce !== this.clientNonce || typeof frame.hostNonce !== "string") {
      throw new Error("Host authentication nonce mismatch.");
    }
    const transcript = authenticationTranscript({
      hostId: this.hostId,
      sessionId: this.sessionId,
      ticket: this.ticket,
      clientPublicKey: this.identity.publicKeyPem,
      clientNonce: this.clientNonce,
      hostNonce: frame.hostNonce,
      clientFingerprint: this.binding.clientFingerprint,
      hostFingerprint: this.binding.hostFingerprint,
    });
    if (!verifyEd25519(this.hostPublicKey, transcript, fromBase64url(frame.signature))) {
      throw new Error("Host signature verification failed.");
    }
    this.#hostNonce = frame.hostNonce;
    this.hostKeyVerified = true;
    const complete = {
      version: 2,
      type: "auth-complete",
      clientNonce: this.clientNonce,
      hostNonce: frame.hostNonce,
      compatibilityRequest: {
        capabilities: this.capabilities,
        ...(this.absent ? { absent: this.absent } : {}),
      },
    };
    this.debug("team: host key verified, sending auth-complete");
    await this.relay.send("rpc", JSON.stringify(complete));
  }

  #handleAuthConfirmed(frame) {
    if (
      frame.clientNonce !== this.clientNonce ||
      frame.hostNonce !== this.#hostNonce ||
      this.#authenticated
    ) {
      this.#fail(new Error("Host authentication confirmation mismatch."));
      return;
    }
    this.#authenticated = true;
    this.compatibility = frame.compatibility ?? null;
    this.debug("team: authenticated");
    this.#authResolve?.();
    this.#authResolve = null;
    this.#authReject = null;
  }

  request(method, path, body = null, timeoutMs = 30_000, { bodyTransferId, contentType } = {}) {
    if (!this.#authenticated) return Promise.reject(new Error("The team session is not authenticated."));
    const requestId = `poc-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(requestId);
        reject(new Error(`Request timed out: ${method} ${path}`));
      }, timeoutMs);
      this.#pending.set(requestId, { resolve, reject, timer });
      const payload = {
        method,
        path,
        body: bodyTransferId ? null : body,
        capabilities: this.capabilities,
        ...(this.absent ? { absent: this.absent } : {}),
        ...(bodyTransferId ? { bodyTransferId } : {}),
        ...(contentType ? { contentType } : {}),
      };
      const frame = {
        version: 2,
        type: "request",
        requestId,
        operation: "http.request",
        payload,
      };
      this.relay.send("rpc", JSON.stringify(frame)).catch((error) => {
        const pending = this.#pending.get(requestId);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.#pending.delete(requestId);
        pending.reject(error);
      });
    });
  }

  /**
   * Send a file to the host over the "files" channel using the v2 file
   * transfer protocol. Resolves when the host confirmed every byte.
   */
  async uploadFile({ name = "upload", mimeType = "application/octet-stream", bytes, timeoutMs = 60_000 }) {
    if (!this.#authenticated) throw new Error("The team session is not authenticated.");
    if (this.#closed) throw new Error("The team session is closed.");
    const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    if (buffer.length > 100 * 1024 * 1024) throw new Error("The attachment is too large.");
    const transferId = randomUUID();
    const sha256 = createHash("sha256").update(buffer).digest("hex");
    const state = { receivedThrough: -1, failure: null, waiter: null, timer: null };
    const settle = () => {
      const waiter = state.waiter;
      if (!waiter) return;
      state.waiter = null;
      clearTimeout(waiter.timer);
      waiter.resolve();
    };
    const fail = (error) => {
      if (!state.failure) state.failure = error;
      settle();
    };
    const arm = () => {
      clearTimeout(state.timer);
      state.timer = setTimeout(() => fail(new Error(`File transfer timed out: ${name}`)), timeoutMs);
      state.timer.unref?.();
    };
    const waitFor = (predicate) => {
      if (state.failure) return Promise.reject(state.failure);
      if (predicate()) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (state.waiter) state.waiter = null;
          reject(new Error(`File transfer timed out: ${name}`));
        }, timeoutMs);
        timer.unref?.();
        state.waiter = {
          timer,
          resolve: () => {
            clearTimeout(timer);
            if (state.failure) reject(state.failure);
            else resolve();
          },
        };
      });
    };
    const upload = {
      ack(receivedThrough) {
        if (receivedThrough > state.receivedThrough) {
          state.receivedThrough = receivedThrough;
          arm();
          settle();
        }
      },
      cancel(reason) {
        fail(new Error(`File transfer cancelled: ${reason}`));
      },
    };
    this.#uploads.set(transferId, upload);
    arm();
    try {
      await this.relay.send(
        "files",
        JSON.stringify({
          version: 2,
          type: "file-open",
          transferId,
          name,
          mimeType,
          size: buffer.length,
          sha256,
        }),
      );
      // Wait for the host to accept the transfer (ack with receivedThrough 0).
      while (state.receivedThrough < 0) await waitFor(() => state.receivedThrough >= 0);

      const transferBytes = Buffer.from(transferId, "utf8");
      const chunkBytes = 60 * 1024;
      for (let offset = 0; offset < buffer.length; offset += chunkBytes) {
        const chunk = buffer.subarray(offset, Math.min(buffer.length, offset + chunkBytes));
        const frame = Buffer.alloc(10 + transferBytes.length + chunk.length);
        frame[0] = 2;
        frame[1] = transferBytes.length;
        transferBytes.copy(frame, 2);
        frame.writeBigUInt64BE(BigInt(offset), 2 + transferBytes.length);
        chunk.copy(frame, 10 + transferBytes.length);
        await this.relay.send("files", frame);
      }
      while (state.receivedThrough < buffer.length) await waitFor(() => state.receivedThrough >= buffer.length);
      await this.relay.send("files", JSON.stringify({ version: 2, type: "file-complete", transferId }));
      return transferId;
    } finally {
      clearTimeout(state.timer);
      this.#uploads.delete(transferId);
    }
  }

  #fail(error) {
    if (this.#closed) return;
    const reason = error instanceof Error ? error : new Error(String(error));
    this.#authReject?.(reason);
    this.#authResolve = null;
    this.#authReject = null;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(reason);
    }
    this.#pending.clear();
    for (const upload of this.#uploads.values()) upload.cancel("connection closed");
    this.#uploads.clear();
    for (const waiter of this.#snapshotWaiters) {
      clearTimeout(waiter.timer);
      if (waiter.retry) clearTimeout(waiter.retry);
      waiter.reject(reason);
    }
    this.#snapshotWaiters = [];
    this.#closeLocal();
  }

  #onClose(error) {
    if (this.#closed) return;
    const reason = error ?? new Error("Relay closed.");
    this.#fail(reason);
    try {
      this.onClosed?.(reason);
    } catch {
      // Listener errors must not break the teardown.
    }
  }

  #closeLocal() {
    this.#closed = true;
  }

  close() {
    this.#closeLocal();
    this.relay.close();
  }
}
