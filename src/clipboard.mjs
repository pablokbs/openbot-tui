// Read an image from the system clipboard. One screenshot at a time, no deps.
import { execFile as nodeExecFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(nodeExecFile);

export const MAX_CLIPBOARD_IMAGE_BYTES = 25 * 1024 * 1024;

const PREFERRED_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp"];

export class ClipboardError extends Error {
  constructor(message, { code = "unavailable", size = null } = {}) {
    super(message);
    this.name = "ClipboardError";
    this.code = code;
    this.size = size;
  }
}

export function sniffImageMime(bytes) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 16));
  const starts = (...signature) => signature.every((byte, index) => data[index] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { mimeType: "image/png", ext: "png" };
  if (starts(0xff, 0xd8, 0xff)) return { mimeType: "image/jpeg", ext: "jpg" };
  if (data.subarray(0, 6).toString("ascii") === "GIF87a" || data.subarray(0, 6).toString("ascii") === "GIF89a") {
    return { mimeType: "image/gif", ext: "gif" };
  }
  if (data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP") {
    return { mimeType: "image/webp", ext: "webp" };
  }
  if (starts(0x42, 0x4d)) return { mimeType: "image/bmp", ext: "bmp" };
  return null;
}

function timestamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/gu, "").replace(/\..*$/u, "").replace("T", "-");
}

function pathFromClipboardText(text) {
  let value = String(text ?? "").trim();
  if (!value || value.includes("\n") || value.length > 1024) return null;
  if ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"'))) {
    value = value.slice(1, -1).trim();
  }
  return value || null;
}

/**
 * Read an image file from a path. Accepts absolute paths, Windows drive paths
 * and "~" paths. Returns null for anything that is not a supported image.
 */
export async function readImageFileFromPath(path, { home = homedir, maxBytes = MAX_CLIPBOARD_IMAGE_BYTES } = {}) {
  let value = String(path ?? "").trim();
  if (!value || value.length > 1024) return null;
  if (value.startsWith("~")) value = join(home(), value.slice(1));
  if (!value.startsWith("/") && !/^[A-Za-z]:[\\/]/u.test(value)) return null;
  let bytes;
  try {
    bytes = await readFile(value);
  } catch {
    return null;
  }
  if (bytes.length === 0 || bytes.length > maxBytes) return null;
  const sniffed = sniffImageMime(bytes);
  if (!sniffed) return null;
  return { bytes, mimeType: sniffed.mimeType, name: basename(value), size: bytes.byteLength };
}

const IMAGE_PATH_TOKEN_PATTERN =
  /(['"])([^'"\n]+?\.(?:png|jpe?g|gif|webp|bmp))\1|([^\s'"]+?\.(?:png|jpe?g|gif|webp|bmp))(?!\w)/giu;

/**
 * Find image path tokens in free text: quoted paths may contain spaces, bare
 * paths may not. Only tokens that look like paths (contain a separator) count.
 */
export function findImagePathTokens(text) {
  const tokens = [];
  for (const match of String(text ?? "").matchAll(IMAGE_PATH_TOKEN_PATTERN)) {
    const path = match[2] ?? match[3];
    if (!path) continue;
    if (!path.includes("/") && !/^[A-Za-z]:[\\/]/u.test(path)) continue;
    tokens.push({ raw: match[0], path });
  }
  return tokens;
}

export function makeClipboardImage(bytes, mimeType, { now = new Date(), name } = {}) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const sniffed = sniffImageMime(buffer);
  if (!sniffed) throw new ClipboardError("The clipboard does not contain a supported image.", { code: "no_image" });
  if (buffer.byteLength > MAX_CLIPBOARD_IMAGE_BYTES) {
    throw new ClipboardError("The clipboard image is too large.", {
      code: "too_large",
      size: buffer.byteLength,
    });
  }
  return {
    name: name || `screenshot-${timestamp(now)}.${sniffed.ext}`,
    mimeType: mimeType || sniffed.mimeType,
    bytes: buffer,
    size: buffer.byteLength,
  };
}

function pickImageType(text) {
  const targets = String(text ?? "")
    .split(/\r?\n/gu)
    .map((line) => line.trim().toLowerCase())
    .filter(Boolean);
  for (const preferred of PREFERRED_MIME_TYPES) {
    if (targets.includes(preferred)) return preferred;
  }
  return targets.find((target) => target.startsWith("image/")) ?? null;
}

async function run(execFileImpl, command, args, options = {}) {
  const result = await execFileImpl(command, args, {
    encoding: "buffer",
    maxBuffer: Math.max(MAX_CLIPBOARD_IMAGE_BYTES * 2, 2 ** 24),
    timeout: 5000,
    windowsHide: true,
    ...options,
  });
  return result?.stdout ?? Buffer.alloc(0);
}

function isMissing(error) {
  return error?.code === "ENOENT" || error?.errno === -2;
}

async function readWayland(execFileImpl, env) {
  const types = await run(execFileImpl, "wl-paste", ["--list-types"], { env });
  const type = pickImageType(types.toString("utf8"));
  if (!type) return null;
  const bytes = await run(execFileImpl, "wl-paste", ["--no-newline", "--type", type], { env });
  return { bytes, mimeType: type };
}

async function readXclip(execFileImpl, env) {
  const targets = await run(execFileImpl, "xclip", ["-selection", "clipboard", "-t", "TARGETS", "-o"], { env });
  const type = pickImageType(targets.toString("utf8"));
  if (!type) return null;
  const bytes = await run(execFileImpl, "xclip", ["-selection", "clipboard", "-t", type, "-o"], { env });
  return { bytes, mimeType: type };
}

async function readLinux(execFileImpl, env) {
  let available = false;
  let lastError = null;
  for (const reader of [readWayland, readXclip, readLinuxTextPath]) {
    try {
      const result = await reader(execFileImpl, env);
      available = true;
      if (result && result.bytes && result.bytes.byteLength > 0) return result;
    } catch (error) {
      if (!isMissing(error)) {
        available = true;
        lastError = error;
      }
    }
  }
  if (!available && lastError) throw lastError;
  if (!available) {
    throw new ClipboardError("Install wl-paste (Wayland) or xclip (X11) to paste screenshots.", {
      code: "unsupported",
    });
  }
  return null;
}

function pngFromAppleFlavor(text) {
  const match = /«data PNGf([0-9a-fA-F]*)»/u.exec(String(text ?? ""));
  if (!match || match[1].length < 16) return null;
  return Buffer.from(match[1], "hex");
}

async function readMacPngpaste(execFileImpl, env) {
  // pngpaste converts any image flavor on the clipboard (TIFF included) to PNG.
  const bytes = await run(execFileImpl, "pngpaste", ["-"], { env });
  if (bytes.length === 0) return null;
  return { bytes, mimeType: "image/png" };
}

async function readMacPngFlavor(execFileImpl, env) {
  const output = await run(execFileImpl, "osascript", ["-e", "the clipboard as «class PNGf»"], { env });
  const bytes = pngFromAppleFlavor(output.toString("utf8"));
  if (!bytes || bytes.length === 0) return null;
  return { bytes, mimeType: "image/png" };
}

async function readMacFileUrl(execFileImpl, env) {
  // Copying a file in Finder puts a file reference on the clipboard, which is
  // what a terminal normally pastes as a path. Read that file directly.
  const output = await run(
    execFileImpl,
    "osascript",
    ["-e", "POSIX path of (the clipboard as «class furl»)"],
    { env },
  );
  const path = output.toString("utf8").trim().split(/\r?\n/u)[0];
  if (!path.startsWith("/")) return null;
  const bytes = await readFile(path);
  if (bytes.length === 0) return null;
  return { bytes, mimeType: null, name: basename(path) };
}

async function readMacTextPath(execFileImpl, env) {
  // Clipboard managers and shells often hold a plain text path to an image.
  const text = (await run(execFileImpl, "pbpaste", [], { env })).toString("utf8");
  return readImageFileFromPath(pathFromClipboardText(text));
}

async function readMac(execFileImpl, env) {
  let available = false;
  for (const reader of [readMacPngpaste, readMacPngFlavor, readMacFileUrl, readMacTextPath]) {
    try {
      const result = await reader(execFileImpl, env);
      available = true;
      if (result && result.bytes && result.bytes.byteLength > 0) return result;
    } catch (error) {
      if (!isMissing(error)) available = true;
    }
  }
  if (!available) {
    throw new ClipboardError("Install pngpaste to paste screenshots on macOS.", { code: "unsupported" });
  }
  return null;
}

async function readLinuxTextPath(execFileImpl, env) {
  let lastMissing = null;
  for (const [command, args] of [["wl-paste", ["--no-newline"]], ["xclip", ["-selection", "clipboard", "-o"]]]) {
    let text;
    try {
      const out = await run(execFileImpl, command, args, { env });
      text = out.toString("utf8");
    } catch (error) {
      if (isMissing(error)) {
        lastMissing = error;
        continue;
      }
      throw error;
    }
    if (!text) continue;
    const image = await readImageFileFromPath(pathFromClipboardText(text));
    if (image) return image;
  }
  if (lastMissing) throw lastMissing;
  return null;
}

async function readWindows(execFileImpl, env) {
  const file = join(env.TEMP || env.TMP || tmpdir(), `openbot-clip-${randomBytes(6).toString("hex")}.png`);
  const script = [
    "Add-Type -AssemblyName System.Windows.Forms;",
    "Add-Type -AssemblyName System.Drawing;",
    "$img = [System.Windows.Forms.Clipboard]::GetImage();",
    "if ($null -eq $img) { exit 3 };",
    `$img.Save('${file.replace(/'/gu, "''")}', [System.Drawing.Imaging.ImageFormat]::Png);`,
    "[Console]::Out.Write('saved')",
  ].join(" ");
  try {
    const output = await run(execFileImpl, "powershell.exe", ["-NoProfile", "-STA", "-Command", script], { env });
    if (!output.toString("utf8").includes("saved")) return readWindowsTextPath(execFileImpl, env);
    return { bytes: await readFile(file), mimeType: "image/png" };
  } catch (error) {
    if (error?.code === 3) return readWindowsTextPath(execFileImpl, env);
    if (isMissing(error)) {
      throw new ClipboardError("PowerShell is required to paste screenshots on Windows.", {
        code: "unsupported",
      });
    }
    throw error;
  } finally {
    await unlink(file).catch(() => {});
  }
}

async function readWindowsTextPath(execFileImpl, env) {
  const script = "Add-Type -AssemblyName System.Windows.Forms; [Console]::Out.Write([System.Windows.Forms.Clipboard]::GetText())";
  const output = await run(execFileImpl, "powershell.exe", ["-NoProfile", "-STA", "-Command", script], { env });
  return readImageFileFromPath(pathFromClipboardText(output.toString("utf8")));
}

/**
 * Read an image from the clipboard.
 * Set OPENBOT_TUI_CLIPBOARD_IMAGE=/path/image.png to override the OS reader (tests or scripts).
 */
export async function readClipboardImage({
  env = process.env,
  platform = process.platform,
  execFileImpl = execFileAsync,
  now = new Date(),
} = {}) {
  const override = env.OPENBOT_TUI_CLIPBOARD_IMAGE;
  if (override) {
    let bytes;
    try {
      bytes = await readFile(override);
    } catch (error) {
      throw new ClipboardError(`Could not read ${override}: ${error.message}`, { code: "unavailable" });
    }
    if (bytes.byteLength > MAX_CLIPBOARD_IMAGE_BYTES) {
      throw new ClipboardError("The clipboard image is too large.", {
        code: "too_large",
        size: bytes.byteLength,
      });
    }
    const sniffed = sniffImageMime(bytes);
    if (!sniffed) throw new ClipboardError("The file is not a supported image.", { code: "no_image" });
    return makeClipboardImage(bytes, sniffed.mimeType, {
      now,
      name: `screenshot-${timestamp(now)}.${sniffed.ext}`,
    });
  }

  let result = null;
  try {
    if (platform === "darwin") result = await readMac(execFileImpl, env);
    else if (platform === "win32") result = await readWindows(execFileImpl, env);
    else result = await readLinux(execFileImpl, env);
  } catch (error) {
    if (error instanceof ClipboardError) throw error;
    throw new ClipboardError(error instanceof Error ? error.message : String(error), { code: "unavailable" });
  }
  if (!result || !result.bytes || result.bytes.byteLength === 0) {
    throw new ClipboardError("The clipboard does not contain an image.", { code: "no_image" });
  }
  if (result.bytes.byteLength > MAX_CLIPBOARD_IMAGE_BYTES) {
    throw new ClipboardError("The clipboard image is too large.", {
      code: "too_large",
      size: result.bytes.byteLength,
    });
  }
  const sniffed = sniffImageMime(result.bytes);
  if (!sniffed) throw new ClipboardError("The clipboard does not contain a supported image.", { code: "no_image" });
  const bytes = Buffer.from(result.bytes);
  return {
    name: result.name || `screenshot-${timestamp(now)}.${sniffed.ext}`,
    mimeType: sniffed.mimeType,
    bytes,
    size: bytes.byteLength,
  };
}

export { basename };
