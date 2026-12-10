# Flora CLI Reference

> **Invocation note:** Due to an upstream Colibri packed-binary issue (`jalatodeguerra/Colibri#190`), run CLI commands from the repository root with `colibri run . -- <command> [options]` until resolved upstream.

---

## Global Options

All subcommands accept `--home` and `--no-auto-daemon` (or `--help` / `-h`):

| Option / Flag | Description |
|---|---|
| `--home <dir>` | Override Flora home directory (default: `FLORA_HOME` or `~/.flora`). |
| `--no-auto-daemon` | Do not auto-start local `florad` when unreachable (same as `FLORA_NO_AUTO_DAEMON=1`). |
| `--version`, `-V` | Print Flora CLI version and exit. |
| `--help`, `-h` | Show top-level help (or subcommand help for `bot`, `room`, `daemon`, `egress`, `connector`, `peer`, `doctor`). |

---

## Workspace, Daemon & Diagnostics

### `init`

Initialize a Flora home directory (`config.toml`, `USER.md`, `rules.toml`, `daemon.token`, `flora.db`) and bootstrap the `chief` coordinator bot.

```bash
flora init [--home <dir>]
```

### `daemon`

Manage the `florad` HTTP/1.1 + SSE daemon process.

| Command | Flags & Options | Description |
|---|---|---|
| `flora daemon start` | `[--host <addr>] [--port <port>] [--token <token>] [--remote] [--home <dir>]` | Start `florad` in the foreground (default bind: `127.0.0.1:7420` local, `0.0.0.0:7420` with `--remote`; `--port 0` binds an ephemeral port). `--remote` requires `--token` or `FLORA_API_TOKEN`. |
| `flora daemon stop` | `[--home <dir>]` | Gracefully shut down the active `florad` via `POST /v1/shutdown`. |
| `flora daemon status` | `[--home <dir>]` | Query `GET /v1/health` and display remote profile, version, mode, `bots_count`, and local PID. |

### `doctor`

Run pre-flight diagnostics across workspace files, SQLite database, provider keys, egress config, connectors, bridges, memory provider, browser bridge, and federation peers.

| Command | Flags & Options | Description |
|---|---|---|
| `flora doctor` | `[--json] [--ping-peers] [--home <dir>]` | Print human-readable diagnostic report (`--json` emits structured JSON; `--ping-peers` actively probes `GET /v1/health` on every registered peer). |

### `remote`

Manage local and remote `florad` connection profiles in `config.toml`.

| Command | Flags & Options | Description |
|---|---|---|
| `flora remote add <name> <url>` | `[--token <T>] [--token-env <ENV>] [--home <dir>]` | Save a remote `florad` profile with an inline bearer token or env var name. |
| `flora remote use <name>` | `[--home <dir>]` | Switch `active_remote` to `<name>` (`local` switches back to local `florad`). |
| `flora remote list` | `[--home <dir>]` | List configured remote profiles and indicate the active profile (`*`). |

---

## Authentication & Model Catalog

### `auth`

Configure and inspect LLM provider credentials (`command-code`, `opencode-go`, `openrouter`, `deepseek`, or custom BYOK IDs).

| Command | Flags & Options | Description |
|---|---|---|
| `flora auth set <provider> <api_key>` | `[--home <dir>]` | Save `<api_key>` for `<provider>` in `<home>/config.toml`. The web UI does the same via `PUT /v1/providers/:id/key`. |
| `flora auth list` | `[--home <dir>]` | List providers, wire protocol, credential source (`config.toml`, `env:...`, `~/.commandcode/auth.json`), and masked keys. |

### `models`

Search cached provider models or refresh live `/models` catalogs from configured providers.

| Command | Flags & Options | Description |
|---|---|---|
| `flora models list` | `[--provider <P>] [--search <Q>] [--home <dir>]` | Search cached models in SQLite (`GET /v1/models`). |
| `flora models refresh` | `[--provider <P>] [--home <dir>]` | Fetch live `/models` metadata from configured providers (`POST /v1/models/refresh`). |

---

## Bots & Conversations

### `bot`

Create, inspect, configure, and delete specialist or coordinator bots.

| Command | Flags & Options | Description |
|---|---|---|
| `flora bot create <name>` | `[--model <M>] [--fast-model <F>] [--role <R>] [--toolset <T>] [--engine native\|acp] [--harness <H>] [--workspace <W>] [--policy strict\|balanced\|auto] [--home <dir>]` | Create a bot. Toolsets: `readonly`, `coding`, `research`, `ops`, `coordinator`. |
| `flora bot list` | `[--home <dir>]` | List configured bots with role, engine, model, approval policy, and ID. |
| `flora bot set-model <bot> <model>` | `[--home <dir>]` | Update the model (or `@alias`) for a single bot. |
| `flora bot set-model <model>` | `[--role <R> \| --bots <a,b> \| --room <R> \| --all] [--home <dir>]` | Bulk-update models across bots matching a role, explicit list, room, or all bots. |
| `flora bot set-role <bot> <role>` | `[--toolset <ts>] [--sync-model] [--keep-toolset] [--home <dir>]` | Update a bot's role (`lead`, `implementer`, `reviewer`, `tester`, `researcher`, `observer`), syncing its toolset by default unless `--keep-toolset` or `--toolset` is given, and optionally syncing its model (`--sync-model`). |
| `flora bot skills <bot>` | `[--home <dir>]` | List `SKILL.md` skills installed under `<bot>`'s profile directory. |
| `flora bot delete <bot>` | `[--home <dir>]` | Delete a bot (`DELETE /v1/bots/:id`). |

### `chat`, `send`, `resume`

Interact with bots via streaming SSE turns and resume human-handoff threads.

| Command | Flags & Options | Description |
|---|---|---|
| `flora chat [bot]` | `[--thread <T>] [--model <M>] [--no-auto-daemon] [--home <dir>]` | Start an interactive streaming chat REPL (defaults to `coordinator_bot`, usually `chief`). |
| `flora send <bot> <prompt...>` | `[-m\|--model <M>] [--thread <T>] [--no-auto-daemon] [--home <dir>]` | Send a single prompt and stream SSE output to stdout. Set `FLORA_NON_INTERACTIVE=1` to skip inline approval/handoff prompts. |
| `flora resume <thread-id> [note...]` | `[--home <dir>]` | Resume a thread paused in `handoff_required` state (optionally appending a human note). |

---

## Groups, Rooms, Tasks, Blackboard & Standups

### `group`

Manage project Room Groups and spawn multi-room teams from TOML blueprints (`fullstack-squad`, `research-desk`, `security-audit`, or `<home>/blueprints/<name>.toml`).

| Command | Flags & Options | Description |
|---|---|---|
| `flora group list` | `[--home <dir>]` | List room groups, repo paths, and USD/token budget limits. |
| `flora group create <name>` | `[--repo <R>] [--desc <D>] [--budget-usd <U>] [--budget-tokens <T>] [--home <dir>]` | Create an empty room group with optional git repository path and budgets. |
| `flora group spawn <name>` | `--blueprint <bp> [--repo <R>] [--home <dir>]` | Spawn a group, rooms, bots, and starter blackboard docs from a blueprint. |
| `flora group delete <name>` | `[--home <dir>]` | Delete a room group. |

### `room`

Manage multi-bot rooms and join live streaming room discussions (`<room-ref>` accepts room ID, `group:#name`, `group/name`, `group:name`, or `#name`).

| Command | Flags & Options | Description |
|---|---|---|
| `flora room list [group]` | `[--home <dir>]` | List rooms (optionally filtered by group). |
| `flora room create <group> <name>` | `[--lead <B>] [--purpose <P>] [--max-hops <N>] [--budget-usd <U>] [--home <dir>]` | Create a room inside `<group>`. |
| `flora room add-member <room-ref> <bot>` | `[--role <R>] [--home <dir>]` | Add `<bot>` to `<room-ref>` with an optional role (`coordinator`, `lead`, `implementer`, `reviewer`, `tester`, `researcher`, `observer`). |
| `flora room remove-member <room-ref> <bot>` | `[--home <dir>]` | Remove `<bot>` from `<room-ref>`. |
| `flora room set-role <group/room> <bot> <role>` | `[--home <dir>]` | Update `<bot>`'s room-scoped role (`lead`, `implementer`, `reviewer`, `tester`, `researcher`, `observer`, `member`) via `POST /v1/rooms/:id/members`. |
| `flora room pause <room-ref>` | `[--home <dir>]` | Pause automatic bot wakeups in `<room-ref>`. |
| `flora room resume <room-ref>` | `[--home <dir>]` | Resume automatic bot wakeups in `<room-ref>`. |
| `flora room send <room-ref> <message...>` | `[--home <dir>]` | Post a message to `<room-ref>` (supports `@bot` / `@all` mentions). |
| `flora room join <room-ref>` | `[--no-auto-daemon] [--home <dir>]` | Join an interactive live multi-bot room REPL streaming `GET /v1/rooms/:id/stream`. |

### `task`

Manage the shared DAG Task Board and per-task isolated git worktrees.

| Command | Flags & Options | Description |
|---|---|---|
| `flora task list [group]` | `[--status <S>] [--home <dir>]` | List tasks (statuses: `backlog`, `in_progress`, `in_review`, `blocked`, `done`). |
| `flora task create <group> <title>` | `[--room <R>] [--assignee <B>] [--reviewer <R>] [--desc <D>] [--home <dir>]` | Create a task on `<group>`'s board. |
| `flora task status <id> <status>` | `[--home <dir>]` | Update task status; moving to `done` prints any newly unlocked downstream tasks. |
| `flora task dep <id> <depends_on_id>` | `[--home <dir>]` | Add a dependency edge (`<id>` depends on `<depends_on_id>`). |
| `flora task worktree <task-id>` | `[--diff \| --remove] [--home <dir>]` | Provision an isolated git worktree for `<task-id>`, or inspect its git `--diff`, or `--remove` it. |

### `blackboard`

Manage versioned shared Group Blackboard documents (bots cannot edit `locked = true` documents).

| Command | Flags & Options | Description |
|---|---|---|
| `flora blackboard list <group>` | `[--home <dir>]` | List blackboard documents, versions, and lock state for `<group>`. |
| `flora blackboard read <group> <doc>` | `[--home <dir>]` | Read a blackboard document. |
| `flora blackboard write <group> <doc> <content...>` | `[--home <dir>]` | Create or update a blackboard document. |
| `flora blackboard lock <group> <doc>` | `[--home <dir>]` | Lock a blackboard document read-only for bots. |
| `flora blackboard unlock <group> <doc>` | `[--home <dir>]` | Unlock a blackboard document. |

### `standup`

Generate an executive standup digest across all groups or a single group.

```bash
flora standup [group] [--home <dir>]
```

---

## Guardrails, Drafts, Policy Rules & Telemetry

### `approvals`, `approve`, `deny`

Review and resolve pending tool approval requests.

| Command | Flags & Options | Description |
|---|---|---|
| `flora approvals list` | `[--all] [--home <dir>]` | List pending approvals (or all historical approvals with `--all`). |
| `flora approve <id>` | `[--scope once\|thread\|bot] [--ttl <SECS>] [--home <dir>]` | Approve request `<id>` with scope `once` (default), `thread`, or `bot`, and optional TTL in seconds. |
| `flora deny <id>` | `[--home <dir>]` | Deny pending approval request `<id>`. |

### `drafts`

Inspect, execute, or discard Draft-First staged actions (`patch`, `pr`, `command`, `message`, `custom`).

| Command | Flags & Options | Description |
|---|---|---|
| `flora drafts list` | `[--all] [--home <dir>]` | List pending drafts (or all drafts with `--all`). |
| `flora drafts execute <id>` | `[--home <dir>]` | Execute staged draft `<id>`. |
| `flora drafts discard <id>` | `[--home <dir>]` | Discard staged draft `<id>`. |

### `rules`, `audit`, `stats`

Inspect guardrail policy, immutable audit events, and token/prompt-cache telemetry.

| Command | Flags & Options | Description |
|---|---|---|
| `flora rules list` | `[--home <dir>]` | Print `<home>/rules.toml` (`GET /v1/rules`). |
| `flora audit tail` | `[--limit <N>] [--home <dir>]` | Print recent `audit_log` entries (default `N = 50`). |
| `flora stats` | `[--bot <B>] [--home <dir>]` | Show aggregate token usage, cached tokens, and prompt-cache hit rate (optionally per bot). |

---

## Scheduled Routines & Event Webhooks

### `routine`

Manage cron and interval background routines inside `florad`.

| Command | Flags & Options | Description |
|---|---|---|
| `flora routine list` | `[--home <dir>]` | List all configured scheduled & webhook routines. |
| `flora routine add <bot>` | `[--every <expr>] [--room <R>] [--mode read_only\|draft_first\|act] [--quiet] [--model <M>] --prompt <p> [--home <dir>]` | Add a scheduled routine (`--every` accepts `@every 5m` intervals or 5-field cron expressions; default `@every 30m`; `--quiet` suppresses `NO_REPLY` / `ACK_SILENT` responses). |
| `flora routine enable <id>` | `[--home <dir>]` | Enable routine `<id>`. |
| `flora routine disable <id>` | `[--home <dir>]` | Disable routine `<id>`. |
| `flora routine delete <id>` | `[--home <dir>]` | Delete routine `<id>`. |

### `hook`

Manage HMAC-verified inbound webhook triggers (`POST /v1/hooks/:name`).

| Command | Flags & Options | Description |
|---|---|---|
| `flora hook list` | `[--home <dir>]` | List configured webhook triggers (`has_secret` status only, never raw secrets). |
| `flora hook add <name>` | `[--bot <B> \| --room <R>] [--secret <S>] [--mode read_only\|draft_first\|act] --prompt <p> [--home <dir>]` | Create a webhook trigger at `/v1/hooks/<name>`. If `--secret` is omitted, `florad` generates a random `whsec_...` secret and prints it once. |
| `flora hook delete <name>` | `[--home <dir>]` | Delete webhook `<name>`. |

---

## Egress Vault, Custom Connectors & Peer Federation

### `egress`

Manage `SurrogateVault` credentials (raw secrets are never printed).

| Command | Flags & Options | Description |
|---|---|---|
| `flora egress list` | `[--home <dir>]` | List registered egress rules, surrogate tokens, allowed hosts, and HTTPS requirement. |
| `flora egress add <name>` | `(--secret <val> \| --secret-env <ENV_VAR>) --hosts <h1,h2> [--allow-http] [--home <dir>]` | Register a credential with strict hostname allowlist (`--allow-http` permits plain HTTP in addition to HTTPS). |

### `connector`

Manage and invoke declarative TOML custom API connectors (`<home>/connectors/<slug>.toml`).

| Command | Flags & Options | Description |
|---|---|---|
| `flora connector list` | `[--home <dir>]` | List installed connectors, base URLs, auth surrogate names, and operation IDs. |
| `flora connector add <slug>` | `--file <path.toml> [--home <dir>]` | Validate, security-scan, and install a connector TOML file. |
| `flora connector invoke <slug> <op_id>` | `[--body <json>] [--home <dir>]` | Invoke `<op_id>` on `<slug>` through `SurrogateVault` and print status + scrubbed body. |

### `peer`

Manage hybrid local + cloud `florad` federation peers (`<home>/peers.toml`).

| Command | Flags & Options | Description |
|---|---|---|
| `flora peer list` | `[--home <dir>]` | List registered federation peers, URLs, enabled status, and capability tags. |
| `flora peer add <name>` | `--url <url> (--token <tok> \| --token-env <ENV>) [--caps <c1,c2>] [--home <dir>]` | Register or update a federation peer. |
| `flora peer remove <name>` | `[--home <dir>]` | Remove a federation peer. |
| `flora peer ping <name>` | `[--home <dir>]` | Probe `GET <peer.url>/v1/health` and display reachability, version, and mode. |
| `flora peer relay <name>` | `--group <g> --room <r> --message <msg> [--bot <name>] [--home <dir>]` | Relay a message to a room on peer `<name>` (default sender `--bot`: `user`). |

---

## Environment Variables

| Variable | Description |
|---|---|
| `FLORA_HOME` | Override Flora workspace directory (default: `~/.flora`). |
| `FLORA_API_TOKEN` | Bearer token for `florad` (required in `--remote` mode unless `--token` is passed) and CLI client auth fallback. |
| `FLORA_NO_AUTO_DAEMON` | Set to `1`, `true`, or `yes` to prevent `chat`, `send`, and `room join` from auto-starting local `florad`. |
| `FLORA_NON_INTERACTIVE` | Set to `1` to disable inline stdin approval/handoff prompts in `flora send`. |
| `FLORA_DAEMON_CMD` | Override the command prefix used to auto-start local `florad` (e.g. `colibri run . --`). |
| `FLORA_ALLOW_PRIVATE_CONNECTORS` | Set to `1` to allow connectors/tools to reach private/localhost addresses (otherwise SSRF-blocked fail-closed). |
| `FLORA_BROWSER_BRIDGE_URL` | Base URL of the external Playwright/CDP accessibility-tree browser bridge (`/open`, `/snapshot`, `/act`). |
| `FLORA_BROWSER_BRIDGE_TOKEN` | Optional Bearer token sent in `Authorization` headers to `FLORA_BROWSER_BRIDGE_URL`. |
| `FLORA_MEMORY_PROVIDER_URL` | Fallback HTTP memory backend base URL when `base_url` is unset in `memory_provider.toml`. |
| `FLORA_MEMORY_PROVIDER_KEY` | Fallback Bearer API key for `memory_provider.toml` / `FLORA_MEMORY_PROVIDER_URL`. |
| `FLORA_TELEGRAM_BRIDGE_SECRET` | Fallback secret for `X-Telegram-Bot-Api-Secret-Token` on `POST /v1/bridges/telegram`. |
| `FLORA_DISCORD_BRIDGE_SECRET` | Fallback secret for `X-Flora-Bridge-Secret` on `POST /v1/bridges/discord`. |
| `COMMANDCODE_API_KEY` | API key for `command-code` provider (also falls back to `~/.commandcode/auth.json`). |
| `OPENCODE_API_KEY` | API key for `opencode-go` provider. |
| `OPENROUTER_API_KEY` | API key for `openrouter` provider. |
| `DEEPSEEK_API_KEY` | API key for `deepseek` provider. |
| `NO_COLOR`, `TERM` | Disable ANSI colors when `NO_COLOR` is non-empty or `TERM=dumb`. |

---

## REPL Slash Commands

### Coordinator & Bot Chat REPL (`flora chat`)

| Command | Description |
|---|---|
| `/help`, `/h`, `/?` | Show available chat slash commands. |
| `/exit`, `/quit`, `/q` | Exit the interactive chat session. |
| `/new` | Start a new conversation thread for the active bot. |
| `/threads` | List threads for the active bot (`*` marks the active thread). |
| `/model [provider/id\|@alias\|default\|clear\|none]` | Show current model/override or update/clear the thread model override. |
| `/bot <name>` | Switch the active chat target to `<name>`. |
| `/role [new_role] [--sync-model]` | Show the active bot's role, toolset, and model, or update its role (`lead`, `implementer`, `reviewer`, `tester`, `researcher`, `observer`) and optionally sync its model (`--sync-model`). |
| `/skills` | List `SKILL.md` skills installed for the active bot. |
| `/recall <query>` | Search cross-session history via SQLite FTS5 / `MemoryProvider`. |
| `/usage` | Show token and prompt-cache hit telemetry for the active bot. |
| `/approve <id> [once\|thread\|bot]` | Approve a pending tool approval request. |
| `/deny <id>` | Deny a pending tool approval request. |
| `/cancel` | Cancel the active turn on the current thread. |

### Multi-Bot Room REPL (`flora room join <room-ref>`)

| Command | Description |
|---|---|
| `/help`, `/h`, `/?` | Show available room slash commands. |
| `/exit`, `/quit`, `/q` | Leave the room REPL. |
| `/pause` | Pause automatic bot wakeups in this room. |
| `/resume` | Resume automatic bot wakeups in this room. |
| `/members` | List room members and their roles. |
| `/role <bot> <new_role>` | Update `<bot>`'s room-scoped role (`lead`, `implementer`, `reviewer`, `tester`, `researcher`, `observer`, `member`). |
| `/history [N]` | Show the most recent `N` messages in the room (default: `20`). |
| `/tasks` | List tasks for this room's group. |
| `/blackboard` | List blackboard documents for this room's group. |
