// Raw-mode terminal driver: alternate screen, key input, diff rendering, cleanup.
import { writeSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { KeyParser } from "./keys.mjs";
import { renderFrame } from "./render.mjs";
import { defaultTranslator } from "./i18n.mjs";

const ENTER_ALT_SCREEN = "\x1b[?1049h";
const LEAVE_ALT_SCREEN = "\x1b[?1049l";
const BRACKETED_PASTE_ON = "\x1b[?2004h";
const BRACKETED_PASTE_OFF = "\x1b[?2004l";
// Distinguish Shift+Enter from Enter where the terminal supports it. Both
// sequences are ignored by terminals that do not know them.
const KEY_FLAGS_ON = "\x1b[>1u\x1b[>4;2m";
const KEY_FLAGS_OFF = "\x1b[<u\x1b[>4;0m";
const SHOW_CURSOR = "\x1b[?25h";
const HIDE_CURSOR = "\x1b[?25l";
const RESET = "\x1b[0m";
const OSC_ROOT_CLEAR = "\x1b]7501;state=clear\x1b\\";
const ESCAPE_DELAY_MS = 35;

function safeSyncWrite(text) {
  try {
    writeSync(1, text);
  } catch {
    // The terminal is already closed.
  }
}

/**
 * Run the interactive TUI until the user quits or the terminal closes.
 * @returns {Promise<number>} exit code
 */
export function runTui(app, { input = process.stdin, output = process.stdout, syncWrite = safeSyncWrite } = {}) {
  const t = app.t ?? defaultTranslator();
  return new Promise((resolve, reject) => {
    if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== "function" || typeof input.on !== "function") {
      reject(new Error(t("tui.needsTty")));
      return;
    }

    const parser = new KeyParser();
    const decoder = new StringDecoder("utf8");
    let started = false;
    let finished = false;
    let renderScheduled = false;
    let escapeTimer = null;
    let prevLines = null;
    let cursorVisible = false;
    let exitCode = 0;

    const write = (text) => {
      if (!text) return;
      try {
        output.write(text);
      } catch {
        // Ignore writes after the terminal closed.
      }
    };

    const renderNow = () => {
      if (!started) return;
      const columns = Math.max(20, output.columns || 80);
      const rows = Math.max(6, output.rows || 24);
      app.terminalWidth = columns;
      app.pageSize = Math.max(3, rows - 8);
      let frame;
      try {
        frame = renderFrame(app.view(), columns, rows);
      } catch (error) {
        frame = { lines: [t("tui.drawError", { message: error instanceof Error ? error.message : String(error) })], cursor: null };
      }
      let out = "";
      if (!prevLines || prevLines.length !== rows) {
        out += `${RESET}\x1b[2J\x1b[H`;
        prevLines = new Array(rows).fill(null);
      }
      for (let row = 0; row < rows; row += 1) {
        const line = frame.lines[row] ?? "";
        if (prevLines[row] === line) continue;
        out += `\x1b[${row + 1};1H\x1b[2K${line}${RESET}`;
        prevLines[row] = line;
      }
      if (frame.cursor) {
        out += `\x1b[${frame.cursor.row + 1};${Math.max(1, frame.cursor.col + 1)}H`;
        if (!cursorVisible) {
          out += SHOW_CURSOR;
          cursorVisible = true;
        }
      } else if (cursorVisible) {
        out += HIDE_CURSOR;
        cursorVisible = false;
      }
      write(out);
    };

    const scheduleRender = () => {
      if (renderScheduled || finished) return;
      renderScheduled = true;
      setImmediate(() => {
        renderScheduled = false;
        renderNow();
      });
    };

    const handleToken = (token) => {
      if (finished || !token) return;
      try {
        app.handleKey(token);
      } catch (error) {
        app.toast = {
          text: t("tui.error", { message: error instanceof Error ? error.message : String(error) }),
          tone: "error",
          expiresAt: Date.now() + 4000,
        };
      }
      scheduleRender();
    };

    const flushEscape = () => {
      escapeTimer = null;
      for (const token of parser.flush()) handleToken(token);
    };

    const onData = (chunk) => {
      if (finished) return;
      const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
      const tokens = parser.feed(text);
      if (escapeTimer) {
        clearTimeout(escapeTimer);
        escapeTimer = null;
      }
      for (const token of tokens) {
        handleToken(token);
        if (finished) return;
      }
      if (parser.buffer.length > 0) {
        escapeTimer = setTimeout(flushEscape, ESCAPE_DELAY_MS);
        escapeTimer.unref?.();
      }
    };

    const onResize = () => {
      prevLines = null;
      scheduleRender();
      if (app.running) app.requestTick();
    };

    const onEnd = () => finish(0);

    const onOutputError = () => finish(0);

    const onSignal = (signal) => {
      const codes = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
      finish(codes[signal] ?? 0);
    };

    const exitGuard = () => {
      if (finished || !started) return;
      // Last resort: make sure the terminal is usable again and OSC is cleared.
      let tail = "";
      try {
        app.stop();
      } catch {
        // Ignore.
      }
      tail += `${RESET}${SHOW_CURSOR}${BRACKETED_PASTE_OFF}${LEAVE_ALT_SCREEN}${OSC_ROOT_CLEAR}`;
      syncWrite(tail);
      finished = true;
    };

    function finish(code = 0) {
      if (finished) return;
      finished = true;
      exitCode = code;
      started = false;
      if (escapeTimer) clearTimeout(escapeTimer);
      if (app.timer) {
        clearTimeout(app.timer);
        app.timer = null;
      }
      app.onUpdate = null;
      input.off("data", onData);
      input.off("end", onEnd);
      output.off("resize", onResize);
      output.off("error", onOutputError);
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
      process.off("SIGHUP", onSighup);
      process.off("exit", exitGuard);
      if (escapeTimer) clearTimeout(escapeTimer);
      escapeTimer = null;
      try {
        input.setRawMode(false);
      } catch {
        // Ignore.
      }
      try {
        input.pause();
      } catch {
        // Ignore.
      }
      try {
        app.stop();
      } catch {
        // Ignore.
      }
      write(`${RESET}${SHOW_CURSOR}${BRACKETED_PASTE_OFF}${KEY_FLAGS_OFF}${LEAVE_ALT_SCREEN}`);
      // Quitting must always win: a hanging socket or fetch must not keep the
      // terminal hostage after the user pressed the quit key.
      setTimeout(() => process.exit(exitCode), 1500).unref?.();
      resolve(exitCode);
    }

    const onSigint = () => onSignal("SIGINT");
    const onSigterm = () => onSignal("SIGTERM");
    const onSighup = () => onSignal("SIGHUP");

    app.quitHandler = () => finish(0);
    app.onUpdate = scheduleRender;

    try {
      input.setRawMode(true);
      input.resume();
      input.on("data", onData);
      input.on("end", onEnd);
      input.on("error", onEnd);
      output.on("resize", onResize);
      output.on("error", onOutputError);
      process.on("SIGINT", onSigint);
      process.on("SIGTERM", onSigterm);
      process.on("SIGHUP", onSighup);
      process.on("exit", exitGuard);
      write(`${ENTER_ALT_SCREEN}${HIDE_CURSOR}${BRACKETED_PASTE_ON}${KEY_FLAGS_ON}${RESET}\x1b[2J\x1b[H`);
      cursorVisible = false;
      started = true;
      renderNow();
    } catch (error) {
      finished = true;
      reject(error);
      return;
    }

    // First poll runs after the first frame is visible.
    Promise.resolve()
      .then(() => app.start())
      .then(() => scheduleRender())
      .catch(() => scheduleRender());
  });
}
