#!/usr/bin/env node
// Proof of concept: sign in to an OpenBot account and reach a remote server
// through Signal, team-relay-v1 and the Team API.
//
// Usage:
//   node poc/remote-poc.mjs login <email>
//   node poc/remote-poc.mjs verify <code>
//   node poc/remote-poc.mjs hosts
//   node poc/remote-poc.mjs probe [--host <name|id>] [--agent <name|id>] [--debug]
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import {
  createEd25519Identity,
  TeamRelayClient,
  TeamSession,
} from "../src/remote/transport.mjs";
export { requestRelayGrant } from "../src/remote/signal.mjs";
import { requestRelayGrant } from "../src/remote/signal.mjs";

function apiUrl() {
  return (process.env.OPENBOT_ACCOUNT_API_URL ?? "https://api.openbot.run").replace(/\/+$/u, "");
}

function authFile() {
  return (
    process.env.OPENBOT_TERMINAL_POC_AUTH ??
    join(homedir(), ".config", "openbot-terminal", "poc-auth.json")
  );
}

function debugFor(args) {
  if (!args.includes("--debug")) return () => {};
  return (message) => console.error(`[debug] ${message}`);
}

function option(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function readAuth() {
  try {
    return JSON.parse(await readFile(authFile(), "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return {};
    throw error;
  }
}

async function writeAuth(state) {
  const file = authFile();
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await chmod(file, 0o600);
}

function describeApiError(status, value, raw) {
  if (value && typeof value === "object") {
    const body = value.error;
    if (typeof body === "string") return `${status} ${body}`;
    if (body && typeof body === "object") {
      const code = typeof body.code === "string" ? `${body.code}: ` : "";
      return `${status} ${code}${typeof body.message === "string" ? body.message : "request failed"}`;
    }
    if (typeof value.message === "string") return `${status} ${value.message}`;
    if (typeof value.code === "string") return `${status} ${value.code}`;
  }
  const text = typeof raw === "string" ? raw.trim().slice(0, 300) : "";
  return `${status}${text ? ` ${text}` : ""}`;
}

async function accountFetch(path, { token, method = "GET", body, idempotencyKey } = {}) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  let response;
  const baseUrl = apiUrl();
  try {
    response = await fetch(new URL(path, baseUrl), {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    const detail = error?.cause?.code ?? error?.name ?? "network error";
    throw new Error(`No se pudo conectar con ${baseUrl} (${detail}).`);
  }
  const raw = await response.text();
  let value = null;
  if (raw) {
    try {
      value = JSON.parse(raw);
    } catch {
      // keep raw text for the error message
    }
  }
  if (!response.ok) throw new Error(describeApiError(response.status, value, raw));
  return value;
}

async function requireToken() {
  if (process.env.OPENBOT_ACCOUNT_TOKEN) return process.env.OPENBOT_ACCOUNT_TOKEN;
  const state = await readAuth();
  if (!state.sessionToken) throw new Error("No hay sesión. Ejecutá primero: login <email> y verify <code>.");
  return state.sessionToken;
}

function selectHost(hosts, wanted) {
  const usable = hosts.filter(
    (host) =>
      host &&
      typeof host.hostId === "string" &&
      typeof host.name === "string" &&
      typeof host.devicePublicKey === "string" &&
      host.devicePublicKey.length > 0,
  );
  if (wanted) {
    const needle = wanted.toLowerCase();
    const exact = usable.find((host) => host.hostId === wanted || host.name.toLowerCase() === needle);
    if (exact) return exact;
    const partial = usable.filter((host) => host.name.toLowerCase().includes(needle));
    if (partial.length === 1) return partial[0];
    if (partial.length > 1) {
      throw new Error(`El nombre "${wanted}" coincide con varios servidores: ${partial.map((h) => h.name).join(", ")}`);
    }
    throw new Error(`No se encontró el servidor "${wanted}".`);
  }
  if (usable.length === 1) return usable[0];
  if (usable.length === 0) throw new Error("La cuenta no tiene servidores remotos con clave pública.");
  throw new Error(`La cuenta tiene ${usable.length} servidores. Elegí uno con --host <nombre|id>.`);
}

export async function commandLogin(args, log = console.log) {
  const email = args[0]?.trim().toLowerCase();
  if (!email || !email.includes("@")) throw new Error("Uso: login <email>");
  const challenge = await accountFetch("/v1/auth/email/start", {
    method: "POST",
    body: { email },
    idempotencyKey: randomUUID(),
  });
  if (!challenge || typeof challenge.challengeId !== "string") {
    throw new Error("El servicio de cuentas devolvió un desafío inválido.");
  }
  const previous = await readAuth();
  await writeAuth({
    ...previous,
    apiUrl: apiUrl(),
    email,
    challengeId: challenge.challengeId,
    expiresAt: challenge.expiresAt,
    resendAt: challenge.resendAt,
    sessionToken: undefined,
    user: undefined,
  });
  const expires = new Date(challenge.expiresAt).toLocaleTimeString();
  log(`Código enviado a ${email}. Vence a las ${expires}.`);
  if (challenge.developmentCode) log(`Código de desarrollo: ${challenge.developmentCode}`);
  log("Luego ejecutá: verify <código>");
}

export async function commandVerify(args, log = console.log) {
  const code = args[0]?.trim();
  if (!code) throw new Error("Uso: verify <código>");
  const state = await readAuth();
  if (!state.challengeId) throw new Error("No hay un código pendiente. Ejecutá login <email>.");
  if (typeof state.expiresAt === "number" && state.expiresAt <= Date.now()) {
    throw new Error("El código venció. Ejecutá login <email> de nuevo.");
  }
  const session = await accountFetch("/v1/auth/email/verify", {
    method: "POST",
    body: { challengeId: state.challengeId, code },
  });
  if (!session || typeof session.sessionToken !== "string") {
    throw new Error("El servicio de cuentas no devolvió una sesión.");
  }
  await writeAuth({
    apiUrl: apiUrl(),
    email: state.email,
    sessionToken: session.sessionToken,
    user: session.user
      ? {
          id: session.user.id,
          email: session.user.email,
          name: session.user.name,
        }
      : undefined,
  });
  const label = session.user?.email ?? session.user?.name ?? state.email ?? "cuenta";
  log(`Sesión iniciada como ${label}.`);
}

export async function commandHosts(args, log = console.log) {
  const token = await requireToken();
  const listing = await accountFetch("/v2/remote/hosts/", { token });
  const hosts = Array.isArray(listing?.hosts) ? listing.hosts : [];
  if (hosts.length === 0) {
    log("La cuenta no tiene servidores remotos.");
    return;
  }
  for (const host of hosts) {
    const flags = [host.role, host.hosted ? "alojado" : "propio"].filter(Boolean).join(", ");
    const key = host.devicePublicKey ? "clave pública sí" : "sin clave pública";
    log(`${host.name}\t${host.hostId}\t${flags}\t${key}`);
  }
}

function shorten(text, maximum = 120) {
  const flat = String(text ?? "").replace(/\s+/gu, " ").trim();
  return flat.length > maximum ? `${flat.slice(0, maximum - 1)}…` : flat;
}

function selectAgent(agents, wanted) {
  const usable = agents.filter((agent) => agent && typeof agent.id === "string" && typeof agent.name === "string");
  if (wanted) {
    const needle = wanted.toLowerCase();
    const exact = usable.find((agent) => agent.id === wanted || agent.name.toLowerCase() === needle);
    if (exact) return exact;
    const partial = usable.filter((agent) => agent.name.toLowerCase().includes(needle));
    if (partial.length === 1) return partial[0];
    if (partial.length > 1) {
      throw new Error(`El agente "${wanted}" coincide con varios: ${partial.map((a) => a.name).join(", ")}`);
    }
    throw new Error(`No se encontró el agente "${wanted}".`);
  }
  return usable.find((agent) => !agent.hiddenAt) ?? usable[0] ?? null;
}

export async function commandProbe(args, log = console.log) {
  const debug = debugFor(args);
  const token = await requireToken();
  const listing = await accountFetch("/v2/remote/hosts/", { token });
  const host = selectHost(Array.isArray(listing?.hosts) ? listing.hosts : [], option(args, "--host"));
  log(`Servidor: ${host.name} (${host.hostId})`);

  const identity = createEd25519Identity();
  const started = await accountFetch("/v2/remote/sessions/", {
    token,
    method: "POST",
    body: { hostId: host.hostId, clientPublicKey: identity.publicKeyPem },
  });
  const sessionId = started?.sessionId;
  if (typeof sessionId !== "string") throw new Error("El directorio no devolvió una sesión.");
  let signalTicket = started.sessionTicket;
  if (!signalTicket) {
    signalTicket = await accountFetch(`/v2/remote/sessions/${encodeURIComponent(sessionId)}/ticket`, {
      token,
      method: "POST",
      body: { clientPublicKey: identity.publicKeyPem },
    });
  }
  if (
    !signalTicket ||
    typeof signalTicket.ticket !== "string" ||
    typeof signalTicket.signalUrl !== "string"
  ) {
    throw new Error("El directorio no devolvió un ticket de Signal.");
  }
  log("Sesión remota creada. Conectando por Signal…");

  let signalSocket = null;
  let relay = null;
  let session = null;
  try {
    const grant = await requestRelayGrant({
      signalUrl: signalTicket.signalUrl,
      ticket: signalTicket.ticket,
      debug,
    });
    signalSocket = grant.socket;
    relay = new TeamRelayClient({
      signalUrl: signalTicket.signalUrl,
      connectionId: grant.connectionId,
      grant: grant.grant,
      debug,
    });
    session = new TeamSession({
      relay,
      hostId: host.hostId,
      sessionId,
      ticket: signalTicket.ticket,
      hostPublicKey: host.devicePublicKey,
      identity,
      debug,
    });
    const binding = await relay.connect();
    await session.authenticate();
    log(`Relay cifrado: OK (${binding.remoteFingerprint.slice(0, 28)}…)`);
    log(`Autenticación Team API: OK${session.hostKeyVerified ? " (firma del servidor verificada)" : ""}`);

    const compatibility = await session.request("GET", "/v1/compatibility");
    const compatibilityBody = compatibility.body ?? {};
    log(
      `Compatibilidad: HTTP ${compatibility.status}, app ${compatibilityBody.appVersion ?? "?"}` +
        (compatibilityBody.protocol
          ? `, protocolo ${compatibilityBody.protocol.minimum}–${compatibilityBody.protocol.maximum}`
          : ""),
    );

    const agentsResponse = await session.request("GET", "/v1/agents");
    if (agentsResponse.status !== 200 || !Array.isArray(agentsResponse.body)) {
      throw new Error(`GET /v1/agents devolvió HTTP ${agentsResponse.status}.`);
    }
    const agents = agentsResponse.body;
    log(`Agentes visibles: ${agents.length}`);
    for (const agent of agents.slice(0, 10)) {
      log(`  - ${agent.name}${agent.title ? ` — ${agent.title}` : ""} (${agent.id})`);
    }

    const agent = selectAgent(agents, option(args, "--agent"));
    if (!agent) {
      log("No hay agentes para leer una conversación.");
      return;
    }
    const page = await session.request(
      "GET",
      `/v1/agents/${encodeURIComponent(agent.id)}/conversation-page?limit=5`,
    );
    if (page.status !== 200 || !page.body || !Array.isArray(page.body.messages)) {
      throw new Error(`La conversación devolvió HTTP ${page.status}.`);
    }
    const messages = page.body.messages;
    log(`Conversación de ${agent.name}: revisión ${page.body.revision ?? "?"}, ${messages.length} mensajes recientes`);
    for (const message of messages.slice(-5)) {
      log(`  [${message.author ?? message.source ?? "?"}] ${shorten(message.text, 140)}`);
    }
    log("Prueba de concepto completada.");
  } finally {
    debug("cleanup: closing session");
    session?.close();
    try {
      signalSocket?.close();
    } catch {
      // ignore
    }
    try {
      await accountFetch(`/v2/remote/sessions/${encodeURIComponent(sessionId)}/end`, {
        token,
        method: "POST",
      });
    } catch (error) {
      debug(`cleanup: end session failed: ${error.message}`);
    }
  }
}

export async function run(argv, log = console.log) {
  const [command, ...args] = argv;
  if (command === "login") return commandLogin(args, log);
  if (command === "verify") return commandVerify(args, log);
  if (command === "hosts") return commandHosts(args, log);
  if (command === "probe") return commandProbe(args, log);
  log(`Uso:
  node poc/remote-poc.mjs login <email>
  node poc/remote-poc.mjs verify <code>
  node poc/remote-poc.mjs hosts
  node poc/remote-poc.mjs probe [--host <nombre|id>] [--agent <nombre|id>] [--debug]`);
  if (command) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}
