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
import { createTranslator, defaultTranslator, localeFromEnv } from "../i18n.mjs";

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

function translatorFor(options = {}) {
  return options.t ?? createTranslator(localeFromEnv(options.env ?? process.env));
}

async function readJson(file, fallback = {}, t = defaultTranslator()) {
  try {
    const text = await readFile(file, "utf8");
    if (!text.trim()) return fallback;
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : fallback;
  } catch (error) {
    if (error?.code === "ENOENT") return fallback;
    if (error instanceof SyntaxError) throw new Error(t("account.invalidJson", { file }));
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
  return readJson(authFile, {}, translatorFor(options));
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
  { token, method = "GET", body, idempotencyKey, env = process.env, fetchImpl = globalThis.fetch, t: providedT } = {},
) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const baseUrl = accountApiUrl(env);
  const t = providedT ?? translatorFor({ env });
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
    const failure = new Error(t("account.unreachable", { url: baseUrl, detail }));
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
    throw new Error(translatorFor(options)("account.notSignedIn"));
  }
  return state.sessionToken;
}

export async function listRemoteHosts(options = {}) {
  const token = await requireAccountToken(options);
  const listing = await accountFetch("/v2/remote/hosts/", { ...options, token });
  return Array.isArray(listing?.hosts) ? listing.hosts : [];
}

export async function commandLogin(args, log = console.log, options = {}) {
  const { env = process.env, platform = process.platform, fetchImpl } = options;
  const t = translatorFor(options);
  const email = args[0]?.trim().toLowerCase();
  if (!email || !email.includes("@")) throw new Error(t("account.loginUsage"));
  const runOptions = { ...options, env, platform, fetchImpl };
  const challenge = await accountFetch("/v1/auth/email/start", {
    ...runOptions,
    method: "POST",
    body: { email },
    idempotencyKey: randomUUID(),
  });
  if (!challenge || typeof challenge.challengeId !== "string") {
    throw new Error(t("account.invalidChallenge"));
  }
  const previous = await readAccount(runOptions);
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
    runOptions,
  );
  const expires = challenge.expiresAt ? new Date(challenge.expiresAt).toLocaleTimeString() : "?";
  log(t("account.codeSent", { email, expires }));
  if (challenge.developmentCode) log(t("account.devCode", { code: challenge.developmentCode }));
  log(t("account.nextStep"));
}

export async function commandVerify(args, log = console.log, options = {}) {
  const { env = process.env, platform = process.platform, fetchImpl } = options;
  const t = translatorFor(options);
  const code = args[0]?.trim();
  if (!code) throw new Error(t("account.verifyUsage"));
  const runOptions = { ...options, env, platform, fetchImpl };
  const state = await readAccount(runOptions);
  if (!state.challengeId) throw new Error(t("account.noPendingCode"));
  if (typeof state.expiresAt === "number" && state.expiresAt <= Date.now()) {
    throw new Error(t("account.codeExpired"));
  }
  const session = await accountFetch("/v1/auth/email/verify", {
    ...runOptions,
    method: "POST",
    body: { challengeId: state.challengeId, code },
  });
  if (!session || typeof session.sessionToken !== "string") {
    throw new Error(t("account.noSession"));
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
    runOptions,
  );
  const label = session.user?.email ?? session.user?.name ?? state.email ?? t("common.account");
  log(t("account.signedIn", { label }));
}

export function selectRemoteHost(hosts, wanted, t = defaultTranslator()) {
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
      throw new Error(t("account.hostAmbiguous", { name: wanted, names: partial.map((host) => host.name).join(", ") }));
    }
    throw new Error(t("account.hostNotFound", { name: wanted }));
  }
  if (usable.length === 1) return usable[0];
  if (usable.length === 0) throw new Error(t("account.hostNeedsKey"));
  throw new Error(t("account.multipleHosts", { count: usable.length }));
}

export async function commandServers(args, log = console.log, options = {}) {
  const t = translatorFor(options);
  const hosts = await listRemoteHosts(options);
  if (hosts.length === 0) {
    log(t("account.noServers"));
    return;
  }
  for (const host of hosts) {
    const flags = [host.role, host.hosted ? t("account.hosted") : t("account.own")].filter(Boolean).join(", ");
    const key = host.devicePublicKey ? t("account.hasKey") : t("account.noKey");
    log(`${host.name}\t${host.hostId}\t${flags}\t${key}`);
  }
}

export async function readOrCreateRemoteIdentity(options = {}) {
  const { identityFile } = remotePaths(options);
  const t = translatorFor(options);
  const state = await readJson(identityFile, null, t);
  if (state?.privateKeyPem) {
    try {
      return loadEd25519Identity(state.privateKeyPem);
    } catch {
      throw new Error(t("account.invalidIdentity", { file: identityFile }));
    }
  }
  if (state !== null) throw new Error(t("account.identityNoKey", { file: identityFile }));
  const identity = createEd25519Identity();
  await writePrivateJson(identityFile, { privateKeyPem: exportEd25519PrivateKey(identity) });
  return identity;
}
