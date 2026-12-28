import test from "node:test";
import assert from "node:assert/strict";
import {
  BEL,
  KINDS,
  OSC_INTRO,
  Osc7501Reporter,
  ST,
  STATES,
  encodeClear,
  encodeQuery,
  encodeReport,
  encodeText,
  isValidId,
  parseFeatureReply,
  reportBody,
  singleLine,
  truncateUtf8,
} from "../src/osc7501.mjs";

const b64 = (text) => Buffer.from(text, "utf8").toString("base64");

test("encodeReport writes the OSC 7501 frame with ST", () => {
  const frame = encodeReport({ state: "idle", msg: "Listo" });
  assert.equal(frame, `${OSC_INTRO}state=idle:msg=${b64("Listo")}${ST}`);
  assert.equal(frame.endsWith("\x1b\\"), true);
  assert.equal(BEL, "\x07");
});

test("encodeReport maps state, kind, progress, app, title and msg", () => {
  const frame = encodeReport({
    state: "blocked",
    id: "ag-1/child",
    kind: "question",
    progress: 40,
    app: "openbot",
    title: "Ada",
    msg: "¿Build?",
  });
  const body = frame.slice(OSC_INTRO.length, -ST.length);
  const pairs = Object.fromEntries(
    body.split(":").map((part) => {
      const index = part.indexOf("=");
      return [part.slice(0, index), part.slice(index + 1)];
    }),
  );
  assert.deepEqual(pairs, {
    state: "blocked",
    id: "ag-1/child",
    kind: "question",
    progress: "40",
    app: "openbot",
    title: b64("Ada"),
    msg: b64("¿Build?"),
  });
});

test("reportBody omits kind and progress when they do not apply", () => {
  assert.equal(reportBody({ state: "idle", kind: "permission", progress: 50 }), "state=idle");
  assert.equal(reportBody({ state: "done", progress: 100 }), "state=done");
  assert.equal(reportBody({ state: "working", kind: "question", progress: 10 }), "state=working:progress=10");
  assert.equal(reportBody({ state: "blocked", kind: "unknown" }), "state=blocked");
  assert.equal(reportBody({ state: "working", progress: 101 }), "state=working");
  assert.equal(reportBody({ state: "working", progress: 1.5 }), "state=working");
  assert.equal(reportBody({ state: "blocked", kind: "auth" }), "state=blocked:kind=auth");
});

test("reportBody drops an invalid app and accepts the allowed characters", () => {
  assert.equal(reportBody({ state: "idle", app: "bad app" }), "state=idle");
  assert.equal(reportBody({ state: "idle", app: "a".repeat(33) }), "state=idle");
  assert.equal(reportBody({ state: "idle", app: "A-z_0.9+" }), "state=idle:app=A-z_0.9+");
});

test("reportBody rejects unknown states and invalid record ids", () => {
  assert.equal(reportBody({ state: "running" }), null);
  assert.equal(reportBody(null), null);
  assert.equal(reportBody({ state: "working", id: "a".repeat(33) }), null);
  assert.equal(reportBody({ state: "working", id: "a/b/c/d/e/f/g/h/i" }), null);
  assert.equal(reportBody({ state: "working", id: "" }), null);
  assert.equal(reportBody({ state: "working", id: "bad id" }), null);
  assert.equal(reportBody({ state: "working", id: "a/../b" }), null);
  assert.equal(reportBody({ state: "working", id: "ok/seg_1+x".slice(0, 8) }), "state=working:id=ok/seg_1");
});

test("isValidId follows segment rules", () => {
  assert.equal(isValidId("ag-0123456789"), true);
  assert.equal(isValidId("a/b/c"), true);
  assert.equal(isValidId(""), false);
  assert.equal(isValidId(42), false);
  assert.equal(isValidId("a".repeat(128)), false);
  assert.equal(isValidId(`${"a".repeat(32)}/${"b".repeat(32)}/${"c".repeat(32)}`), true);
  assert.equal(isValidId(Array(9).fill("a").join("/")), false);
});

test("encodeClear encodes root and child clears", () => {
  assert.equal(encodeClear(), `${OSC_INTRO}state=clear${ST}`);
  assert.equal(encodeClear("ag-1"), `${OSC_INTRO}state=clear:id=ag-1${ST}`);
  assert.equal(encodeClear("bad id"), null);
});

test("encodeQuery builds the feature query", () => {
  assert.equal(encodeQuery(), `${OSC_INTRO}?${ST}`);
});

test("parseFeatureReply reads capability pairs", () => {
  assert.deepEqual(parseFeatureReply("?"), { states: [...STATES], kinds: [...KINDS] });
  assert.deepEqual(parseFeatureReply("?:states=idle,working,clear,bogus:kinds=permission,question\n"), {
    states: ["idle", "working"],
    kinds: ["permission", "question"],
  });
  assert.deepEqual(parseFeatureReply("?:unknown=1"), { states: [...STATES], kinds: [...KINDS] });
  assert.equal(parseFeatureReply("state=idle"), null);
  assert.equal(parseFeatureReply(null), null);
});

test("singleLine removes control characters and collapses whitespace", () => {
  assert.equal(singleLine("  hola\x1b[31m\r\n\tmundo\x07\x9b  "), "hola [31m mundo");
  assert.equal(singleLine(undefined), "");
});

test("truncateUtf8 never splits a code point", () => {
  const text = "ñ".repeat(10); // 2 bytes each
  assert.equal(truncateUtf8(text, 5), "ññ");
  assert.equal(truncateUtf8("abc", 5), "abc");
  assert.equal(truncateUtf8("😀😀", 4), "😀");
  assert.equal(truncateUtf8("😀😀", 3), "");
});

test("encodeText sanitizes, encodes and truncates msg and title", () => {
  assert.equal(encodeText("  ", 10, 20), null);
  assert.equal(encodeText("hola\x00mundo", 100, 200), Buffer.from("hola mundo").toString("base64"));
  const long = "ñ".repeat(2000); // 4000 bytes, 4000 chars > 2048
  const msg = encodeText(long, 2048, 2732);
  assert.ok(msg.length <= 2732);
  const decoded = Buffer.from(msg, "base64").toString("utf8");
  assert.equal(decoded.includes("\ufffd"), false);
  assert.equal(Buffer.byteLength(decoded, "utf8") <= 2048, true);
  const title = encodeText("x".repeat(500), 192, 256);
  assert.equal(Buffer.from(title, "base64").toString("utf8").length, 192);
  assert.ok(title.length <= 256);
});

test("encodeReport keeps the whole frame within 4096 bytes", () => {
  const frame = encodeReport({ state: "working", title: "t".repeat(500), msg: "m".repeat(5000) });
  assert.ok(frame);
  assert.ok(Buffer.byteLength(frame, "utf8") <= 4096);
  assert.ok(frame.length < 4096);
});

class Collector {
  constructor() {
    this.frames = [];
  }
  write(frame) {
    this.frames.push(frame);
  }
}

test("reporter suppresses unchanged records and writes changes", () => {
  const out = new Collector();
  const reporter = new Osc7501Reporter({ write: (frame) => out.write(frame), app: "openbot" });
  assert.equal(reporter.report({ state: "working", msg: "Trabajando" }), true);
  assert.equal(reporter.report({ state: "working", msg: "Trabajando" }), false);
  assert.equal(out.frames.length, 1);
  assert.equal(out.frames[0], encodeReport({ state: "working", msg: "Trabajando", app: "openbot" }));
  assert.equal(reporter.report({ state: "idle", msg: "Listo" }), true);
  assert.equal(out.frames.length, 2);
  assert.equal(reporter.framesSent, 2);
});

test("reporter deduplicates each child record separately", () => {
  const out = new Collector();
  const reporter = new Osc7501Reporter({ write: (frame) => out.write(frame) });
  const root = { state: "working", title: "OpenBot", msg: "1 trabajando" };
  assert.equal(reporter.report({ ...root }), true);
  assert.equal(reporter.report({ ...root }), false);
  assert.equal(reporter.report({ ...root, id: "ag-1", title: "Ada", state: "working" }), true);
  assert.equal(reporter.report({ ...root, id: "ag-2", title: "Rex", state: "idle", msg: "Listo" }), true);
  assert.equal(reporter.report({ ...root, id: "ag-1", title: "Ada", state: "working" }), false);
  assert.equal(out.frames.length, 3);
  assert.match(out.frames[1], /id=ag-1:/);
});

test("reportAll clears records that disappeared", () => {
  const out = new Collector();
  const reporter = new Osc7501Reporter({ write: (frame) => out.write(frame) });
  const root = { state: "idle", msg: "2 listos" };
  reporter.reportAll([root, { state: "idle", id: "ag-1", title: "Ada" }, { state: "working", id: "ag-2", title: "Rex" }]);
  out.frames.length = 0;
  reporter.reportAll([root, { state: "idle", id: "ag-1", title: "Ada" }]);
  assert.deepEqual(out.frames, [`${OSC_INTRO}state=clear:id=ag-2${ST}`]);
  out.frames.length = 0;
  // Without a root record in the new set, a root clear removes the children too.
  reporter.reportAll([{ state: "idle", id: "ag-1", title: "Ada" }]);
  assert.deepEqual(out.frames, [`${OSC_INTRO}state=clear${ST}`]);
  assert.equal(reporter.lastBodies.size, 0);
});

test("reportAll with keepIds does not clear missing records", () => {
  const out = new Collector();
  const reporter = new Osc7501Reporter({ write: (frame) => out.write(frame) });
  reporter.reportAll([{ state: "idle", id: "ag-1", title: "Ada" }]);
  out.frames.length = 0;
  reporter.reportAll([{ state: "idle", id: "ag-2", title: "Rex" }], { keepIds: true });
  assert.equal(out.frames.length, 1);
  assert.match(out.frames[0], /id=ag-2:/);
});

test("clear writes root once and forgets every record", () => {
  const out = new Collector();
  const reporter = new Osc7501Reporter({ write: (frame) => out.write(frame) });
  reporter.report({ state: "idle" });
  reporter.report({ state: "idle", id: "ag-1", title: "Ada" });
  out.frames.length = 0;
  assert.equal(reporter.clear(), true);
  assert.deepEqual(out.frames, [`${OSC_INTRO}state=clear${ST}`]);
  assert.equal(reporter.clear(), false);
  assert.equal(reporter.clear("ag-1"), false);
  assert.equal(out.frames.length, 1);
  // New reports go out after a clear, and a later clear works again.
  assert.equal(reporter.report({ state: "done", msg: "Listo" }), true);
  assert.equal(reporter.clear(), true);
  assert.equal(out.frames.length, 3);
});

test("clear only writes for tracked child records", () => {
  const out = new Collector();
  const reporter = new Osc7501Reporter({ write: (frame) => out.write(frame) });
  assert.equal(reporter.clear("ag-unknown"), false);
  reporter.report({ state: "idle", id: "ag-1", title: "Ada" });
  out.frames.length = 0;
  assert.equal(reporter.clear("ag-1"), true);
  assert.equal(reporter.clear("ag-1"), false);
  assert.equal(reporter.clear(undefined), true);
  assert.equal(reporter.clear(undefined), false);
  assert.deepEqual(out.frames, [`${OSC_INTRO}state=clear:id=ag-1${ST}`, `${OSC_INTRO}state=clear${ST}`]);
});

test("report with state=clear delegates to clear", () => {
  const out = new Collector();
  const reporter = new Osc7501Reporter({ write: (frame) => out.write(frame) });
  reporter.report({ state: "idle", id: "ag-1", title: "Ada" });
  assert.equal(reporter.report({ state: "clear", id: "ag-1" }), true);
  assert.equal(reporter.report({ state: "clear", id: "ag-1" }), false);
  assert.equal(reporter.report({ state: "clear" }), true);
  assert.equal(out.frames.at(-2), `${OSC_INTRO}state=clear:id=ag-1${ST}`);
  assert.equal(out.frames.at(-1), `${OSC_INTRO}state=clear${ST}`);
});

test("disabled reporter writes nothing and sanitizes its app name", () => {
  const out = new Collector();
  const reporter = new Osc7501Reporter({ write: (frame) => out.write(frame), enabled: false, app: "bad app" });
  assert.equal(reporter.active, false);
  assert.equal(reporter.report({ state: "idle" }), false);
  assert.equal(reporter.clear(), false);
  assert.equal(out.frames.length, 0);
  reporter.setEnabled(true);
  assert.equal(reporter.app, "openbot");
  reporter.report({ state: "idle" });
  assert.equal(out.frames[0], encodeReport({ state: "idle", app: "openbot" }));
  reporter.setEnabled(false);
  assert.equal(reporter.report({ state: "working" }), false);
});

test("reporter ignores invalid records and accepts a custom app", () => {
  const out = new Collector();
  const reporter = new Osc7501Reporter({ write: (frame) => out.write(frame), app: "My-App_1.0+" });
  assert.equal(reporter.report({ state: "bogus" }), false);
  assert.equal(reporter.report({ state: "idle", id: "bad id" }), false);
  assert.equal(reporter.report({ state: "idle" }), true);
  assert.equal(out.frames[0], `${OSC_INTRO}state=idle:app=My-App_1.0+${ST}`);
});

test("invalidate forces the next report to be sent again", () => {
  const out = new Collector();
  const reporter = new Osc7501Reporter({ write: (frame) => out.write(frame) });
  reporter.report({ state: "idle" });
  assert.equal(reporter.report({ state: "idle" }), false);
  reporter.invalidate();
  assert.equal(reporter.report({ state: "idle" }), true);
  assert.equal(out.frames.length, 2);
});
