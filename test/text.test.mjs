import test from "node:test";
import assert from "node:assert/strict";
import {
  RESET,
  bar,
  colorCode,
  displayWidth,
  padToWidth,
  stripAnsi,
  style,
  truncateToWidth,
  wrapText,
  wrapWithPrefix,
} from "../src/text.mjs";

test("stripAnsi removes SGR sequences only", () => {
  assert.equal(stripAnsi("\x1b[31mrojo\x1b[0m y \x1b[1;38;2;1;2;3mazul\x1b[0m"), "rojo y azul");
  assert.equal(stripAnsi("sin estilos"), "sin estilos");
});

test("displayWidth counts wide characters, emoji and zero-width marks", () => {
  assert.equal(displayWidth("abc"), 3);
  assert.equal(displayWidth("ñandú"), 5);
  assert.equal(displayWidth("中文"), 4);
  assert.equal(displayWidth("a中b"), 4);
  assert.equal(displayWidth("😀"), 2);
  assert.equal(displayWidth("e\u0301"), 1);
  assert.equal(displayWidth("\x1b[32mhola\x1b[0m"), 4);
});

test("truncateToWidth cuts plain text and keeps wide characters intact", () => {
  assert.equal(truncateToWidth("hola mundo", 20), "hola mundo");
  assert.equal(truncateToWidth("hola mundo", 6), "hola …");
  assert.equal(truncateToWidth("中文中文", 5), "中文…");
  assert.equal(displayWidth(truncateToWidth("中文中文", 4)), 3);
  assert.equal(truncateToWidth("hola", 0), "");
  assert.equal(truncateToWidth("hola", 2, ".."), "..");
});

test("truncateToWidth handles styled text and closes open styles", () => {
  const styled = style("abcdefghij", "red");
  const cut = truncateToWidth(styled, 6);
  assert.ok(cut.includes("\x1b[31m"));
  assert.ok(cut.endsWith(RESET));
  assert.equal(displayWidth(cut), 6);
  assert.equal(stripAnsi(cut), "abcde…");
  // Text that fits is returned unchanged.
  assert.equal(truncateToWidth(styled, 10), styled);
  const short = truncateToWidth(style("中文中文", "cyan"), 5);
  assert.equal(displayWidth(short), 5);
  assert.ok(short.endsWith(RESET));
});

test("padToWidth pads and truncates to an exact width", () => {
  assert.equal(padToWidth("hola", 6), "hola  ");
  assert.equal(padToWidth("hola", 6, "right"), "  hola");
  assert.equal(padToWidth("hola", 6, "center"), " hola ");
  assert.equal(padToWidth("hola mundo", 6), "hola …");
  assert.equal(displayWidth(padToWidth(style("中文", "red"), 6)), 6);
  assert.equal(padToWidth("hola", 0), "");
});

test("wrapText wraps words, keeps blank lines and hard-wraps long words", () => {
  assert.deepEqual(wrapText("uno dos tres cuatro", 9), ["uno dos", "tres", "cuatro"]);
  assert.deepEqual(wrapText("uno dos\n\ntres", 10), ["uno dos", "", "tres"]);
  assert.deepEqual(wrapText("abcdefghij", 4), ["abcd", "efgh", "ij"]);
  assert.deepEqual(wrapText("hola   mundo", 6), ["hola", "mundo"]);
  assert.deepEqual(wrapText("a   b", 10), ["a   b"]);
  assert.deepEqual(wrapText("   hola", 10), ["hola"]);
  assert.deepEqual(wrapText("", 10), [""]);
  assert.deepEqual(wrapText("a\tb", 10), ["a    b"]);
  assert.deepEqual(wrapText("hola mundo", 5), ["hola", "mundo"]);
  assert.deepEqual(wrapText("中文中文", 4), ["中文", "中文"]);
  assert.deepEqual(wrapText("x", 0), [""]);
  for (const line of wrapText("palabra ".repeat(20) + "x".repeat(30), 10)) {
    assert.ok(displayWidth(line) <= 10);
  }
});

test("wrapWithPrefix indents continuation lines", () => {
  assert.deepEqual(wrapWithPrefix("› ", "uno dos tres", 8), ["› uno", "  dos", "  tres"]);
  assert.deepEqual(wrapWithPrefix("  ", "hola", 10, { firstPrefix: "» " }), ["» hola"]);
});

test("colorCode supports names, bright names, 256 colors and hex", () => {
  assert.equal(colorCode("red"), "31m");
  assert.equal(colorCode("bright-cyan"), "96m");
  assert.equal(colorCode("grey"), "90m");
  assert.equal(colorCode("red", true), "41m");
  assert.equal(colorCode("208"), "38;5;208m");
  assert.equal(colorCode("208", true), "48;5;208m");
  assert.equal(colorCode("#ff8800"), "38;2;255;136;0m");
  assert.equal(colorCode("#FF8800", true), "48;2;255;136;0m");
  assert.equal(colorCode(""), "");
  assert.equal(colorCode(undefined), "");
  assert.equal(colorCode("not-a-color"), "");
  assert.equal(colorCode("999"), "");
});

test("style applies attributes only when present", () => {
  assert.equal(style("hola", ""), "hola");
  assert.equal(style("hola", "", {}), "hola");
  assert.equal(style("hola", "green"), "\x1b[32mhola\x1b[0m");
  assert.equal(style("hola", "", { bold: true }), "\x1b[1mhola\x1b[0m");
  assert.equal(style("hola", "red", { bold: true, underline: true, background: "black" }), "\x1b[31m\x1b[40m\x1b[1m\x1b[4mhola\x1b[0m");
  assert.equal(style("hola", "green", { dim: true, inverse: true }), "\x1b[32m\x1b[2m\x1b[7mhola\x1b[0m");
});

test("bar fills the full width", () => {
  const line = bar("hola", 10, { color: "black", background: "#00ff00", bold: true });
  assert.equal(displayWidth(line), 10);
  assert.equal(stripAnsi(line), "hola      ");
  assert.equal(bar("", 3, {}), "   ");
});
