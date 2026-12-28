// Streaming keyboard parser for raw-mode terminals. No external dependencies.

const CSI_FINAL = /^[\x40-\x7e]$/u;
const BASE_NAMES = { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end", Z: "shift+tab" };
const TILDE_NAMES = { 1: "home", 7: "home", 3: "delete", 4: "end", 8: "end", 5: "pageup", 6: "pagedown" };
const SS3_NAMES = { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end" };
const MODIFIERS = { 2: "shift", 3: "alt", 4: "alt+shift", 5: "ctrl", 6: "ctrl+shift", 7: "ctrl+alt", 8: "ctrl+alt+shift" };

function withModifier(name, modifier) {
  if (!modifier) return name;
  if (name === "shift+tab") return name;
  return `${modifier}+${name}`;
}

/**
 * Decode a key codepoint with an optional modifier name. Shared by the Kitty
 * keyboard protocol (CSI codepoint;mods u) and xterm modifyOtherKeys
 * (CSI 27;mods;code ~), which encode the same information.
 */
function decodeCodepointKey(codepoint, modifierKey) {
  if (!Number.isFinite(codepoint) || codepoint <= 0) return undefined;
  if (codepoint === 9) return { name: withModifier("tab", modifierKey) };
  if (codepoint === 13) return { name: withModifier("enter", modifierKey) };
  if (codepoint === 27) return { name: withModifier("escape", modifierKey) };
  if (codepoint === 127) return { name: withModifier("backspace", modifierKey) };
  if (codepoint < 32) return undefined;
  const char = String.fromCodePoint(codepoint);
  const lower = char.toLocaleLowerCase();
  const modifier = modifierKey ?? "";
  const hasCtrl = /(^|\+)ctrl(\+|$)/u.test(modifier);
  const hasAlt = /(^|\+)alt(\+|$)/u.test(modifier);
  const hasShift = /(^|\+)shift(\+|$)/u.test(modifier);
  if (hasCtrl && /^[a-z]$/u.test(lower)) return { name: `ctrl+${lower}` };
  if (hasAlt) {
    if (hasShift) return undefined;
    if (/^[a-z]$/u.test(lower)) return { name: `alt+${lower}` };
    return { name: "alt+char", ch: char };
  }
  // With any other modifier (shift, or a lone ctrl on a non-letter) the app
  // only needs the character itself.
  return { name: "char", ch: hasShift ? char.toLocaleUpperCase() : char };
}

export class KeyParser {
  constructor() {
    this.buffer = "";
    this.inPaste = false;
    this.pasteBuffer = "";
  }

  /**
   * Feed a chunk of terminal input. Returns complete key tokens.
   * Tokens: { name: "char", ch } | { name: "paste", text } | { name: "tab" | ... }
   */
  feed(chunk) {
    this.buffer += chunk;
    const tokens = [];
    for (;;) {
      if (this.inPaste) {
        const end = this.buffer.indexOf("\x1b[201~");
        if (end === -1) {
          // Keep a possible partial terminator at the end.
          const keep = Math.min(this.buffer.length, 5);
          const cut = this.buffer.length - keep;
          if (cut > 0) {
            this.pasteBuffer += this.buffer.slice(0, cut);
            this.buffer = this.buffer.slice(cut);
          }
          break;
        }
        this.pasteBuffer += this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 6);
        this.inPaste = false;
        const text = this.pasteBuffer;
        this.pasteBuffer = "";
        tokens.push({ name: "paste", text });
        continue;
      }
      const token = this.#next();
      if (token === null) break;
      if (token) tokens.push(token);
    }
    return tokens;
  }

  /** Flush a lone Escape after the terminal's short escape timeout. */
  flush() {
    const tokens = [];
    while (this.buffer.length > 0) {
      const token = this.#next();
      if (token === null) {
        // Incomplete escape sequence: treat ESC as a key and continue with the rest.
        if (this.buffer.startsWith("\x1b")) {
          this.buffer = this.buffer.slice(1);
          tokens.push({ name: "escape" });
          continue;
        }
        break;
      }
      if (token) tokens.push(token);
    }
    return tokens;
  }

  #next() {
    const buffer = this.buffer;
    if (buffer.length === 0) return null;

    if (buffer.startsWith("\x1b[200~")) {
      this.buffer = buffer.slice(6);
      this.inPaste = true;
      this.pasteBuffer = "";
      return undefined;
    }

    const code = buffer.charCodeAt(0);

    if (code === 0x1b) {
      if (buffer.length === 1) return null;
      const next = buffer[1];
      if (next === "[") {
        // Find the final byte of the CSI sequence.
        let index = 2;
        while (index < buffer.length && !CSI_FINAL.test(buffer[index])) index += 1;
        if (index >= buffer.length) {
          if (buffer.length > 64) {
            this.buffer = buffer.slice(1);
            return { name: "escape" };
          }
          return null;
        }
        const params = buffer.slice(2, index);
        const final = buffer[index];
        this.buffer = buffer.slice(index + 1);
        return this.#csi(params, final);
      }
      if (next === "O") {
        if (buffer.length < 3) return null;
        this.buffer = buffer.slice(3);
        const name = SS3_NAMES[buffer[2]];
        return name ? { name } : undefined;
      }
      if (next === "\x1b") {
        this.buffer = buffer.slice(1);
        return { name: "escape" };
      }
      const char = String.fromCodePoint(buffer.codePointAt(1));
      this.buffer = buffer.slice(1 + char.length);
      const lower = char.toLocaleLowerCase();
      if (/^[a-z]$/u.test(lower)) return { name: `alt+${lower}` };
      if (char === "\r" || char === "\n") return { name: "alt+enter" };
      if (char === "\x7f" || char === "\b") return { name: "alt+backspace" };
      return { name: "alt+char", ch: char };
    }

    if (code === 0x09) {
      this.buffer = buffer.slice(1);
      return { name: "tab" };
    }
    if (code === 0x0d) {
      this.buffer = buffer.slice(1);
      return { name: "enter" };
    }
    if (code === 0x0a) {
      this.buffer = buffer.slice(1);
      return { name: "ctrl+j" };
    }
    if (code === 0x7f || code === 0x08) {
      this.buffer = buffer.slice(1);
      return { name: "backspace" };
    }
    if (code >= 0x01 && code <= 0x1a) {
      this.buffer = buffer.slice(1);
      return { name: `ctrl+${String.fromCharCode(96 + code)}` };
    }
    if (code < 0x20) {
      this.buffer = buffer.slice(1);
      return undefined;
    }
    if (code === 0x20) {
      this.buffer = buffer.slice(1);
      return { name: "char", ch: " " };
    }
    const char = String.fromCodePoint(buffer.codePointAt(0));
    this.buffer = buffer.slice(char.length);
    return { name: "char", ch: char };
  }

  #csi(params, final) {
    const parts = params.split(";");
    const modifierKey = parts.length > 1 ? MODIFIERS[Number(parts[1])] : "";
    if (final === "u") {
      // Kitty keyboard protocol: CSI codepoint;modifiers u
      return decodeCodepointKey(Number(parts[0]), modifierKey);
    }
    if (final === "~" && parts[0] === "27") {
      // xterm modifyOtherKeys: CSI 27;modifier;code ~
      return decodeCodepointKey(Number(parts[2]), modifierKey);
    }
    if (final === "~") {
      const name = TILDE_NAMES[Number(parts[0])];
      return name ? { name: withModifier(name, modifierKey) } : undefined;
    }
    const name = BASE_NAMES[final];
    if (!name) return undefined;
    return { name: withModifier(name, modifierKey) };
  }
}

/** Compare a parsed token against a keybinding string such as "ctrl+b" or "alt+up". */
export function tokenMatches(token, binding) {
  if (!token || typeof binding !== "string") return false;
  const wanted = binding.trim().toLocaleLowerCase();
  return token.name === wanted;
}
