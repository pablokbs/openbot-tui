import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ClipboardError,
  MAX_CLIPBOARD_IMAGE_BYTES,
  findImagePathTokens,
  makeClipboardImage,
  readClipboardImage,
  readImageFileFromPath,
  sniffImageMime,
} from "../src/clipboard.mjs";

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const GIF = Buffer.from("GIF89a\x01\x00\x01\x00", "latin1");
const WEBP = Buffer.from("RIFF\x04\x00\x00\x00WEBP", "latin1");
const BMP = Buffer.from([0x42, 0x4d, 0x00, 0x00]);

test("sniffImageMime recognizes common screenshot formats", () => {
  assert.deepEqual(sniffImageMime(PNG), { mimeType: "image/png", ext: "png" });
  assert.deepEqual(sniffImageMime(JPEG), { mimeType: "image/jpeg", ext: "jpg" });
  assert.deepEqual(sniffImageMime(GIF), { mimeType: "image/gif", ext: "gif" });
  assert.deepEqual(sniffImageMime(WEBP), { mimeType: "image/webp", ext: "webp" });
  assert.deepEqual(sniffImageMime(BMP), { mimeType: "image/bmp", ext: "bmp" });
  assert.equal(sniffImageMime(Buffer.from("plain text")), null);
});

test("makeClipboardImage names the screenshot and rejects non-images", () => {
  const now = new Date("2026-12-28T09:30:15.000Z");
  const image = makeClipboardImage(PNG, "image/png", { now });
  assert.equal(image.name, "screenshot-20261228-093015.png");
  assert.equal(image.mimeType, "image/png");
  assert.equal(image.size, PNG.length);
  assert.throws(() => makeClipboardImage(Buffer.from("nope"), "image/png"), (error) =>
    error instanceof ClipboardError && error.code === "no_image");
  const huge = Buffer.alloc(MAX_CLIPBOARD_IMAGE_BYTES + 1, 0x89);
  PNG.copy(huge);
  assert.throws(() => makeClipboardImage(huge, "image/png"), (error) =>
    error instanceof ClipboardError && error.code === "too_large");
});

test("readClipboardImage uses OPENBOT_TUI_CLIPBOARD_IMAGE as an override", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "openbot-clip-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "shot.bin");
  await writeFile(file, PNG);
  const image = await readClipboardImage({
    env: { OPENBOT_TUI_CLIPBOARD_IMAGE: file },
    platform: "linux",
    now: new Date("2026-12-28T10:00:00.000Z"),
  });
  assert.equal(image.name, "screenshot-20261228-100000.png");
  assert.equal(image.mimeType, "image/png");
  assert.deepEqual(image.bytes, PNG);

  const textFile = join(dir, "note.txt");
  await writeFile(textFile, "not an image");
  await assert.rejects(
    () => readClipboardImage({ env: { OPENBOT_TUI_CLIPBOARD_IMAGE: textFile }, platform: "linux" }),
    (error) => error instanceof ClipboardError && error.code === "no_image",
  );
});

test("readClipboardImage reads Wayland and X11 clipboard images", async () => {
  const calls = [];
  const execFileImpl = async (command, args) => {
    calls.push([command, ...args]);
    if (command === "wl-paste" && args.includes("--list-types")) return { stdout: Buffer.from("text/plain\nimage/png\n") };
    if (command === "wl-paste") return { stdout: PNG };
    throw new Error("xclip should not be called when Wayland succeeds");
  };
  const image = await readClipboardImage({ env: {}, platform: "linux", execFileImpl });
  assert.equal(image.mimeType, "image/png");
  assert.deepEqual(image.bytes, PNG);
  assert.deepEqual(calls, [
    ["wl-paste", "--list-types"],
    ["wl-paste", "--no-newline", "--type", "image/png"],
  ]);
});

test("readClipboardImage reports unsupported Linux systems", async () => {
  const execFileImpl = async () => {
    const error = new Error("missing");
    error.code = "ENOENT";
    throw error;
  };
  await assert.rejects(
    () => readClipboardImage({ env: {}, platform: "linux", execFileImpl }),
    (error) => error instanceof ClipboardError && error.code === "unsupported",
  );
});

function missing(command) {
  return Object.assign(new Error(`spawn ${command} ENOENT`), { code: "ENOENT" });
}

function appleFailure() {
  return Object.assign(new Error("osascript exited 1"), { code: 1, stderr: Buffer.from("execution error") });
}

test("readClipboardImage reads the macOS PNG flavor without pngpaste", async () => {
  const calls = [];
  const execFileImpl = async (command, args) => {
    calls.push([command, ...args]);
    if (command === "pngpaste") throw missing(command);
    if (args.includes("the clipboard as «class PNGf»")) {
      return { stdout: Buffer.from(`«data PNGf${PNG.toString("hex")}»`, "utf8") };
    }
    throw appleFailure();
  };
  const image = await readClipboardImage({
    env: {},
    platform: "darwin",
    execFileImpl,
    now: new Date("2026-12-28T10:00:00.000Z"),
  });
  assert.equal(image.mimeType, "image/png");
  assert.deepEqual(image.bytes, PNG);
  assert.equal(image.name, "screenshot-20261228-100000.png");
  assert.deepEqual(calls, [["pngpaste", "-"], ["osascript", "-e", "the clipboard as «class PNGf»"]]);
});

test("readClipboardImage follows a macOS file reference copied in Finder", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "openbot-clip-mac-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "Captura de pantalla 2026-12-25 a la(s) 15.57.15.png");
  await writeFile(file, PNG);
  const execFileImpl = async (command, args) => {
    if (command === "pngpaste") throw missing(command);
    if (args.includes("the clipboard as «class PNGf»")) throw appleFailure();
    if (args[1]?.startsWith("POSIX path")) return { stdout: Buffer.from(`${file}\n`, "utf8") };
    throw appleFailure();
  };
  const image = await readClipboardImage({ env: {}, platform: "darwin", execFileImpl });
  assert.equal(image.mimeType, "image/png");
  assert.deepEqual(image.bytes, PNG);
  assert.equal(image.name, "Captura de pantalla 2026-12-25 a la(s) 15.57.15.png");
});

test("readClipboardImage reports unsupported macOS systems without any reader", async () => {
  const execFileImpl = async (command) => {
    throw missing(command);
  };
  await assert.rejects(
    () => readClipboardImage({ env: {}, platform: "darwin", execFileImpl }),
    (error) => error instanceof ClipboardError && error.code === "unsupported",
  );
});

test("readClipboardImage reports an empty macOS clipboard", async () => {
  const execFileImpl = async (command, args) => {
    if (command === "pngpaste") return { stdout: Buffer.alloc(0) };
    if (args.includes("the clipboard as «class PNGf»")) throw appleFailure();
    if (args[0]?.startsWith("POSIX path")) throw appleFailure();
    throw appleFailure();
  };
  await assert.rejects(
    () => readClipboardImage({ env: {}, platform: "darwin", execFileImpl }),
    (error) => error instanceof ClipboardError && error.code === "no_image",
  );
});

test("readClipboardImage follows a plain text path on the macOS clipboard", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "openbot-clip-text-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "raycast-file.png");
  await writeFile(file, PNG);
  const execFileImpl = async (command, args) => {
    if (command === "pngpaste") throw missing(command);
    if (args.includes("the clipboard as «class PNGf»")) throw appleFailure();
    if (args[1]?.startsWith("POSIX path")) throw appleFailure();
    if (command === "pbpaste") return { stdout: Buffer.from(`${file}\n`, "utf8") };
    throw appleFailure();
  };
  const image = await readClipboardImage({ env: {}, platform: "darwin", execFileImpl });
  assert.equal(image.mimeType, "image/png");
  assert.deepEqual(image.bytes, PNG);
  assert.equal(image.name, "raycast-file.png");
});

test("findImagePathTokens finds quoted and bare image paths", () => {
  const tokens = findImagePathTokens(
    "probando screenshot '/Users/x/Captura de pantalla 2026-12-25 a la(s) 15.57.15.png' y /tmp/b.JPG",
  );
  assert.deepEqual(tokens.map((token) => token.path), [
    "/Users/x/Captura de pantalla 2026-12-25 a la(s) 15.57.15.png",
    "/tmp/b.JPG",
  ]);
  assert.equal(tokens[0].raw, "'/Users/x/Captura de pantalla 2026-12-25 a la(s) 15.57.15.png'");
  assert.equal(tokens[1].raw, "/tmp/b.JPG");
  assert.deepEqual(findImagePathTokens("no paths here"), []);
  assert.deepEqual(findImagePathTokens("solo un nombre.png sin ruta"), []);
  assert.deepEqual(findImagePathTokens("doc.pdf y nota.txt"), []);
});

test("readImageFileFromPath expands ~ and rejects missing or non-image files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "openbot-clip-path-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "fotito.png");
  await writeFile(file, PNG);
  const home = () => dir;
  const image = await readImageFileFromPath("~/fotito.png", { home });
  assert.equal(image.name, "fotito.png");
  assert.equal(image.mimeType, "image/png");
  assert.deepEqual(image.bytes, PNG);
  assert.equal(await readImageFileFromPath("~/missing.png", { home }), null);
  assert.equal(await readImageFileFromPath(join(dir, "fotito.png").replace(/\.png$/u, ".txt")), null);
  await writeFile(join(dir, "note.txt"), "hola");
  assert.equal(await readImageFileFromPath(join(dir, "note.txt")), null);
  assert.equal(await readImageFileFromPath("relative/path.png"), null);
});
