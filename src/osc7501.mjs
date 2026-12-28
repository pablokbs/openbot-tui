// OSC 7501, the Program Status Protocol (revision 0.4).
// Specification: https://www.superlogical.com/rex/docs/build/program-status
//
// This module is deliberately dependency free. It encodes reports and keeps
// only the last serialized body for each record so the terminal is not spammed
// with identical frames on every poll.

export const OSC_INTRO = "\x1b]7501;";
export const ST = "\x1b\\";
export const BEL = "\x07";

export const STATES = Object.freeze(["idle", "working", "done", "blocked", "error"]);
export const KINDS = Object.freeze(["permission", "question", "auth"]);

const STATE_SET = new Set([...STATES, "clear"]);
const KIND_SET = new Set(KINDS);
const KEY_PATTERN = /^[a-z]{1,16}$/;
const VALUE_PATTERN = /^[A-Za-z0-9_.,+/=-]*$/;
const APP_PATTERN = /^[A-Za-z0-9_.+-]{1,32}$/;
const SEGMENT_PATTERN = /^[A-Za-z0-9_.+-]{1,32}$/;
const MAX_REPORT_BYTES = 4096;
const MAX_MSG_DECODED = 2048;
const MAX_MSG_ENCODED = 2732;
const MAX_TITLE_DECODED = 192;
const MAX_TITLE_ENCODED = 256;

/** Remove control characters (C0, DEL, C1), collapse whitespace and trim. */
export function singleLine(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Cut a UTF-8 string to at most `maxBytes` without splitting a code point. */
export function truncateUtf8(text, maxBytes) {
  const buffer = Buffer.from(text, "utf8");
  if (buffer.length <= maxBytes) return text;
  let end = maxBytes;
  // Step back over UTF-8 continuation bytes (10xxxxxx).
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return buffer.subarray(0, end).toString("utf8");
}

/**
 * Encode free text (`msg`, `title`) as standard base64 of clean UTF-8.
 * Returns null when the text is empty or has only control characters.
 */
export function encodeText(value, maxDecoded, maxEncoded) {
  const line = singleLine(value);
  if (!line) return null;
  const clipped = truncateUtf8(line, maxDecoded);
  const encoded = Buffer.from(clipped, "utf8").toString("base64");
  if (encoded.length <= maxEncoded) return encoded;
  // Base64 without padding is shorter by at most two bytes; it is allowed.
  return encoded.replace(/=+$/u, "");
}

export function isValidId(id) {
  if (typeof id !== "string" || id.length === 0 || id.length > 128) return false;
  const segments = id.split("/");
  return (
    segments.length <= 8 &&
    segments.every((segment) => SEGMENT_PATTERN.test(segment) && segment !== "." && segment !== "..")
  );
}

/** Normalize a record and return its body (`key=value:key=value`), or null if invalid. */
export function reportBody(record) {
  if (!record || typeof record !== "object") return null;
  const state = record.state;
  if (!STATE_SET.has(state)) return null;

  if (state === "clear") {
    if (record.id === undefined || record.id === null) return "state=clear";
    return isValidId(record.id) ? `state=clear:id=${record.id}` : null;
  }

  const pairs = [`state=${state}`];
  if (record.id !== undefined && record.id !== null) {
    if (!isValidId(record.id)) return null;
    pairs.push(`id=${record.id}`);
  }
  if (state === "blocked" && KIND_SET.has(record.kind)) pairs.push(`kind=${record.kind}`);
  if ((state === "working" || state === "blocked") && Number.isInteger(record.progress)) {
    if (record.progress >= 0 && record.progress <= 100) pairs.push(`progress=${record.progress}`);
  }
  if (typeof record.app === "string" && APP_PATTERN.test(record.app)) pairs.push(`app=${record.app}`);
  if (record.title !== undefined && record.title !== null) {
    const title = encodeText(record.title, MAX_TITLE_DECODED, MAX_TITLE_ENCODED);
    if (title) pairs.push(`title=${title}`);
  }
  if (record.msg !== undefined && record.msg !== null) {
    const msg = encodeText(record.msg, MAX_MSG_DECODED, MAX_MSG_ENCODED);
    if (msg) pairs.push(`msg=${msg}`);
  }
  return pairs.join(":");
}

/** Encode one report. Returns null for an invalid record. */
export function encodeReport(record) {
  const body = reportBody(record);
  if (body === null) return null;
  const frame = `${OSC_INTRO}${body}${ST}`;
  if (Buffer.byteLength(frame, "utf8") > MAX_REPORT_BYTES) return null;
  return frame;
}

export function encodeClear(id) {
  return encodeReport(id === undefined ? { state: "clear" } : { state: "clear", id });
}

/** Feature detection query: OSC 7501 ; ? ST. */
export function encodeQuery() {
  return `${OSC_INTRO}?${ST}`;
}

/**
 * Parse a feature-detection reply body (the text between OSC 7501 ; and ST).
 * Returns null when it is not a reply. Unknown pairs are ignored.
 */
export function parseFeatureReply(body) {
  if (typeof body !== "string") return null;
  const raw = body.replace(/[\r\n]+$/u, "");
  if (raw !== "?" && !raw.startsWith("?:")) return null;
  const result = { states: [...STATES], kinds: [...KINDS] };
  for (const pair of raw.split(":").slice(1)) {
    const index = pair.indexOf("=");
    if (index < 0) continue;
    const key = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (key === "states") {
      const states = value.split(",").filter((state) => STATES.includes(state));
      result.states = [...new Set(states)];
    } else if (key === "kinds") {
      const kinds = value.split(",").filter((kind) => KINDS.includes(kind));
      result.kinds = [...new Set(kinds)];
    }
  }
  return result;
}

/**
 * Stateful writer that suppresses unchanged records.
 *
 * Every report replaces its record completely, so a record that keeps the same
 * fields produces the same body. The cache is keyed by the record id ("" is root).
 */
export class Osc7501Reporter {
  /**
   * @param {{ write: (text: string) => void, enabled?: boolean, app?: string }} options
   */
  constructor({ write, enabled = true, app = "openbot" }) {
    this.write = write;
    this.enabled = enabled !== false;
    this.app = APP_PATTERN.test(app) ? app : "openbot";
    /** @type {Map<string, string>} */
    this.lastBodies = new Map();
    this.framesSent = 0;
    this.rootCleared = false;
  }

  get active() {
    return this.enabled;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) {
      this.lastBodies.clear();
      this.rootCleared = false;
    }
  }

  /**
   * Send a report when its body changed since the last report for that record.
   * Returns true when a frame was written.
   */
  report(record) {
    if (!this.enabled || !record || typeof record !== "object") return false;
    if (record.state === "clear") return this.clear(record.id ?? undefined);
    // Child records inherit `app` from the root record, so only the root carries it.
    const isRoot = record.id === undefined || record.id === null;
    const withApp = isRoot ? { app: this.app, ...record } : { ...record };
    const body = reportBody(withApp);
    if (body === null) return false;
    const key = withApp.id === undefined || withApp.id === null ? "" : String(withApp.id);
    if (this.lastBodies.get(key) === body) return false;
    const frame = encodeReport(withApp);
    if (frame === null) return false;
    this.lastBodies.set(key, body);
    this.rootCleared = false;
    this.#write(frame);
    return true;
  }

  /**
   * Report several records at once. A tracked record that is not in `records`
   * is cleared, unless `keepIds` is true. A root record (no id) must be in
   * `records` to stay.
   */
  reportAll(records, { keepIds = false } = {}) {
    if (!this.enabled) return;
    const wanted = new Set();
    const list = [];
    for (const record of records) {
      if (!record || record.state === "clear") continue;
      const key = record.id === undefined || record.id === null ? "" : String(record.id);
      wanted.add(key);
      list.push(record);
    }
    // The root record holds every child record, so clearing it clears the set.
    if (!wanted.has("") && this.lastBodies.has("")) {
      this.clear();
      return;
    }
    for (const record of list) this.report(record);
    if (!keepIds) {
      for (const key of [...this.lastBodies.keys()]) {
        if (!wanted.has(key)) this.clear(key === "" ? undefined : key);
      }
    }
  }

  /**
   * Clear one record, or the root record (and with it every child record).
   * Repeated clears of the same absent record write nothing.
   */
  clear(id) {
    if (!this.enabled) return false;
    if (id === undefined || id === null) {
      if (this.rootCleared) return false;
      this.rootCleared = true;
      this.lastBodies.clear();
      this.#write(`${OSC_INTRO}state=clear${ST}`);
      return true;
    }
    const key = String(id);
    if (!isValidId(key) || !this.lastBodies.has(key)) return false;
    this.lastBodies.delete(key);
    this.#write(`${OSC_INTRO}state=clear:id=${key}${ST}`);
    return true;
  }

  /** Forget what was sent so the next report is written again. */
  invalidate() {
    this.lastBodies.clear();
    this.rootCleared = false;
  }

  #write(frame) {
    this.framesSent += 1;
    this.write(frame);
  }
}
