import test from "node:test";
import assert from "node:assert/strict";
import { KeyParser, tokenMatches } from "../src/keys.mjs";

function parseAll(input, chunks = [input]) {
  const parser = new KeyParser();
  const tokens = [];
  for (const chunk of chunks) tokens.push(...parser.feed(chunk));
  return { parser, tokens };
}

test("parses plain characters, space and unicode", () => {
  const { tokens } = parseAll("a ñ😀 1");
  assert.deepEqual(
    tokens.map((token) => token.name === "char" ? token.ch : token.name),
    ["a", " ", "ñ", "😀", " ", "1"],
  );
});

test("parses control keys", () => {
  const { tokens } = parseAll("\t\r\n\x7f\x08\x01\x02\x07\x11\x1a");
  assert.deepEqual(tokens.map((token) => token.name), [
    "tab",
    "enter",
    "ctrl+j",
    "backspace",
    "backspace",
    "ctrl+a",
    "ctrl+b",
    "ctrl+g",
    "ctrl+q",
    "ctrl+z",
  ]);
});

test("parses arrows, navigation and page keys", () => {
  const { tokens } = parseAll("\x1b[A\x1b[B\x1b[C\x1b[D\x1b[H\x1b[F\x1b[5~\x1b[6~\x1b[3~\x1b[1~\x1b[4~\x1b[7~\x1b[8~");
  assert.deepEqual(tokens.map((token) => token.name), [
    "up",
    "down",
    "right",
    "left",
    "home",
    "end",
    "pageup",
    "pagedown",
    "delete",
    "home",
    "end",
    "home",
    "end",
  ]);
});

test("parses SS3 keys and modified keys", () => {
  const { tokens } = parseAll("\x1bOA\x1bOB\x1bOC\x1bOD\x1b[Z\x1b[1;5A\x1b[1;2B\x1b[1;3A\x1b[5;5~\x1b[1;4C");
  assert.deepEqual(tokens.map((token) => token.name), [
    "up",
    "down",
    "right",
    "left",
    "shift+tab",
    "ctrl+up",
    "shift+down",
    "alt+up",
    "ctrl+pageup",
    "alt+shift+right",
  ]);
});

test("parses alt keys and alt+enter", () => {
  const { tokens } = parseAll("\x1bx\x1bA\x1b\r\x1b\x7f\x1b!");
  assert.deepEqual(tokens.map((token) => token.name), ["alt+x", "alt+a", "alt+enter", "alt+backspace", "alt+char"]);
  assert.equal(tokens[4].ch, "!");
});

test("waits for split escape sequences and keeps order", () => {
  const parser = new KeyParser();
  assert.deepEqual(parser.feed("ab\x1b"), [{ name: "char", ch: "a" }, { name: "char", ch: "b" }]);
  assert.deepEqual(parser.feed("["), []);
  assert.deepEqual(parser.feed("1;5"), []);
  assert.deepEqual(parser.feed("Cx"), [{ name: "ctrl+right" }, { name: "char", ch: "x" }]);
  assert.equal(parser.buffer, "");
});

test("handles a lone escape with flush", () => {
  const parser = new KeyParser();
  assert.deepEqual(parser.feed("\x1b"), []);
  assert.deepEqual(parser.flush(), [{ name: "escape" }]);
  assert.equal(parser.buffer, "");
  assert.deepEqual(parser.feed("\x1b["), []);
  assert.deepEqual(parser.flush(), [{ name: "escape" }, { name: "char", ch: "[" }]);
  assert.deepEqual(parser.feed("x"), [{ name: "char", ch: "x" }]);
});

test("parses bracketed paste in one chunk and across chunks", () => {
  const one = parseAll("a\x1b[200~hola\r\nmundo\x1b[201~b");
  assert.deepEqual(one.tokens.map((token) => token.name), ["char", "paste", "char"]);
  assert.equal(one.tokens[1].text, "hola\r\nmundo");

  const chunks = ["\x1b[200~par", "te 1\x1b[20", "1~z"];
  const { parser, tokens } = parseAll("", chunks);
  assert.deepEqual(tokens, [{ name: "paste", text: "parte 1" }, { name: "char", ch: "z" }]);
  assert.equal(parser.inPaste, false);
  assert.equal(parser.buffer, "");

  const partial = new KeyParser();
  assert.deepEqual(partial.feed("\x1b[200~abc"), []);
  assert.deepEqual(partial.feed("def\x1b[201~"), [{ name: "paste", text: "abcdef" }]);
});

test("ignores unknown CSI and stray controls", () => {
  const { tokens } = parseAll("\x1b[999~\x1b[?25h\x00\x1f\x1b[1;9Zq");
  assert.deepEqual(tokens.at(-1), { name: "char", ch: "q" });
  assert.ok(tokens.every((token) => token.name !== "up" && token.name !== "down"));
});

test("a double escape yields one escape key", () => {
  const { parser, tokens } = parseAll("\x1b\x1b");
  assert.deepEqual(tokens, [{ name: "escape" }]);
  assert.deepEqual(parser.flush(), [{ name: "escape" }]);
});

test("very long malformed CSI does not hang", () => {
  const parser = new KeyParser();
  const tokens = parser.feed(`\x1b[${"1;".repeat(100)}`);
  assert.equal(tokens[0].name, "escape");
  assert.ok(tokens.length > 1);
  assert.equal(parser.buffer, "");
  assert.doesNotThrow(() => parser.flush());
});

test("tokenMatches compares keybinding names", () => {
  assert.equal(tokenMatches({ name: "ctrl+b" }, "ctrl+b"), true);
  assert.equal(tokenMatches({ name: "ctrl+b" }, "Ctrl+B"), true);
  assert.equal(tokenMatches({ name: "tab" }, "ctrl+b"), false);
  assert.equal(tokenMatches(null, "tab"), false);
  assert.equal(tokenMatches({ name: "tab" }, null), false);
});

test("parses Shift+Enter from the Kitty protocol and modifyOtherKeys", () => {
  assert.deepEqual(parseAll("\x1b[13;2u").tokens.map((token) => token.name), ["shift+enter"]);
  assert.deepEqual(parseAll("\x1b[27;2;13~").tokens.map((token) => token.name), ["shift+enter"]);
  assert.deepEqual(parseAll("\x1b[13u").tokens.map((token) => token.name), ["enter"]);
  assert.deepEqual(parseAll("\x1b[13;5u").tokens.map((token) => token.name), ["ctrl+enter"]);
});

test("decodes the Kitty protocol for control keys, tab and backspace", () => {
  assert.deepEqual(parseAll("\x1b[118;5u").tokens.map((token) => token.name), ["ctrl+v"]);
  assert.deepEqual(parseAll("\x1b[97;5u").tokens.map((token) => token.name), ["ctrl+a"]);
  assert.deepEqual(parseAll("\x1b[9;2u").tokens.map((token) => token.name), ["shift+tab"]);
  assert.deepEqual(parseAll("\x1b[9u").tokens.map((token) => token.name), ["tab"]);
  assert.deepEqual(parseAll("\x1b[127;5u").tokens.map((token) => token.name), ["ctrl+backspace"]);
  assert.deepEqual(parseAll("\x1b[120;3u").tokens.map((token) => token.name), ["alt+x"]);
  const shifted = parseAll("\x1b[65;2u").tokens[0];
  assert.deepEqual(shifted, { name: "char", ch: "A" });
});

test("decodes modifyOtherKeys for the same key space", () => {
  assert.deepEqual(parseAll("\x1b[27;5;118~").tokens.map((token) => token.name), ["ctrl+v"]);
  assert.deepEqual(parseAll("\x1b[27;5;97~").tokens.map((token) => token.name), ["ctrl+a"]);
  assert.deepEqual(parseAll("\x1b[27;2;13~").tokens.map((token) => token.name), ["shift+enter"]);
});
