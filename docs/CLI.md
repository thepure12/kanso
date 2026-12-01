# kanso CLI

`kanso` (workspace package `cli/`, built into one file `cli/dist/kanso.mjs`) talks to a Kanso site with an API
token. Node 22, no runtime dependencies.

## Install

Every Kanso site serves the CLI it was built with, so the version always matches the server:

```bash
curl -fsSL https://kanso.example.org/cli/install.sh | sh     # under a base path: https://host/kanso/cli/install.sh
kanso login --url https://kanso.example.org                    # paste an API token when asked
```

The script needs Node.js 22 or newer and curl or wget. It downloads `<site>/cli/kanso.mjs` into `~/.local/bin/kanso`
(`KANSO_BIN_DIR=<dir>` to put it elsewhere) and prints the version; run it again to update. Without the script:
`curl -fsSL <site>/cli/kanso.mjs -o ~/.local/bin/kanso && chmod +x ~/.local/bin/kanso`. The account page (API
tokens, bots) and the bots panel of a board show these commands with the site filled in. Nothing is published to npm.

The site in the script is `NUXT_PUBLIC_SITE_URL`, else the address the script was fetched from. `pnpm build` (and
so the Docker image and `deploy/install.sh`) builds the CLI before the app and bundles `cli/dist` into the server;
in development run `pnpm --filter kanso-cli build` once, else `/cli/kanso.mjs` answers 404.

From a checkout:

```bash
pnpm --filter kanso-cli build
node cli/dist/kanso.mjs --help
```

## Login

```bash
kanso login --url https://kanso.example.org --token kb_...   # or leave --token out and paste it
kanso whoami
kanso logout
```

The token is checked with `GET /api/me` and stored in `~/.config/kanso/config.json` (mode 600) under a profile
(`--profile`, else `KANSO_PROFILE`, else `default`). `KANSO_URL` and `KANSO_TOKEN` override the stored values.
Every command takes `--json`.

## kanso agent run

A long-running process that runs a command for board events, meant to run as a service (systemd on Linux,
launchd on macOS, Task Scheduler on Windows: [`kanso agent install`](#running-it-as-a-service)). It opens the event stream (`GET /api/events`, see
[API.md](API.md#event-stream)) with the token and starts a run for:

- **card activity** (`--board <ids or names>` with `--activity <kinds>` and/or `--columns <ids or titles>`): for example
  cards created in or moved to "To do". `--columns` alone means `--activity created,moved`. For a move, the column
  is the one the card landed in.
- **agent rules** (only `--board <ids or names>`, with a bot's token): the rules set on the board for that bot, see
  [Agent rules](#agent-rules).
- **notifications** (`--notifications`): unread notifications of the token's user, e.g. a bot that is mentioned in
  a comment or assigned to a card. Each one is marked read after its run (also when the run failed), so it runs
  once. With `--board`, only notifications of those boards.

The command is either your own (`--cmd "<shell command>"`, run with `sh -c`; on Windows with `cmd.exe /d /s /c`,
so write it for cmd or call `powershell -File ...` from it) or the `--claude` preset. Each run
gets:

| Variable | Value |
| --- | --- |
| `KANSO_URL`, `KANSO_TOKEN` | The site and token of the runner (so the command can call the API or `kanso`) |
| `KANSO_BOARD_ID`, `KANSO_CARD_ID` | The card |
| `KANSO_CARD_URL` | Link to the card |
| `KANSO_EVENT` | The activity kind (`created`, `moved`, `commented`, `mentioned`, `assigned`, ...) |
| `KANSO_EVENT_SOURCE` | `activity` or `notification` |
| `KANSO_ACTIVITY_ID` | The activity entry |
| `KANSO_NOTIFICATION_ID` | The notification (notifications only) |
| `KANSO_RULE_ID`, `KANSO_RULE_NAME` | The agent rule (agent rules only) |

and the card as JSON on stdin: `{event, board, column, card, detail, rule?}` (`card` as in `GET /api/boards/:id`,
`detail` as `GET /api/cards/:id`: checklists, comments, links, activity; `event.notification` holds the
notification). A card that is gone by the time the run starts (archived, deleted, snoozed) is skipped. The
command's output goes to the runner's stdout/stderr (the journal under systemd, the log file with `--log-file`).

Options:

| Option | What |
| --- | --- |
| `--concurrency <n>` | Runs at once (1-32, default 1). Never two runs on the same card: later events of a busy card wait |
| `--comment never\|failure\|always` | Comment the exit status on the card (default never) |
| `--timeout <minutes>` | Stop a run after this long (SIGTERM to its process group, SIGKILL 10 s later; Windows: `taskkill /T /F` on its process tree) |
| `--settle <seconds>` | Start a run only once the card has not changed for this long (0-3600, see [Settle](#settle)); agent rules: the rule's own wait wins, default 60 for created/moved/tag added and 0 for assigned/mentioned; otherwise default 0 |
| `--claude` | Run `claude -p` (see below) instead of `--cmd` |
| `--prompt <text>` | With `--claude`: the instructions part of the prompt |
| `--permission-mode <mode>` | With `--claude`: `claude --permission-mode` (e.g. `auto`, `acceptEdits`); Claude keeps its usual tools besides the board |
| `--worktree <repo>` | With `--claude`: run each card in its own git worktree of `<repo>` (see below) |
| `--setup "<command>"` | With `--claude`: shell command run in the worktree (or working directory) before Claude; when it fails, Claude does not run |
| `--log-time` | With `--claude`: log each run's duration on the card as a time entry |
| `--json` | Log lines as JSON on stdout instead of text on stderr |
| `--env-file <file>` | Read `KANSO_URL`, `KANSO_TOKEN` (and `KANSO_CLAUDE_BIN`) from a file of `KEY='value'` lines, over the environment (the macOS and Windows services use it) |
| `--log-file <file>` | Append the runner's log (with timestamps) and the runs' output to the file instead of stdout/stderr; moved to `<file>.1` when over 10 MB at start (the Windows service uses it) |

The runner's own requests (status comments, marking notifications read) carry `x-client-id: kanso-agent`, and the
stream leaves those out, so they never start a run. Changes your command makes through MCP or the API do count:
a command that moves its card into a column the runner follows starts another run.

Reconnects: after a dropped or silent stream (no ping for 70 s) it reconnects after 1 s, doubling up to 60 s, and
reads the unread notifications again. Card activity during a disconnect is not replayed. It stops with exit code 1
when the token is refused (401), not allowed (403), a board is not found or not visible (404, `gone`) or the
parameters are wrong (400); the service manager's restart setting then decides. On SIGINT/SIGTERM it stops listening, sends SIGTERM
to the runs in progress and waits for them (a second signal exits at once).

### Agent rules

Editors set agent rules on the board (board menu "Agent rules"): a name, the bot, the event (card created, card
moved, card tag added, the bot assigned, the bot mentioned in a comment), optionally a column (the card is moved
into / is in it) and a card tag (the card carries it; for "card tag added": the added tag), Markdown instructions,
what happens after the run: move the card to a column (only after a successful run) and comment the exit
status (never, only failures, always), and how long the card must stay unchanged before the run starts (see
[Settle](#settle); empty = `--settle`, else the event's default).

```bash
KANSO_TOKEN=kb_bot... kanso agent run --board $BOARD --claude
```

With only `--board` the runner needs a bot's token (else exit 2) and follows that bot's active rules on those
boards: it subscribes to every kind a rule can need, reads the rules at each (re)connect and again whenever the
board changes (so rules added, edited or paused in the UI apply without a restart), and starts one run per
matching rule. Before a run it checks the loaded card again: still in the rule's column, the tag, the bot really
the one assigned or mentioned, and never an event the bot caused itself (so its own moves and comments do not loop).
With `--claude` the rule's instructions replace `--prompt`; with `--cmd` they are `rule.instructions` on stdin. The
runner's move goes to the end of the column (column rules run) and, like its comments, starts no run. `--comment`
is refused in this mode (the rules set it). Rules are not copied with the board or exported.

### Settle

So that an agent does not take a card someone is still writing (a card is often created with a title only and
described a moment later), a run starts only once the card has stayed unchanged for a while. When an event
matches, the runner reads the card, waits, and reads it again: any new activity (renamed, described, tagged,
commented, ...) by someone other than the runner's own user, or a changed checklist or attachment, starts the
wait again. Then the card and the rule are checked as usual (and the rule is skipped if it was paused or deleted
in the meantime). Several matching events on the same card during the wait end up in one run, for the newest
event. The wait does not take a `--concurrency` slot.

The wait is the rule's own (`settleSeconds`, set in the rule dialog), else `--settle`, else 60 s for `card_created`,
`card_moved` and `tag_added` and 0 for `assigned` and `mentioned` (deliberate actions). Without agent rules
(`--activity`, `--columns`, `--notifications`) it is `--settle`, default 0 (start at once). Text typed into an
open card dialog but not saved yet is not a change the runner can see.

### --claude

`--claude` runs, per event:

```bash
claude -p "<prompt>" --mcp-config <file> --strict-mcp-config --allowedTools mcp__kanso   # card JSON on stdin
```

The MCP config points at `<site>/api/mcp` with the runner's token (written to a temporary file only you can read,
removed when the runner stops); `--strict-mcp-config` keeps a `kanso` server of your own Claude config from taking
its place. The prompt names the event, board, card, column and link, says that the kanso MCP tools read and change
the board, and ends with the instructions: the agent rule's, else `--prompt`, else "do what the card asks, then
comment with a summary; ask in a comment when unclear". `KANSO_CLAUDE_BIN` sets the binary (default `claude`).

Without `--permission-mode` Claude may only use the board's tools. With it (`--permission-mode auto`, ...) the
`--allowedTools` limit goes and Claude also edits files, runs commands and so on, as that mode allows.

The card's attachments are downloaded before each run (into the runner's temporary directory) and listed in the
prompt with their local paths, so Claude reads them without fetching them with the token.

#### A git worktree per card

`--worktree <repo>` makes the runner a coding worker: each card runs in `<repo>/.claude/worktrees/card-<id8>` on
the branch `card/<id8>-<title>` (lower case, at most 40 characters), started from the branch the main checkout of
`<repo>` is on. Later runs on the same card reuse the worktree, or the card's `card/<id8>-*` branch in a new
worktree when it was removed (also after the title changed), so a card that went back for changes continues where
it stopped. The prompt names the worktree, the branch and the main checkout; the run also gets `KANSO_WORKTREE` and
`KANSO_BRANCH`. The runner never commits, merges, pushes or removes worktrees: say what should happen to the branch
in the instructions (commit, comment the branch, merge on approval, ...).

`--setup "<command>"` runs (`sh -c`, same environment) in the worktree before Claude, e.g. to install dependencies;
if it fails, Claude does not run and the run fails with that reason (in the status comment when `--comment` or the
rule asks for one). `--timeout` covers setup and Claude together. `--log-time` logs each run's wall-clock minutes
(rounded up) as a time entry on the card, `kanso agent: agent rule "<name>" (exit 0)`.

```bash
# Claude implements cards of the board's agent rules, one branch per card, five at a time.
kanso agent install --name claude --board Kanso --claude --permission-mode auto \
  --worktree ~/work/repo --setup "cp ~/work/repo/.env . && pnpm install --frozen-lockfile" \
  --log-time --concurrency 5 --timeout 120
```

Use `--cmd` for anything else: your own script gets the same variables and the card JSON.

### Examples

```bash
# Claude works on every card that lands in "To do"; failures are commented on the card.
kanso agent run --board $BOARD --columns "To do" --claude --comment failure

# A bot answers when it is mentioned or assigned, two cards at a time.
KANSO_TOKEN=kb_bot... kanso agent run --notifications --concurrency 2 --cmd ./handle-card.sh
```

`handle-card.sh` reads the card from stdin:

```bash
#!/bin/sh
card=$(cat)
title=$(printf '%s' "$card" | jq -r .card.title)
echo "working on $title ($KANSO_EVENT)"
```

### Running it as a service

`kanso agent install` sets the runner up as a service of your user, so it starts by itself at login and restarts
after failures: a systemd user unit on Linux, a launchd LaunchAgent on macOS, a Task Scheduler task on Windows (no
admin rights on any of them). It takes the same options as `agent run`:

```bash
kanso login --profile triage --url https://kanso.example.org --token kb_bot...   # a bot's token is best (board → Bots)
cd ~/work                                                     # the runs' working directory (or --workdir)
kanso agent install --profile triage --name triage --board Kanso --claude
loginctl enable-linger "$USER"                                # Linux: keep it running while you are logged out
```

The web app builds these commands for you: "Run these rules" in the board's "Agent rules" dialog, or "Run as agent"
next to a bot in the board's "Bots" panel (also offered right after creating a bot token, which it then fills into
`kanso login`). Pick the trigger, Claude or your own command and the options; it only builds text to copy.

Not sure which options you need? `kanso agent setup` (or `kanso agent install` with no options) asks for them on
the terminal, each with a default you take with Enter:

1. **Site and token**: a saved profile, or a site URL and token (checked with `GET /api/me` and saved as a profile).
   It says whether the token is a bot's; a bot's token is recommended. `KANSO_URL`/`KANSO_TOKEN`, when set, are used.
2. **Boards**: picked from the token's boards (numbers, ranges such as `2-4`, or `all`).
3. **Trigger**: the board's agent rules (bot tokens only; shows how many are active for the bot), cards landing in
   columns (picked from the boards' columns, plus the activity kinds, default `created,moved`), or notifications.
4. **What runs**: Claude (what it may touch: only the board, `acceptEdits` or `auto`; a git worktree per card, default
   the git repository you are in; a `--setup` command; `--log-time`; `--prompt` outside rules mode) or a `--cmd`.
5. **Limits**: concurrency, timeout, `--comment` (outside rules mode), service name (default from the board name,
   `none` for plain `kanso-agent`), working directory.
6. **Summary**: prints the equivalent `kanso agent install ...` command (for scripts and other machines), then
   installs it, shows a dry run, or stops.

The wizard only builds the options: the install below checks them like typed ones. It needs a terminal; without one
(or with `--json`) it stops with a usage error, and Ctrl+C or Ctrl+D cancels without changing anything.

It checks the options and the token like `agent run` (boards, columns, agent rules need a bot), then:

- writes `~/.config/kanso/agent-<name>.env` (`$XDG_CONFIG_HOME` is honoured; mode 600, on Windows an ACL for you
  alone through `icacls`) with `KANSO_URL` and `KANSO_TOKEN` of the chosen profile (or `KANSO_URL`/`KANSO_TOKEN`), so
  the token never appears in the service definition or on a command line;
- writes the service with the absolute paths of `node` and the `kanso` script and boards and columns as ids (names
  in a comment), and starts it:

| System | Service | Log | Commands it runs |
| --- | --- | --- | --- |
| Linux | `~/.config/systemd/user/kanso-agent-<name>.service`: `EnvironmentFile=` the env file, a `PATH` with node's and `claude`'s directories first, `Restart=on-failure`, `KillMode=mixed` (runs get SIGTERM from the runner first) | journal (`journalctl --user -u kanso-agent-<name>`) | `systemctl --user daemon-reload`, `enable`, `restart`; says when linger is off |
| macOS | `~/Library/LaunchAgents/org.kanso.agent-<name>.plist`: `RunAtLoad`, `KeepAlive` while the exit is not clean (30 s apart), `PATH` as on Linux, `agent run --env-file <env file>` | `~/Library/Logs/kanso/agent-<name>.log` | `launchctl bootout` (an earlier version), `enable`, `bootstrap gui/<uid>` |
| Windows | Task Scheduler task `kanso-agent-<name>` from `~/.config/kanso/agent-<name>.task.xml`: at your logon, as you with limited rights (`InteractiveToken`, `LeastPrivilege`), no time limit, restarted every minute after a failure, `agent run --env-file <env file> --log-file <log>` | `%LOCALAPPDATA%\kanso\logs\agent-<name>.log` | `icacls` (the env file), `schtasks /Create /XML`, `/End`, `/Run` |

`--name` tells several agents apart (without it: `kanso-agent`, `agent.env`). Run `install` again with new
options to change an agent (it restarts it). `--dry-run` prints the files (token masked) and the commands and changes
nothing; when the service manager is not reachable (no systemd user manager in most containers, an ssh session on a
Mac without a GUI login) it prints the same and writes nothing. With `--claude`, `claude` must be on `PATH` (or
`KANSO_CLAUDE_BIN`) and logged in for the same user; on Windows `claude.exe` (the native install) or an npm
`claude.cmd` (run through node and the script it names, never through cmd.exe). The service pins the current `node`
binary: after moving to another Node version (nvm), run `install` again.

Managing installed agents, on every system:

```bash
kanso agent ls                                  # installed agents and their state
kanso agent status --name triage                # running / stopped / failed, pid, last exit code
kanso agent logs --name triage --lines 100      # the last lines of its log
kanso agent stop|start|restart --name triage
kanso agent uninstall --name triage             # stops, removes the service and the env file (the log stays)
journalctl --user -u kanso-agent-triage -f      # Linux: follow the log (macOS: tail -f the log file)
```

On Windows the task runs `node.exe` in your session; Task Scheduler expands `%VARIABLES%` in a task's arguments,
so `install` refuses `%` and line breaks in the options there (put such commands into a script). `stop` (`schtasks
/End`) ends the runner at once, without waiting for runs in progress. Not tried yet on real macOS and Windows
machines: please report what does not work.

`uninstall` does not revoke the token; revoke it in Kanso when nothing else uses it.

### Managing agents in the browser

`kanso agent serve` starts a small web page for the agents installed for your user, on Linux (systemd), macOS
(launchd) and Windows (Task Scheduler) alike; it uses the same service layer as `kanso agent install` and
`kanso agent ls|status|start|stop|restart|logs`:

```bash
kanso agent serve                      # http://127.0.0.1:7878/#token=...  (Ctrl+C stops it)
kanso agent serve --port 8080 --open   # another port, and open the browser
```

The page lists every installed agent with its state (running, stopped, failed, with the manager's detail such as
the pid or last exit code), what it runs, its trigger, boards and columns (names from the comments install wrote),
site, working directory and log file, never the token. Per agent: Start, Stop, Restart, Logs (journald on Linux,
the log file on macOS and Windows; 100 to 2000 lines, followed every 3 s) and Uninstall (asks first; same as
`kanso agent uninstall`, the token stays valid). The list refreshes every 5 s. Installing and changing agents stays
with `kanso agent install` / `setup`.

#### In the background

```bash
kanso agent serve --install            # a service that starts at login; prints the link
kanso agent serve --install --port 8080 --open
kanso agent serve --url                # the link again (with --open: open it)
kanso agent serve --uninstall          # stop and remove it (the agents keep running)
```

`--install` writes `~/.config/kanso/serve.json` (port, address and an access token that stays the same across
restarts and re-installs, so a bookmark keeps working; only you may read it) and a service of the same kind as the
agents': systemd user unit `kanso-serve.service`, LaunchAgent `org.kanso.serve` (log
`~/Library/Logs/kanso/serve.log`) or scheduled task `kanso-serve` (log `%LOCALAPPDATA%\kanso\logs\serve.log`).
It runs `kanso agent serve --service`, which reads that file and keeps the token out of its log. `--dry-run` shows
the files and commands. To get a new token, delete `serve.json` and run `--install` again. On Linux the service
stops when you log out unless linger is on (`loginctl enable-linger`).

The server runs commands as you, so it is locked down:

- it listens on `127.0.0.1` only (`--host` changes that, with a warning: plain HTTP, the token is all that guards it);
- every API request needs the random access token from the printed URL (in the `#` fragment, so it never reaches a
  request line or a log; the page keeps it in `sessionStorage` for the tab and sends it as `Authorization: Bearer`);
  a new token every start in the foreground, a fixed one for the installed service;
- requests with a `Host` other than `127.0.0.1`, `localhost`, `[::1]`, `kanso.local` (or the `--host` address) get
  421, against DNS rebinding; a foreign `Origin` gets 403; there are no CORS headers;
- the page loads nothing from elsewhere (strict `Content-Security-Policy`, no frames).

From another machine, tunnel instead of opening it up:

```bash
ssh -L 7878:127.0.0.1:7878 server 'kanso agent serve'   # then open the printed URL locally
```

Stopping the agent that runs the card you are on stops that run too.
