#!/usr/bin/env node
// openbot-terminal: launcher. See README.md.
import { main } from "./src/cli.mjs";

const code = await main(process.argv.slice(2), {
  // The TUI must exit at once after it restores the terminal, even if a poll is in flight.
  exit: (value) => process.exit(value),
});
process.exitCode = code;
