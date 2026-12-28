// Terminal width helpers: ANSI styles, display width for wide characters, wrapping.

const ANSI_PATTERN = /\x1b\[[0-9;?]*[ -/]*[@-~]/gu;
const ANSI_TEST = /\x1b\[[0-9;?]*[ -/]*[@-~]/u;

export function stripAnsi(text) {
  return String(text).replace(ANSI_PATTERN, "");
}

function isWide(codePoint) {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    codePoint === 0x2329 ||
    codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1f64f) ||
    (codePoint >= 0x1f900 && codePoint <= 0x1f9ff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

export function charWidth(codePoint) {
  if (codePoint === 0) return 0;
  if (codePoint < 32 || (codePoint >= 0x7f && codePoint < 0xa0)) return 0;
  if (codePoint >= 0x300 && codePoint <= 0x36f) return 0;
  if (codePoint >= 0x200b && codePoint <= 0x200f) return 0;
  if (codePoint >= 0xfe00 && codePoint <= 0xfe0f) return 0;
  if (codePoint >= 0xfe20 && codePoint <= 0xfe2f) return 0;
  if (isWide(codePoint)) return 2;
  return 1;
}

export function displayWidth(text) {
  let width = 0;
  for (const char of stripAnsi(text)) width += charWidth(char.codePointAt(0));
  return width;
}

/** Cut plain or styled text to a visible width. Never splits a wide character. */
export function truncateToWidth(text, width, ellipsis = "…") {
  if (width <= 0) return "";
  if (displayWidth(text) <= width) return text;
  if (ANSI_TEST.test(text)) return truncateStyled(text, width, ellipsis);
  const limit = Math.max(0, width - displayWidth(ellipsis));
  let out = "";
  let used = 0;
  for (const char of text) {
    const w = charWidth(char.codePointAt(0));
    if (used + w > limit) break;
    out += char;
    used += w;
  }
  return `${out}${ellipsis}`;
}

function truncateStyled(text, width, ellipsis) {
  // Keep SGR sequences, cut visible characters, and close any open style.
  const limit = Math.max(0, width - displayWidth(ellipsis));
  let out = "";
  let used = 0;
  let styled = false;
  let index = 0;
  while (index < text.length) {
    if (text[index] === "\x1b" && text[index + 1] === "[") {
      const match = /^\x1b\[[0-9;]*m/u.exec(text.slice(index));
      if (match) {
        out += match[0];
        styled = true;
        index += match[0].length;
        continue;
      }
    }
    const char = String.fromCodePoint(text.codePointAt(index));
    const w = charWidth(char.codePointAt(0));
    if (used + w > limit) break;
    out += char;
    used += w;
    index += char.length;
  }
  return `${out}${ellipsis}${styled ? RESET : ""}`;
}

/** Pad with spaces to a visible width. Longer text is cut with an ellipsis. */
export function padToWidth(text, width, align = "left") {
  if (width <= 0) return "";
  const clipped = displayWidth(text) > width ? truncateToWidth(text, width) : text;
  const missing = Math.max(0, width - displayWidth(clipped));
  if (align === "right") return `${" ".repeat(missing)}${clipped}`;
  if (align === "center") {
    const left = Math.floor(missing / 2);
    return `${" ".repeat(left)}${clipped}${" ".repeat(missing - left)}`;
  }
  return `${clipped}${" ".repeat(missing)}`;
}

/**
 * Wrap text to a visible width. Keeps blank lines, breaks at spaces and
 * hard-wraps words that do not fit. Tabs become four spaces.
 */
export function wrapText(text, width) {
  if (width <= 0) return [""];
  const paragraphs = String(text ?? "")
    .replace(/\r\n?/gu, "\n")
    .replace(/\t/gu, "    ")
    .split("\n");
  const lines = [];
  for (const paragraph of paragraphs) {
    if (paragraph === "") {
      lines.push("");
      continue;
    }
    let current = "";
    let currentWidth = 0;
    const flush = () => {
      lines.push(current.replace(/\s+$/u, ""));
      current = "";
      currentWidth = 0;
    };
    for (const word of paragraph.split(/(\s+)/u)) {
      if (word === "") continue;
      if (/^\s+$/u.test(word)) {
        if (current === "") continue;
        // Keep internal spacing (tabs already became spaces) while it fits.
        for (let i = 0; i < word.length; i += 1) {
          if (currentWidth + 1 > width) {
            flush();
            break;
          }
          current += " ";
          currentWidth += 1;
        }
        continue;
      }
      const wordWidth = displayWidth(word);
      if (current !== "" && currentWidth + wordWidth > width) flush();
      if (wordWidth <= width) {
        current += word;
        currentWidth += wordWidth;
        continue;
      }
      // Hard-wrap a word that is longer than a line.
      for (const char of word) {
        const w = charWidth(char.codePointAt(0));
        if (currentWidth + w > width) flush();
        current += char;
        currentWidth += w;
      }
    }
    lines.push(current.replace(/\s+$/u, ""));
  }
  return lines;
}

/** Wrap a single logical line and indent continuation lines. */
export function wrapWithPrefix(prefix, text, width, { firstPrefix = prefix } = {}) {
  const prefixWidth = displayWidth(firstPrefix);
  const bodyWidth = Math.max(1, width - prefixWidth);
  const continuation = " ".repeat(prefixWidth);
  const wrapped = wrapText(text, bodyWidth);
  return wrapped.map((line, index) => `${index === 0 ? firstPrefix : continuation}${line}`);
}

// ---- ANSI styles -----------------------------------------------------------

const FG_CODES = {
  black: 30,
  red: 31,
  green: 32,
  yellow: 33,
  blue: 34,
  magenta: 35,
  cyan: 36,
  white: 37,
  gray: 90,
  grey: 90,
  "bright-black": 90,
  "bright-red": 91,
  "bright-green": 92,
  "bright-yellow": 93,
  "bright-blue": 94,
  "bright-magenta": 95,
  "bright-cyan": 96,
  "bright-white": 97,
};

export const RESET = "\x1b[0m";

/** SGR sequence for a color name, 256-color index ("208"), or hex ("#ff8800"). */
export function colorCode(value, background = false) {
  if (value === undefined || value === null || value === "") return "";
  const name = String(value).trim().toLowerCase();
  const base = background ? 10 : 0;
  if (name in FG_CODES) return `${FG_CODES[name] + base}m`;
  if (/^\d{1,3}$/u.test(name)) {
    const index = Number(name);
    if (index >= 0 && index <= 255) return `${background ? 48 : 38};5;${index}m`;
  }
  const hex = /^#([0-9a-f]{6})$/u.exec(name);
  if (hex) {
    const n = Number.parseInt(hex[1], 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    return `${background ? 48 : 38};2;${r};${g};${b}m`;
  }
  return "";
}

/** Apply foreground color and attributes. Colors absent or empty leave text plain. */
export function style(text, color, { bold = false, dim = false, inverse = false, underline = false, background } = {}) {
  const codes = [];
  const fg = colorCode(color, false);
  if (fg) codes.push(`\x1b[${fg}`);
  const bg = colorCode(background, true);
  if (bg) codes.push(`\x1b[${bg}`);
  if (bold) codes.push("\x1b[1m");
  if (dim) codes.push("\x1b[2m");
  if (underline) codes.push("\x1b[4m");
  if (inverse) codes.push("\x1b[7m");
  if (codes.length === 0) return text;
  return `${codes.join("")}${text}${RESET}`;
}

/** A full-width bar with background color, padded to exactly `width` columns. */
export function bar(text, width, { color = "", background = "", bold = false, inverse = false } = {}) {
  const padded = padToWidth(text, width);
  return style(padded, color, { bold, inverse, background });
}
