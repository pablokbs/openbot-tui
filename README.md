# openbot-terminal

> Status: alpha. Remote mode is in active testing; flags and keys may change.

Terminal client for OpenBot. It runs in a multiplexer (Herdr, Rex, tmux, or any
terminal) and shows each agent state, the conversation, and the permissions
that wait for an answer.

The client has two parts:

- **An interactive panel** to chat with agents, answer questions, and approve or
  reject permissions without the desktop application.
- **OSC 7501** (Program Status Protocol, revision 0.4) so the terminal shows
  each agent state per pane: `idle`, `working`, `done`, `blocked`, and `error`.

The client has no dependencies. Local mode uses Node.js 18 or later. Remote
mode uses Node.js 22 or later. You can also use a standalone binary without
Node.js.

The interface is in English by default. Spanish is available with
`--lang es`, the `OPENBOT_TUI_LANG=es` environment variable, or
`"language": "es"` in `config.json`.

## Requirements

- For source use: Node.js 18 or later for local mode, or Node.js 22 or later for
  remote mode.
- For local mode: OpenBot must run, and at least one agent must have **Local
  scripts** enabled. The client reads the automation folder to get the URL and
  the token:

  | System | Folder |
  | --- | --- |
  | macOS | `~/Library/Application Support/OpenBot/automation` |
  | Linux | `$XDG_CONFIG_HOME/OpenBot/automation` or `~/.config/OpenBot/automation` |
  | Windows | `%APPDATA%\OpenBot\automation` |

  If OpenBot does not run, or if no agent has Local scripts enabled, the client
  reports it and does not guess.
- For remote mode: an OpenBot account and an account server with
  `team-relay-v1`. The client requests an email code. It does not use a password
  or the desktop application keys.
- For screenshot paste: on Linux, install `wl-paste` (Wayland) or `xclip`
  (X11). On Windows, use PowerShell. On macOS it works out of the box for a
  file copied in Finder or an image copied as PNG. `brew install pngpaste`
  adds support for every clipboard image flavor (TIFF included).

## Installation

### Standalone binary

The release workflow builds binaries for Linux, macOS, and Windows. Download
the file for your system from the GitHub releases page, mark it executable,
and run it directly:

```sh
chmod +x openbot-terminal-linux-x64
./openbot-terminal-linux-x64 help
```

The binary does not use Node.js. You do not need a `node` prefix.

To build a binary locally, install Bun and run:

```sh
bun run build:binary
./dist/openbot-terminal help
```

### From source

```sh
cd openbot-tui
node openbot-terminal.mjs help
```

To install it as a global command:

```sh
npm install -g .
```

## Use

```sh
# Panel with the agent list, the conversation, and permissions.
openbot-terminal

# One agent per pane, as used in a multiplexer.
openbot-terminal watch Developer

# One read. Exit code 3 when an agent waits for a person.
openbot-terminal status
openbot-terminal status --json

# Only the OSC 7501 records, without the interface.
openbot-terminal osc --once --force-osc

# Interface language.
openbot-terminal --lang es
OPENBOT_TUI_LANG=es openbot-terminal

# Configuration file.
openbot-terminal config path
openbot-terminal config init
openbot-terminal config show
```

### Remote server

The `--server` option uses the OpenBot account, Signal, and the encrypted
`team-relay-v1` relay. You do not need a URL, and the server does not need to
listen on the internet.

```sh
# Start sign-in. OpenBot sends a code to the email address.
openbot-terminal login <email>
openbot-terminal verify <code>

# List the account servers.
openbot-terminal servers

# Panel, status, or watch against a server and an agent.
openbot-terminal --server "<name|id>"
openbot-terminal status --server "<name|id>" --json
openbot-terminal watch "<agent>" --server "<name|id>"
```

You can open more than one panel against different servers and agents. Each
process selects its server with `--server` and its agent with `--agent` or as
the `watch` argument.

The account session and the remote client key are stored separately in the
OpenBot folder with permissions `0600`:

- `~/.config/OpenBot/terminal/remote-auth.json`
- `~/.config/OpenBot/terminal/remote-identity.json`

On macOS and Windows, the client uses the same profile folder as `config.json`.
`OPENBOT_TERMINAL_ACCOUNT_FILE` and `OPENBOT_TERMINAL_IDENTITY_FILE` change
these paths.

### In Herdr, Rex, or tmux

Each pane runs one agent, and the multiplexer shows the state of each agent:

```sh
# tmux: one pane per agent.
tmux new-window -nMovies 'openbot-terminal watch Movies'
tmux new-window -nNews   'openbot-terminal watch News'
tmux new-window -nSales  'openbot-terminal watch Sales'
```

The `watch` command always uses single-agent mode, because it reports state in
the terminal root record.

> **Note about tmux.** tmux does not forward OSC 7501 sequences to the terminal
> that contains it. Herdr and Rex do forward them. With tmux, you see the state
> in the client panel (the header and the sidebar), but not at the window edge.

### With many agents in one panel

The default mode is a panel with the agent list on the left and the selected
agent conversation on the right. `Tab` and `Shift+Tab` change the agent. When
the panel is narrow (less than 68 columns), the list is hidden and only the
conversation remains.

### Thinking and final answers

Assistant `commentary` messages are grouped by turn. The client shows them as one
compact dim grey `⋯ Thinking` block. The block follows the tail of the
commentary inside a fixed window of four lines, so a chatty turn never floods
the screen. The header carries the total line count. Final answers remain
normal assistant messages. This matches the desktop application projection.

### Screenshot paste

Press `Ctrl+V` in the panel to read an image from the clipboard. The client adds
it as a pending attachment. Press `Enter` to upload the attachment and send it
with the message. You can send an image without text. To remove the last pending
attachment when the input is empty, press `Backspace`.

On macOS, `Ctrl+V` picks the image up in three ways: a file copied in Finder
(Cmd+C on the screenshot file), an image copied as PNG, or `pngpaste` for any
clipboard image flavor. A file reference pastes the file itself, so the pending
attachment keeps the original file name.

Screenshot attach is available in remote mode. The client uploads the image
over the encrypted relay and sends the attachment draft ID with the message. In
local mode, the client reports a clear error because the local automation API
does not have an attachment route.

An image path typed or pasted into the draft also becomes an attachment. Quote
the path when it has spaces: `screenshot '/Users/me/Captura 1.png'`. The client
reads the file on Enter and sends it instead of the text.

The limit is 25 MB per screenshot. The image must be PNG, JPEG, WebP, GIF, or
BMP. For tests and scripts, set `OPENBOT_TUI_CLIPBOARD_IMAGE` to an image path
to override the system clipboard reader.

## Connection

In remote mode the client keeps one session per server. If the relay drops (a
network blip, or another client that takes the session), the client tells you
and reconnects on its own with growing patience. Requests that fail during the
drop retry once the connection is back.

When an agent opens a wait for a teammate's answer, the panel shows it in the
agent list and as a dim note in the conversation.

## Keys

| Key | Action |
| --- | --- |
| `Tab` / `Shift+Tab` | Next or previous agent |
| `Ctrl+B` | Show or hide the agent panel |
| `PgUp` / `PgDn` | Scroll the conversation |
| `Alt+↑` / `Alt+↓` | Scroll one line |
| `Ctrl+G` | Show postponed questions |
| `Ctrl+A` | Show postponed permissions |
| `Ctrl+V` | Paste a screenshot from the clipboard |
| `Enter` | Send the message |
| `Shift+Enter` / `Ctrl+J` / `Alt+Enter` | New line in the message |
| `↑` / `↓` | Sent message history |
| `Ctrl+U` / `Ctrl+K` | Delete to the start or end of the line |
| `Ctrl+W` | Delete the previous word |
| `Ctrl+C` / `Ctrl+Q` | Quit |

In a question, `↑` and `↓` choose, `1` to `9` answer, `Space` marks an option
(multiple-choice question), and `Enter` sends. `Esc` postpones the question.

In a permission, `A` approves, `R` rejects, and `Esc` postpones.

You can change all keys in `config.json` (see `keys`).

## Configuration

The file is in the OpenBot profile folder:

| System | Path |
| --- | --- |
| macOS | `~/Library/Application Support/OpenBot/terminal/config.json` |
| Linux | `$XDG_CONFIG_HOME/OpenBot/terminal/config.json` or `~/.config/OpenBot/terminal/config.json` |
| Windows | `%APPDATA%\OpenBot\terminal\config.json` |

Use `--config <file>` or the `OPENBOT_TERMINAL_CONFIG` environment variable to
change it. `openbot-terminal config init` creates a file with the default
values, and `openbot-terminal config show` shows the effective configuration.

| Option | Default | What it does |
| --- | --- | --- |
| `intervalMs` | `1000` | Time between status requests (250 to 60000). |
| `layout` | `auto` | `auto`, `dashboard`, or `single`. `auto` selects by width. |
| `sidebarWidth` | `30` | Agent panel width (18 to 60). |
| `theme` | `default` | `default`, `contrast`, or `mono`. |
| `color` | `true` | `false` removes colors. `NO_COLOR=1` also removes them. |
| `language` | `en` | Interface language: `en` or `es`. |
| `colors` | `{}` | Colors by role, for example `{"working": "cyan"}`. |
| `glyphs` | see example | Symbols that show the state. |
| `labels` | see example | Interface text. |
| `osc.enabled` | `true` | `false` does not emit OSC 7501. |
| `osc.app` | `openbot` | Program identifier in the records. |
| `osc.title` | `""` | Root record title. An empty value uses the agent name or "OpenBot". |
| `osc.agents` | `true` | `false` emits only the root record, without one record per agent. |
| `keys` | see example | Interface keys. |
| `transcriptLimit` | `200` | Number of messages to keep (20 to 2000). |
| `readonly` | `false` | `true` does not send messages or answer questions or permissions. |

A complete example is in [`config.example.json`](config.example.json).

Unknown options or options with the wrong type do not break the client. The
client writes a warning to standard error and uses the default value.

## OSC 7501

The client writes OSC 7501 sequences so the terminal knows what each agent
does.

| OpenBot state | OSC record | Notes |
| --- | --- | --- |
| `ready` | `idle` | `msg=Ready to work` |
| `working` | `working` | `msg=Working` |
| `queued` | `working` | `msg=Queued (N)` |
| `needs-person` for a permission | `blocked` with `kind=permission` | `msg=Permission: <command>` |
| `needs-person` for a question | `blocked` with `kind=question` | `msg=Question: <text>` |
| `needs-person` for the browser | `blocked` with `kind=permission` | `msg=Needs browser action in OpenBot` |
| Turn finished | `done` | `msg` with the last answer |
| Failed delivery | `error` | `msg` with the reason |

With the Spanish interface (`--lang es`), these messages use Spanish text.

In panel mode, there is one root record (the aggregate state of all agents)
and one child record per agent (`id=ag-<hash>`). The root record has
`app=openbot`, and the children inherit it. In `watch` mode, there is one root
record with `title=OpenBot · <agent>`.

On exit, the client sends `state=clear` to delete the records.

Important details:

- The client does not use feature detection. It sends the records without
  asking, as the protocol permits.
- The client does not repeat records that did not change.
- `msg` and `title` use base64 and contain no control characters.
- Agent identifiers are hashed to 10 characters because the protocol limits
  each segment to 32 bytes.
- *Detached* questions (questions that do not block the turn) do not block the
  client and do not open the panel alone. Use `Ctrl+G` to see them.

### Manual check

```sh
openbot-terminal osc --once --force-osc | cat -v
```

## Conversation history

On a remote server, the client reads history with
`GET /v1/agents/:agentId/conversation-page` and requests older pages up to the
message limit in the configuration. Pending questions and permissions come from
the agent state that the server sends.

In local mode, the client uses
`GET /v1/agents/:agentId/conversation?limit=N` if the server provides it. If the
route does not exist, the client does not fail. It uses only the conversation
from this session and shows a dim line above the chat. In that case, you see
what you sent and what each delivery returned, not the full history.

## Common problems

**"OpenBot is not running, or no agent has Local scripts enabled".**
The `url` and `token` files are missing from the automation folder. Open OpenBot
and enable Local scripts for the agent.

**"No agents have Local scripts enabled".**
The API responds, but the agent list is empty.

**The terminal does not show the state.**
Check that the terminal supports OSC 7501 (Herdr and Rex do). With tmux, the OSC
sequences do not leave the multiplexer.

**The chat is cut off.**
The panel calculates the agent list width. Decrease it with
`--sidebar-width 22` or set `layout: "single"`.

**"Your version of OpenBot does not expose this agent's history".**
This is expected when the conversation read route is missing.

**The client writes nothing to standard output.**
`status` and `osc` write to standard output. Configuration warnings go to
standard error.

**A clipboard error occurs.**
Install the clipboard tool for your system (`wl-paste`, `xclip`, or
`pngpaste`). In local mode, screenshot attach is not supported.

## Tests

```sh
node --test test/*.test.mjs
node --test poc/remote-transport.test.mjs
```

The tests use a fake Local scripts server and a fake account, Signal, relay, and
remote host network. They do not need a running OpenBot. The suite has unit
tests, remote upload tests, clipboard tests, locale tests, and a pseudo-terminal
integration test that checks the alternate screen, the keys, and the OSC
records. The pseudo-terminal test needs `node` in `PATH`.

## License

PolyForm Noncommercial 1.0.0, the same as the rest of OpenBot.
