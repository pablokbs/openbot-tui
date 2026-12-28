import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ClipboardError,
  MAX_CLIPBOARD_IMAGE_BYTES,
  makeClipboardImage,
  readClipboardImage,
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
