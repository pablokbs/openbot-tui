// OpenBot account login, remote server directory and persisted client identity.
// Secrets live only in files with mode 0600; nothing here prints a token or key.
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import {
  createEd25519Identity,
  exportEd25519PrivateKey,
  loadEd25519Identity,
} from "./transport.mjs";
import { configDirectory } from "../config.mjs";

export function accountApiUrl(env = process.env) {
  return (env.OPENBOT_ACCOUNT_API_URL ?? "https://api.openbot.run").replace(/\/+$/u, "");
}

export function remotePaths({ env = process.env, platform = process.platform } = {}) {
  const directory = join(configDirectory(env, platform), "terminal");
  return {
    authFile: env.OPENBOT_TERMINAL_ACCOUNT_FILE || join(directory, "remote-auth.json"),
    identityFile: env.OPENBOT_TERMINAL_IDENTITY_FILE || join(directory, "remote-identity.json"),
  };
}

async function readJson(file, fallback = {}) {
  try {
    const text = await readFile(file, "utf8");
    if (!text.trim()) return fallback;
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : fallback;
  } catch (error) {
    if (error?.code === "ENOENT") return fallback;
    if (error instanceof SyntaxError) throw new Error(`El archivo ${file} no tiene JSON válido.`);
    throw error;
  }
}

async function writePrivateJson(file, value) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await chmod(file, 0o600);
}

export async function readAccount(options = {}) {
  const { authFile } = remotePaths(options);
  return readJson(authFile);
}

export async function writeAccount(value, options = {}) {
  const { authFile } = remotePaths(options);
  await writePrivateJson(authFile, value);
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

export async function accountFetch(
  path,
  { token, method = "GET", body, idempotencyKey, env = process.env, fetchImpl = globalThis.fetch } = {},
) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const baseUrl = accountApiUrl(env);
  let response;
  try {
    response = await fetchImpl(new URL(path, baseUrl), {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    const detail = error?.cause?.code ?? error?.name ?? "network error";
    const failure = new Error(`No se pudo conectar con ${baseUrl} (${detail}).`);
    failure.code = "unreachable";
    throw failure;
  }
  const raw = await response.text();
  let value = null;
  if (raw) {
    try {
      value = JSON.parse(raw);
    } catch {
      // Keep raw text for the error message.
    }
  }
  if (!response.ok) {
    const failure = new Error(describeApiError(response.status, value, raw));
    failure.status = response.status;
    failure.code = typeof value?.error?.code === "string" ? value.error.code : "account_error";
    throw failure;
  }
  return value;
}

export async function requireAccountToken(options = {}) {
  const { env = process.env } = options;
  if (env.OPENBOT_ACCOUNT_TOKEN) return env.OPENBOT_ACCOUNT_TOKEN;
  const state = await readAccount(options);
  if (typeof state.sessionToken !== "string" || !state.sessionToken) {
    throw new Error("No hay sesión de cuenta. Ejecutá: openbot-terminal login <email> y luego verify <código>.");
  }
  return state.sessionToken;
}

export async function listRemoteHosts(options = {}) {
  const token = await requireAccountToken(options);
  const listing = await accountFetch("/v2/remote/hosts/", { ...options, token });
  return Array.isArray(listing?.hosts) ? listing.hosts : [];
}

export async function commandLogin(args, log = console.log, { env = process.env, platform = process.platform, fetchImpl } = {}) {
  const email = args[0]?.trim().toLowerCase();
  if (!email || !email.includes("@")) throw new Error("Uso: login <email>");
  const options = { env, platform, fetchImpl };
  const challenge = await accountFetch("/v1/auth/email/start", {
    ...options,
    method: "POST",
    body: { email },
    idempotencyKey: randomUUID(),
  });
  if (!challenge || typeof challenge.challengeId !== "string") {
    throw new Error("El servicio de cuentas devolvió un desafío inválido.");
  }
  const previous = await readAccount(options);
  await writeAccount(
    {
      ...previous,
      apiUrl: accountApiUrl(env),
      email,
      challengeId: challenge.challengeId,
      expiresAt: challenge.expiresAt,
      resendAt: challenge.resendAt,
      sessionToken: undefined,
      user: undefined,
    },
    options,
  );
  const expires = challenge.expiresAt ? new Date(challenge.expiresAt).toLocaleTimeString() : "?";
  log(`Código enviado a ${email}. Vence a las ${expires}.`);
  if (challenge.developmentCode) log(`Código de desarrollo: ${challenge.developmentCode}`);
  log("Luego ejecutá: openbot-terminal verify <código>");
}

export async function commandVerify(args, log = console.log, { env = process.env, platform = process.platform, fetchImpl } = {}) {
  const code = args[0]?.trim();
  if (!code) throw new Error("Uso: verify <código>");
  const options = { env, platform, fetchImpl };
  const state = await readAccount(options);
  if (!state.challengeId) throw new Error("No hay un código pendiente. Ejecutá openbot-terminal login <email>.");
  if (typeof state.expiresAt === "number" && state.expiresAt <= Date.now()) {
    throw new Error("El código venció. Ejecutá openbot-terminal login <email> de nuevo.");
  }
  const session = await accountFetch("/v1/auth/email/verify", {
    ...options,
    method: "POST",
    body: { challengeId: state.challengeId, code },
  });
  if (!session || typeof session.sessionToken !== "string") {
    throw new Error("El servicio de cuentas no devolvió una sesión.");
  }
  await writeAccount(
    {
      apiUrl: accountApiUrl(env),
      email: state.email,
      sessionToken: session.sessionToken,
      user: session.user
        ? { id: session.user.id, email: session.user.email, name: session.user.name }
        : undefined,
    },
    options,
  );
  const label = session.user?.email ?? session.user?.name ?? state.email ?? "cuenta";
  log(`Sesión iniciada como ${label}.`);
}

export function selectRemoteHost(hosts, wanted) {
  const usable = hosts.filter(
    (host) =>
      host &&
      typeof host.hostId === "string" &&
      typeof host.name === "string" &&
      typeof host.devicePublicKey === "string" &&
      host.devicePublicKey.length > 0,
  );
  if (wanted) {
    const needle = String(wanted).toLowerCase();
    const exact = usable.find((host) => host.hostId === wanted || host.name.toLowerCase() === needle);
    if (exact) return exact;
    const partial = usable.filter((host) => host.name.toLowerCase().includes(needle));
    if (partial.length === 1) return partial[0];
    if (partial.length > 1) {
      throw new Error(`El nombre "${wanted}" coincide con varios servidores: ${partial.map((host) => host.name).join(", ")}`);
    }
    throw new Error(`No se encontró el servidor "${wanted}".`);
  }
  if (usable.length === 1) return usable[0];
  if (usable.length === 0) throw new Error("La cuenta no tiene servidores remotos con clave pública.");
  throw new Error(`La cuenta tiene ${usable.length} servidores. Elegí uno con --server <nombre|id>.`);
}

export async function commandServers(args, log = console.log, options = {}) {
  const hosts = await listRemoteHosts(options);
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

export async function readOrCreateRemoteIdentity(options = {}) {
  const { identityFile } = remotePaths(options);
  const state = await readJson(identityFile, null);
  if (state?.privateKeyPem) {
    try {
      return loadEd25519Identity(state.privateKeyPem);
    } catch {
      throw new Error(`La identidad remota en ${identityFile} no es válida.`);
    }
  }
  if (state !== null) throw new Error(`La identidad remota en ${identityFile} no tiene una clave privada.`);
  const identity = createEd25519Identity();
  await writePrivateJson(identityFile, { privateKeyPem: exportEd25519PrivateKey(identity) });
  return identity;
}
