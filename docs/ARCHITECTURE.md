# Flora — Master Architecture & Implementation Plan

> **Vision:** Build an open-source, self-hostable **Grok Bot / AI Team Workspace alternative** written in [Colibri](https://github.com/jalatodeguerra/Colibri) inside [flora](../README.md). You talk to a **Main Coordinator bot** (your Chief of Staff) that manages **Rooms**, **Room Groups** (e.g., `#backend` + `#frontend`), **specialized bots** with roles and models, a **shared Task Board**, and **cross-room collaboration** — working **locally and remotely**, supporting **Command Code**, **OpenCode Go**, **OpenRouter**, **DeepSeek**, and **ACP harnesses**, engineered for **maximum prompt-cache hit rates**, and shipping **CLI-first** on a daemon architecture built to power **Desktop** and **Android** apps next.

---

## 1. Design Principles

1. **Daemon-First, Client-Thin:** All bots, rooms, room groups, tasks, memory, skills, routines, approvals, LLM loops, MCP servers, and ACP harnesses live in the **Flora Daemon (`florad`)**. The CLI, future Desktop/Android apps, and optional chat bridges (Telegram/Discord) all speak one HTTP + SSE API — whether `florad` runs locally on `127.0.0.1` or remotely on a VPS / Docker host / Tailscale node.
2. **One Chief of Staff, Many Specialist Rooms:** Talk to a single **Main Coordinator** bot by default, or drop into any **Room** (`#backend`, `#frontend`, `#qa`) to watch bots collaborate, pause, or steer them live.
3. **Colibri-First, Minimal Shrinking Native Bridge:** Write 90%+ of Flora in idiomatic Colibri (`httpd`, `json`, `toml`, `fs`, `args`, `log`, `packages/sqlite`, coroutines). Isolate only the two primitives Colibri's stdlib lacks today into a tiny `[rust-dependencies]` crate (`native/flora-native`), and file upstream issues on `jalatodeguerra/Colibri` so `flora-native` shrinks over time.
4. **Prompt-Cache-First Economics:** Enforce strict append-only prefix stability, provider-exact caching, Blackboard-by-reference specs, and role-based model tiers so multi-bot rooms stay fast and cheap.
5. **Dual-Engine Rooms (Mora + ACP):** Any bot in any room can run either **Flora's embedded mora agent** or an **external ACP harness** (OpenCode, Claude Code, Command Code, Codex, Gemini CLI, etc.) under the same threads, task board, and approval queue.
6. **Defense-in-Depth Security (Muse-Inspired):** Keep raw secrets and policy decisions inside `florad`, scrubbed from tool shells; enforce scoped approval grants, taint escalation, audit logs, and anti-loop/cost circuit breakers.

---

## 2. Lessons Adopted from Grok Bot, Hermes, Muse, Dots, Duet & OpenClaw

| System | Standout Idea | How Flora Adopts It |
|---|---|---|
| **Grok Bot** | Persistent named teammates, plain-English **Auto-Review rules**, locked specs, human handoffs & approvals | Named bots & rooms, bot-readable plain-English `rules.toml` evaluated by `fast_model`, `locked = true` Blackboard specs, `handoff_required` pause/resume |
| **Hermes Agent** | **5-pillar loop**: shared `USER.md` + `SOUL.md` + bounded `MEMORY.md` + FTS5 recall + **self-improving `SKILL.md`**, named **toolsets**, memory-write scan & chat bridges | `~/.flora/USER.md` shared across bots, per-bot `SOUL.md`/`MEMORY.md`/`skills/`, compact named toolsets + MCP allowlists, injection-scanned memory writes, pluggable `MemoryProvider` (v2) |
| **Meta Muse** | **Two trust domains ("Sentinel")**: secret isolation, **deterministic OTP/secret redaction**, scoped grants, taint tracking, accessibility-tree browser | `florad` scrubs tool envs + redacts OTPs/keys/magic links before LLM sees them; 3-tier `allow`/`ask`/`never` + scoped grants + audit log; surrogate-token proxy & accessibility-tree browser (v2) |
| **OpenAI Dots & Claude Duet** | **Calm proactive work**: **Draft-First action queue**, **webhook/event triggers**, read-only briefings, stale-task nudges, human-inspectable files | `flora drafts` (prepare patch/PR/reply -> one-step approve/edit/discard), `POST /v1/hooks/<name>` triggers, `read_only` routines, Standup digests, stale-task watcher (v2) |
| **OpenClaw** | **Quiet Heartbeat (`NO_REPLY`)**, standard `SKILL.md`, single Gateway across channels | Heartbeats & bot-to-bot acks support `NO_REPLY` / `ACK_SILENT`; portable `SKILL.md` format; unified `florad` gateway |

---

## 3. System Architecture

```mermaid
flowchart TD
    subgraph Clients["Thin Clients (Shared HTTP + SSE Protocol)"]
        CLI["Flora CLI + REPL (v1)"]
        Desktop["Desktop App (Phase 2)"]
        Android["Android App (Phase 3)"]
    end

    CLI --> API
    Desktop --> API
    Android --> API

    subgraph Daemon["florad — Flora Daemon (Colibri + httpd)"]
        API["HTTP/1.1 + SSE Server (Auth, Profiles, Event Bus)"]
        COORD["Main Coordinator & Room/Group Router"]
        TASKS["Shared Task Board (DAG) & Blackboard"]
        GUARD["Guardrails: Approvals, Taint, Budgets, Loop Breaker"]
        MEM["Profiles (SOUL/MEMORY/Skills) & Scheduler"]
        DB[("SQLite + FTS5")]

        API --> COORD
        API --> GUARD
        COORD --> TASKS
        COORD --> MEM
        MEM --> DB
        TASKS --> DB
        GUARD --> DB
    end

    COORD --> HARNESS

    subgraph Execution["Unified Harness Layer (Mixed-Engine Rooms)"]
        HARNESS{"Bot Engine Router"}
        NATIVE["Embedded mora Agent + Cache Policy"]
        ACP["ACP Client Bridge (JSON-RPC 2.0 stdio)"]
        HARNESS --> NATIVE
        HARNESS --> ACP
    end

    subgraph Providers["Direct LLM Providers"]
        P_CC["Command Code API"]
        P_OC["OpenCode Go API"]
        P_OR["OpenRouter API"]
        P_DS["DeepSeek API"]
        P_BYOK["Generic OpenAI / Anthropic BYOK"]
    end

    subgraph Tools["Tools, Worktrees & Harnesses"]
        T_LOCAL["Built-in Tools (fs, shell, git worktree, room/task, memory)"]
        T_MCP["MCP Client (stdio / HTTP)"]
        T_ACP["ACP Harnesses (opencode, claude, cmd, codex...)"]
    end

    NATIVE --> Providers
    NATIVE --> T_LOCAL
    NATIVE --> T_MCP
    ACP --> T_ACP
    ACP -.->|"session/request_permission"| GUARD
    NATIVE -.->|"tool approval + budget check"| GUARD
```

### Local vs. Remote Operation
- **Local mode (default):** `flora` checks `~/.flora/daemon.pid` + `/v1/health` and auto-starts local `florad` on `127.0.0.1:7420` transparently.
- **Remote mode:** `flora remote add cloud https://flora.my-vps.ts.net --token ...` and `flora remote use cloud` points all CLI commands at a remote `florad` (VPS, home server, or Docker container behind Tailscale Serve / Caddy / Nginx).
- **Hybrid Local + Cloud Rooms *(Phase 2/3)*:** Future peer-daemon federation allows a single Room Group to span local bots (on your laptop with local files/GPU) and remote 24/7 bots on your cloud `florad`.

---

## 4. Multi-Bot Organization: Coordinator, Rooms, Groups & Task Board

### 4.1 Main Coordinator Bot ("Chief of Staff")
- Every Flora workspace has a designated **Main Coordinator** (default slug `chief`, customizable via `flora init` or `config.toml`).
- Running bare `flora` or `flora chat` opens your direct thread with the Coordinator.
- You manage your whole bot organization conversationally — *"Create a `payments` group from the `fullstack-squad` blueprint, point it at `~/code/payments`, and have Backend + Frontend build invoice pagination."*
- **Coordinator-only orchestration tools** (subject to approval policy):
  - `manage_bot` (create, update role/SOUL/model/engine, archive)
  - `manage_group` & `manage_room` (create/archive groups & rooms, add/remove member bots, assign room lead)
  - `manage_task` (create, assign, set `depends_on`, reprioritize, verify/close)
  - `post_to_room` & `summarize_group` (dispatch briefs, resolve deadlocks, compile standups)
- **Smart Noise Filtering & Escalation:** Internal bot chatter stays inside rooms. The Coordinator surfaces **immediate notifications** only for `approval_required`, `blocker`, `budget_hit`, or `milestone_done`, plus on-demand or scheduled **`flora standup`** digests across all groups.

### 4.2 Rooms & Roles
- A **Room** (e.g. `#backend`, `#frontend`, `#qa`, `#research`) is a multi-bot channel belonging to a Room Group (or global).
- Each bot joins a room with an explicit **Role**:
  - `coordinator` · `lead` (routes incoming room requests, breaks down work) · `implementer` · `reviewer` · `tester` · `researcher` · `observer`
- **Mixed-Engine Rooms:** A single room can pair a Flora mora bot (e.g. `@architect` on DeepSeek Reasoner) with an external ACP harness (e.g. `@coder` on OpenCode or Claude Code) and another mora bot (`@reviewer` on Command Code).
- **Live Drop-In & Steering:** You can join any room live (`flora room join payments/#backend`), watch streaming turns from every bot, `/pause` or `/resume` the room, inject a message, or reassign a bot's model mid-flight.

### 4.3 Room Groups, Cross-Room Messaging & Shared Blackboard
- **Room Groups** organize rooms by project or life area (e.g. Group `payments` → `#coord`, `#backend`, `#frontend`, `#devops`; Group `personal` → `#research`, `#ops`).
- **Cross-Room Messaging (`send_to_room`):** Any bot (or room lead, configurable per room policy) can send a structured message or handoff to another room in the group (or across groups if permitted):
  - Example: `@ui-dev` in `#frontend` calls `send_to_room("#backend", "Need cursor pagination on GET /v1/invoices — see Blackboard API_CONTRACT.md")`.
  - Flora logs the cross-room envelope in both rooms' timelines and wakes `#backend`'s `lead` (or `@mentioned` bot).
- **Shared Group Blackboard (`~/.flora/groups/<group>/blackboard/`):**
  - Pinned, versioned markdown artifacts (`PROJECT.md`, `API_CONTRACT.md`, `DECISIONS.md`) readable/editable by bots in the group via tools (`blackboard_read`, `blackboard_write`).
  - **Locked Specs (`locked = true`):** Critical contracts or requirements (`API_CONTRACT.md`, `REQUIREMENTS.md`) can be locked so bots can read them but cannot silently rewrite them to make a task pass.
  - Passing **references** instead of pasting huge specs into messages avoids context bloat and keeps **every bot's prompt cache hot**.

### 4.4 Shared Task Board (DAG) & Auto-Wake
- Tasks live in SQLite per Room Group (what may move one to `done` is decided by risk-based review, see 4.8): `id`, `title`, `description`, `room_id`, `assignee_bot`, `reviewer_bot`, `status` (`backlog` | `in_progress` | `in_review` | `blocked` | `done`), `git_branch`, `worktree_path`, and **`depends_on`** links forming a DAG.
- **Dependency Auto-Wake:** When `#backend` transitions `T-12` (*"Implement `/v1/invoices` pagination"*) to `done`, `florad` checks dependent tasks — automatically unlocking `T-13` (*"Build Invoices UI pagination"*) and waking `#frontend`'s assignee/lead with the task summary + Blackboard link!

### 4.5 Anti-Loop Circuit Breakers & Budget Caps
Multi-bot rooms must never spiral into runaway token burn:
- **Mention-Driven Wakeups:** In a room, a bot only triggers a turn when explicitly `@mentioned`, assigned an unlocked task, addressed via cross-room handoff (as room `lead`), or poked by the human/Coordinator.
- **Quiet Acks (`NO_REPLY` / `ACK_SILENT`):** Bots are instructed to emit `NO_REPLY` when no substantive work or answer is needed — breaking infinite polite-acknowledgment chains.
- **Hop Budget & Ping-Pong Detector:** Every root user/task trigger carries a `hop_count` (default max `12` bot-to-bot turns). If two bots exchange messages `N` times (default `3`) with zero tool calls or task state changes, `florad` auto-pauses the room and escalates to the Coordinator / user.
- **Token & Spend Circuit Breakers:** Configurable soft warnings and hard caps per **room**, **group**, and **day** (in tokens or estimated USD). Hitting a hard cap pauses active turns and raises an approval/escalation card.

### 4.6 Git Worktree Isolation & Room Blueprints
- **Git Worktree Isolation:** When multiple bots/rooms target the same git repository, `florad` can automatically provision a dedicated `git worktree` + branch per bot or per task (`~/.flora/worktrees/<group>/<bot>-<task_id>/`, branch `flora/<room>/<task_id>`). Bots edit, build, and test in parallel with zero file conflicts; the `reviewer`/`lead` inspects diffs and merges cleanly (or opens a PR).
- **Room Blueprints (TOML Team Templates):** Save reusable org templates under `~/.flora/blueprints/` (ship built-ins like `fullstack-squad.toml`, `research-desk.toml`, `security-audit.toml`) defining rooms, roles, role-based model tiers, toolsets, default `SOUL.md` templates, and initial Blackboard files:
  ```bash
  flora group spawn payments --blueprint fullstack-squad --repo ~/code/payments
  ```

### 4.7 Proactive Drafts, Event Webhooks, Human Handoffs & 3-Tier Policy
- **3-Tier Action Policy (`allow` / `ask` / `never`) + Plain-English Auto-Review (`~/.flora/rules.toml`):**
  - Hard **`never`** rules enforced directly in `florad` code (e.g. reading `~/.ssh`, editing `rules.toml`, force-pushing protected branches, deleting `flora.db`) cannot be overridden even by a prompt-injected bot.
  - Plain-English **Auto-Review rules** (*"auto-approve test commands; always ask before opening PRs or sending external messages"*) are evaluated out-of-band by a cheap `fast_model` when an action is ambiguous — and bots have **read-only** visibility into the rules so they know their boundaries upfront.
- **Deterministic Secret/OTP Redaction & Memory-Write Scan:** Before any tool output enters the LLM context (or logs), `core/redaction.colibri` deterministically scrubs API keys, private keys, one-time passcodes (OTPs), and magic login/reset links. Writes to `MEMORY.md` and `USER.md` are scanned for prompt-injection directives before committing.
- **Draft-First Action Queue (`flora drafts`):** Instead of only reporting issues, bots and routines can stage concrete **Drafts** (git patch, PR body, reply, shell action) in a review queue so you can **Approve & Execute / Edit / Discard** in one step.
- **Event & Webhook Triggers (`POST /v1/hooks/<name>`):** In addition to cron schedules, routines can fire on external events (GitHub CI failure/PR webhooks, file watchers, or custom scripts) with shared-secret/HMAC verification.
- **Human Handoff Pause (`handoff_required`):** Distinct from yes/no approvals — when a bot hits 2FA, login, CAPTCHA, or a manual step, it pauses cleanly in `handoff_required` state instead of looping, and continues once you run `flora resume <id>` (or tap Resume on Desktop/Android).

### 4.8 Risk-Based Review Routing (`review.toml`)

Flora has no merge step: a task *lands* when its status becomes `done` (`TaskBoard.set_status`), the same transition that unlocks dependent tasks. Risk-based review decides, per change, **who must approve that transition**, instead of assuming a human looks at everything (or at nothing). It is off until a `review.toml` exists; with no file, status changes behave exactly as before.

**Flow (hooks in `orchestrator/tasks.colibri`, logic in `orchestrator/review.colibri` + `review_policy.colibri`)**

1. A task enters `in_review`. `florad` snapshots its worktree change. The worktree must be one Flora provisioned (under `<home>/worktrees/`, checked out on `refs/heads/<task.git_branch>`); anything else has no reviewable diff and goes to a human. The content is read through git objects: a throwaway index seeded with the branch commit gets everything added (`git add -A`: committed, uncommitted and untracked files, symlinks as links, nothing opened or followed by Flora), and the resulting tree is diffed against the merge-base with the repo's HEAD. The decision stores the **diff hash** (derived from the merge-base, branch commit and tree ids) and the **branch commit SHA**.
2. **Deterministic pre-checks** run first and mark the change `high` without asking a model: it touches a `review.toml` or `.flora/` path (any case), CI configuration (`.github/`, `.gitlab-ci*`, ...), a build or dependency manifest or lockfile, or Flora config (`rules.toml`, ...), matches an `always_human` glob or category, contains a secret (the redaction scrubber), adds a binary, unreadable or oversized file, a symlink or submodule, or a new executable, or changes more lines than `max_auto_lines` (a binary counts for at least 500 lines).
3. Otherwise a classifier model (the policy's `classifier_model`, else the workspace `@fast` alias; never a bot's own settings) gets a short prompt: the owner's plain-English `risk_description`, then the task title, description, changed files and the scrubbed, truncated diff, each inside a data block delimited by a random per-prompt nonce (`BEGIN-<nonce>:<name>` ... `END-<nonce>:<name>`) and declared untrusted data. The whole reply must be exactly one JSON object (optionally in one code fence) `{"tier": "low"|"high", "needs_human": bool, "reasons": [...], "categories": [...]}` with exactly those fields. A missing, failing, malformed or chatty classifier means `high` (fail closed). A category the policy lists as always-human overrides a `low` verdict.
4. **Routing.** `low` + `auto_land = true` + `humans_required.low = 0` + a reviewer bot assigned: the decision waits for the reviewer bot's sign-off (the reviewer bot setting the task `done`), which lands it with no human, but only if the content (diff hash and branch commit) is exactly the one that was classified (otherwise it is classified again), the reviewer is not the assignee, and auto-landing is not suspended. Everything else opens an `approval_required` request (`tool_name = task_review`, summary with tier and reasons) answered with `flora approve|deny <id>` or `POST /v1/approvals/:id/resolve`: yes lands the task, no sends it back to `in_progress`. A human setting the task `done` themselves counts as the approver (a human is an authenticated owner request, a typed `Actor.Human`; a bot is always `Actor.Bot(name)`, and the names `user`, `system`, `auto`, `review-policy`, `human` cannot be bot names). Any other bot is refused with the reason.
5. **Approvals are bound to exact content.** An approval covers the diff hash and branch commit it was made for, nothing else. Landing needs an approved decision whose hash and commit equal the current ones; any change (even one line) is judged again, at the `done` gate, when the task re-enters `in_review`, and when a human answers an approval request (a yes on content that changed since the request lands nothing and opens a new request). Leaving `in_review` or `done` without landing supersedes every open or approved decision. The old file/line `scope_growth` test survives only as a hint in the new decision's reasons. Status changes of decisions and approvals are compare-and-set (only from pending), and a unique index allows one open decision per task.
6. **Monitor and tuning.** Every decision is a row in `review_decisions` (task, diff hash, tier, reasons, categories, source `precheck`/`classifier`/`fail_closed`/`no_diff`, route, status, reviewer sign-off, approver, `landed_by` `auto`|`human`, times). What happened afterwards is recorded with `flora review outcome <task> ok|revert|fixforward|incident` into `review_outcomes`: ground truth to tune the policy on, not review comments. A bad outcome on an *auto-landed* change raises a `review_alert` event and audit entry, shows up in `flora standup` ("Review & Landing"), and suspends auto-landing for that group once `suspend_after_bad_outcomes` (default 1) such outcomes happened in 30 days. Zero-human landing is therefore always paired with a monitor.

**Policy files, least to most specific**

| File | Applies to |
|---|---|
| `~/.flora/review.toml` | workspace default |
| `~/.flora/groups/<group>/review.toml` | one room group |
| `<repo>/.flora/review.toml` | the repo root; `<repo>/<dir>/.flora/review.toml` applies to paths under `<dir>` |

The repo files are read from the group's **main checkout**, never from a task worktree, so a task cannot loosen the policy it is judged by (and editing a policy file is itself `high`).

```toml
risk_description = """
Flora Pay moves money for merchants. The ledger and payout code are expensive to get wrong;
docs, tests and the marketing site are cheap to fix.
"""
auto_land = false          # default false: every change needs a human
max_auto_lines = 200       # size backstop: bigger changes always need a human
classifier_model = "@fast" # default: the workspace @fast alias
suspend_after_bad_outcomes = 1   # 0 disables the pause

[humans_required]          # 0 or 1 (Flora is single-human: larger values mean 1)
low = 0                    # only honoured when auto_land = true
high = 1                   # high risk always needs a human

[always_human]
paths = ["**/ledger/**", "infra/**"]   # globs: * and ? stay in a segment, ** crosses folders,
                                       # no "/" matches at any depth, trailing "/" = everything below
categories = ["telemetry"]             # added to the built-ins: billing, payments, auth, credentials,
                                       # user_data, security, migrations (path keyword match)
```

**Merge semantics.** Per changed path, files are applied least specific first. A scalar (`auto_land`, `max_auto_lines`, `classifier_model`, `humans_required.*`, `suspend_after_bad_outcomes`) set in a nearer file wins; an unset one is inherited. `risk_description` texts are concatenated, least specific first. The `always_human` lists only grow: a nearer file adds entries, and neither it nor any other file can remove a built-in category. Globs in a nested file are relative to its folder. A task touches many paths, so it is held to the strictest of them: `auto_land` only if every path allows it, the smallest `max_auto_lines`, the highest `humans_required`. The workspace file is a ceiling for every nearer file: a nested file cannot turn `auto_land` on when the workspace turned it off, can only raise `humans_required.*`, can only lower `max_auto_lines`, and cannot disable (0) or raise `suspend_after_bad_outcomes` when the workspace sets it. A `review.toml` that exists but cannot be used (bad TOML, wrong types) fails closed: changes need a human until it is fixed. Once any policy file has been seen for a group, a flag in `review_groups` remembers it, so a policy that later goes missing also fails closed (a human lands changes until the file is back). The review policy files are hard-protected from bot write/edit/shell tools (any case, anywhere under `.flora/`, `<home>/review.toml`, `<home>/groups/*/review.toml`), like `rules.toml`, `flora.db` and `daemon.token`; shell-style globs that could expand to a protected name are refused too.

**Safety defaults.** No `review.toml`: nothing changes. `review.toml` without `auto_land = true`: every change needs a human, and bots cannot move a task to `done`. Tasks without a reviewer bot, or whose reviewer is also the assignee, never auto-land. Bots cannot set `git_branch`/`worktree_path` (only worktree provisioning does), cannot create tasks as `done`/`in_review`, and cannot change a task's reviewer while it is `in_review` or `done`. **The API bearer token (`daemon.token`, `FLORA_API_TOKEN`) is the owner's authority**: whoever holds it can approve and land anything, so it is never passed to bot tool subprocesses (the shell and MCP tools run with a cleared environment; ACP agents get an empty `FLORA_API_TOKEN`) and `daemon.token` is a protected file. An ACP agent that can read your home directory can still read the token file: run such agents with a workspace that does not include it. The diff sent to the classifier is secret-scrubbed and treated as data.

**Surfaces.** `flora review policy [group] [--path P]`, `flora review explain <task>`, `flora review outcome <task> <outcome> [note]`, `flora review stats [group]`; `GET /v1/review/policy`, `GET /v1/review/tasks/:id`, `POST /v1/review/outcomes`, `GET /v1/review/stats`. Schema: migration v3 (`review_decisions`, `review_outcomes`, `review_groups`; no foreign keys, so deleting a task or group does not erase the log or reset the bad-outcome count that suspends auto-landing). The classifier is a plain function on `ReviewService`, wired to the configured provider in `harness/review_classifier.colibri` and faked in `tests/m8_review.colibri`.

---

## 5. Repository, Data Directory & Colibri Package Layout

### 5.1 Inspectable Local / Remote Data Directory (`~/.flora/`)
```text
~/.flora/
├── config.toml                  # Providers, aliases, role model tiers, toolsets, remote profiles, budgets
├── USER.md                      # Shared user profile (preferences, coding style, timezone — read-only to bots)
├── rules.toml                   # 3-tier policy (allow/ask/never) + plain-English Auto-Review rules
├── review.toml                  # (optional) risk-based review policy; see 4.8
├── flora.db                     # SQLite + FTS5 database
├── daemon.token                 # Auto-generated local bearer token
├── blueprints/                  # Reusable team TOML templates (fullstack-squad.toml, etc.)
├── bots/
│   ├── chief/                   # Main Coordinator bot
│   │   ├── SOUL.md
│   │   ├── MEMORY.md
│   │   └── skills/
│   └── api-dev/                 # Specialist bot
│       ├── SOUL.md              # Role, persona, rules
│       ├── MEMORY.md            # Bounded curated memory
│       ├── skills/              # Portable + self-authored SKILL.md library
│       └── workspace/           # Default workspace (or linked repo/worktree)
├── groups/
│   └── payments/
│       ├── review.toml          # (optional) per-group review policy override
│       └── blackboard/          # Shared pinned specs (PROJECT.md, locked API_CONTRACT.md, DECISIONS.md)
└── worktrees/                   # Isolated per-bot/task git worktrees
```

### 5.2 Colibri Package Layout (`flora/`)
```text
flora/
├── colibri.toml                 # Package manifest, sqlite dep, [rust-dependencies] flora_native
├── main.colibri                 # Entrypoint: dispatches `flora` CLI vs `flora daemon` (`florad`)
├── core/
│   ├── config.colibri           # ~/.flora/config.toml, aliases, role model tiers, remote profiles
│   ├── types.colibri            # Bot, Group, Room, Task, Draft, Thread, Message, Approval, Routine structs
│   ├── json_util.colibri        # Deterministic sorted-key json.Value builders (avoids Colibri #159)
│   ├── memory.colibri           # USER.md + SOUL.md + bounded MEMORY.md loader + SQLite FTS5 recall
│   ├── skills.colibri           # SKILL.md loader + post-task self-improving skill distillation
│   ├── redaction.colibri        # Deterministic secret/OTP/magic-link scrubber + memory-write injection scan
│   ├── approvals.colibri        # 3-tier policy (allow/ask/never), Auto-Review (fast_model), scoped grants, audit
│   ├── drafts.colibri           # Draft-First action queue (stage, edit, approve & execute, discard)
│   ├── events.colibri           # In-process pub/sub fan-out to SSE clients & channel bridges
│   └── scheduler.colibri        # Background coroutine cron/heartbeat runner (with NO_REPLY & standups)
├── orchestrator/
│   ├── coordinator.colibri      # Main Coordinator orchestration tools, escalation & standup generator
│   ├── rooms.colibri            # Multi-bot room router, @mention wakeups, cross-room messaging
│   ├── tasks.colibri            # Shared Task Board CRUD, DAG dependency resolver & auto-wake
│   ├── blackboard.colibri       # Group Blackboard doc store + locked spec enforcement
│   ├── worktrees.colibri        # Automatic git worktree provisioning, diffing & cleanup
│   ├── blueprints.colibri       # TOML blueprint loader & one-command group spawner
│   └── guardrails.colibri       # Hop counter, ping-pong loop detector, token/USD budget circuit breakers
├── storage/
│   ├── db.colibri               # SQLite wrapper, FTS5 search, CRUD queries
│   └── migrations.colibri       # Versioned SQL migrations
├── providers/
│   ├── provider.colibri         # Unified LlmProvider interface, Message/ToolCall/Delta/Usage types
│   ├── cache_policy.colibri     # 4-layer deterministic prefix builder, cache_control, prefix hash guard
│   ├── wire_openai.colibri      # OpenAI Chat Completions + SSE parser (incl. reasoning_content)
│   ├── wire_anthropic.colibri   # Anthropic Messages + SSE parser (tool_use & thinking blocks)
│   ├── command_code.colibri     # Command Code preset (dual OpenAI/Anthropic routing + auth.json)
│   ├── opencode_go.colibri      # OpenCode Go preset (x-opencode-session, model-based routing)
│   ├── openrouter.colibri       # OpenRouter preset (sticky routing, model catalog, Referer/Title)
│   ├── deepseek.colibri         # DeepSeek preset (disk-cache prefix + reasoning_content)
│   └── registry.colibri         # Provider resolution, role tiers, fallback failover, live /models sync
├── harness/
│   ├── harness.colibri          # Unified Harness interface (run_turn, cancel, resume, status)
│   ├── mora_loop.colibri        # Default engine: the `mora` coding agent embedded in-process (library)
│   ├── bot_support.colibri      # Shared turn helpers: provider/model resolution, frozen prompt, history + compaction, Auto-Review
│   └── acp_client.colibri       # ACP v1/v2 JSON-RPC 2.0 client over stdio pipes
├── tools/
│   ├── tool.colibri             # Tool interface, JSON Schema defs, risk level & untrusted-output tags
│   ├── toolsets.colibri         # Named toolsets (coding, readonly, research, coordinator, ops) + MCP allowlists
│   ├── fs_tools.colibri         # read_file, write_file, edit_file, list_dir, glob, grep
│   ├── shell_tool.colibri       # Workspace/worktree-scoped shell (scrubbed env — zero secret leaks)
│   ├── memory_tools.colibri     # Curate MEMORY.md, FTS5 recall, save/update SKILL.md
│   ├── collab_tools.colibri     # send_to_room, mention_bot, task_update, blackboard, draft_create, request_handoff
│   └── mcp_client.colibri       # MCP JSON-RPC client (stdio + Streamable HTTP)
├── daemon/
│   ├── server.colibri           # Colibri `httpd` server, bearer auth middleware, CORS
│   ├── routes_bots.colibri      # /v1/user, /v1/bots, /v1/bots/bulk-model, soul/memory/skills/recall
│   ├── routes_rooms.colibri     # /v1/groups, /v1/rooms, /v1/rooms/:id/messages, /v1/tasks, /v1/blackboard
│   ├── routes_chat.colibri      # /v1/threads/:id/messages, resume, SSE /threads/:id/stream & /rooms/:id/stream
│   ├── routes_ops.colibri       # /v1/rules, /v1/drafts, /v1/approvals, /v1/audit, /v1/routines, /v1/models, /v1/stats, /v1/events
│   ├── routes_hooks.colibri     # POST /v1/hooks/:name (HMAC/token-verified event & webhook triggers)
│   └── runtime.colibri          # Daemon lifecycle, PID/lockfile, graceful shutdown
├── cli/
│   ├── app.colibri              # Subcommand router (`args` module)
│   ├── client.colibri           # HTTP + SSE client talking to local or remote `florad`
│   ├── repl.colibri             # Interactive chat & live room REPL (streaming, slash commands, inline approvals)
│   └── format.colibri           # Clean ANSI formatting for streams, room feeds, task boards, diffs, stats
├── native/
│   └── flora-native/            # Tiny Rust binding crate via [rust-dependencies] (~300–500 LOC)
│       ├── Cargo.toml
│       └── src/
│           ├── lib.rs           # #[colibri::module] exports
│           ├── sse_http.rs      # Streaming HTTP client (POST/GET -> incremental line/chunk reader)
│           └── stdio_proc.rs    # Interactive bidirectional subprocess stdin/stdout/stderr pipes
├── docker/
│   ├── Dockerfile               # Ready-to-deploy remote `florad` container
│   └── docker-compose.yml       # Optional reverse proxy / volume persistence setup
└── tests/                       # Colibri unit & integration tests (mock LLM, mock ACP, multi-bot rooms)
```

---

## 6. Providers, Model Selection, Prompt Caching & ACP

### 6.1 Direct LLM Providers

Every provider implements one Colibri interface (`LlmProvider`) emitting normalized `StreamEvent` items (`TextDelta`, `ReasoningDelta`, `ToolCallStart`, `ToolCallDelta`, `Usage`, `Done`, `Error`).

| Provider | Base URL(s) | Wire Protocol | Auth & Special Handling |
|---|---|---|---|
| **Command Code** | `https://api.commandcode.ai/provider/v1` (OpenAI)<br>`https://api.commandcode.ai/provider` (Anthropic) | Both — inspect `supported_endpoints` from `GET /provider/v1/models` (Claude → `/messages`, open/OpenAI → `/chat/completions`) | `COMMANDCODE_API_KEY`, config, or auto-read `~/.commandcode/auth.json`. Use `role: "system"` (not `developer`) on Chat Completions. |
| **OpenCode Go** | `https://opencode.ai/inference/go` (configurable override) | Model-dependent (`openai/v1/chat/completions`, `anthropic/v1/messages`, `openai/v1/responses`) + `GET /v1/models` | `OPENCODE_API_KEY` (`oc_sk_...`) or OAuth token. Send `User-Agent: flora/<ver>` and stable `x-opencode-session: <thread_id>`. |
| **OpenRouter** | `https://openrouter.ai/api/v1` | OpenAI Chat Completions + `GET /models` | `OPENROUTER_API_KEY`. Send `HTTP-Referer` & `X-Title: Flora`. Preserve automatic sticky routing. |
| **DeepSeek** | `https://api.deepseek.com/v1` | OpenAI Chat Completions | `DEEPSEEK_API_KEY`. Preserve `reasoning_content` across tool-calling turns. |
| **BYOK Generic** | Any user URL (Ollama, vLLM, Anthropic, OpenAI, Groq, etc.) | `openai` or `anthropic` | Custom env var / header / optional no-auth for local Ollama. |

> [!TIP]
> **Colibri `#159` Workaround:** Because `json.encode` currently serializes `none` fields as `null`, `core/json_util.colibri` builds outgoing API payloads as sorted-key `json.Value` maps omitting `none` keys — solving both schema strictness and deterministic prefix serialization for prompt caching!

### 6.2 Model Selection, Role-Based Tiers & Fleet Routing

- **Canonical IDs & Aliases:** `provider/model-id` (e.g. `opencode-go/deepseek-v4.1-flash`, `command-code/kimi-k3`, `openrouter/anthropic/claude-sonnet-4.5`, `deepseek/deepseek-reasoner`) or aliases (`@fast`, `@coding`, `@reasoning`).
- **Role-Based Model Tiers (`config.toml`):** Automatically assign optimal models by role when spawning bots or blueprints:
  ```toml
  [role_models]
  coordinator = "command-code/kimi-k3"
  lead        = "command-code/kimi-k3"
  reviewer    = "openrouter/anthropic/claude-sonnet-4.5"
  implementer = "opencode-go/deepseek-v4.1-flash"
  tester      = "opencode-go/deepseek-v4.1-flash"
  triage      = "deepseek/deepseek-chat"
  ```
- **Hierarchical Override Order (most specific wins):**
  1. Per-turn flag (`flora send coder -m ...`)
  2. Per-thread / per-room override (`/model ...` in REPL or `PATCH /v1/threads/:id`)
  3. Per-routine override
  4. Per-bot config (`model`, `fast_model` for compaction/skill distillation/quiet checks, ordered `fallback_models` for quota failover)
  5. Role default (`[role_models]`) → Global `default_model`
- **Single & Bulk Switching:** `flora bot set-model <bot> <model>`, `--room payments/#backend`, `--role implementer`, `--bots a,b`, or `--all` — all backed by `/v1/bots/bulk-model` for Desktop & Android too.
- **ACP Model Forwarding:** For ACP bots, forwards the selected model via ACP's `session/set_config_option` (when advertised) or harness flags/env.

### 6.3 Prompt Caching & Cost Optimization Strategy

In multi-bot rooms and long coding loops, **prompt caching saves 70–95% of input token cost**. Flora enforces KV prefix stability as an architectural invariant (`providers/cache_policy.colibri`):

#### 1. Universal 4-Layer Append-Only Prompt Layout (Every Provider)
1. **Layer 1 — Frozen Tool Definitions (Compact via Named Toolsets):** Filtered by the bot's named toolset (`coding`, `readonly`, `research`, `coordinator`, `ops`) + MCP allowlist, sorted deterministically by tool name and JSON schema key order; **never mutated or reordered mid-thread**.
2. **Layer 2 — Frozen Static System Block:** Shared `USER.md`, bot's `SOUL.md`, read-only `rules.toml` summary, role rules, skill index, and initial `MEMORY.md` snapshot — **strictly zero volatile fields** (no `now()`, request IDs, or live git status).
3. **Layer 3 — Immutable Append-Only History:** Prior messages are never mutated in place. Uses **batched threshold compaction (~80% context)** instead of per-turn sliding-window eviction (which would bust 100% of the cache every turn).
4. **Layer 4 — Dynamic Tail Context (Appended Last):** Current timestamp, git branch, Blackboard doc reads, FTS5 recall results, on-demand `SKILL.md` bodies, taint notices, and mid-thread `MEMORY.md` edits go **only at the tail**.
5. **Multi-Bot & Out-of-Band Cache Hygiene:** Each bot maintains its own append-only view of room messages, large specs live on the **Group Blackboard** (read on demand at the tail), and **Auto-Review** runs out-of-band on `fast_model` so it never disturbs the main bot's cached prefix.

#### 2. Provider-Exact Cache Wiring
| Provider / Wire | Mechanism | Flora's Implementation |
|---|---|---|
| **Anthropic Messages** *(Direct, Command Code `/messages`, OpenCode Go `/anthropic/v1/messages`)* | Explicit `cache_control: {"type": "ephemeral"}` (5m default, optional `1h` TTL) | Block-array `system` (never flattened string) + **3 breakpoints**: (1) last tool def, (2) end of frozen system block, (3) last stable message block before newest turn (sliding forward each turn). Auto-degrades if a gateway rejects `cache_control`/`ttl`. |
| **DeepSeek Direct** | Automatic Disk Context Caching (80–98% hit discount, zero write surcharge) | Byte-identical Layers 1–3 + deterministic sorted-key JSON; **never** send unsupported `cache_control` fields. Parse `prompt_cache_hit_tokens` & `prompt_cache_miss_tokens`. |
| **OpenRouter** | Provider **Sticky Routing** (60m inactivity TTL) + explicit `cache_control` passthrough (Claude/Alibaba) or implicit caching (OpenAI/DeepSeek/Gemini) | Attach block-form `cache_control` on explicit-caching families; **do not** override `provider.order` by default (manual `provider.order` disables OpenRouter sticky routing). Parse `prompt_tokens_details.cached_tokens`. |
| **OpenCode Go** | Session-affinity routing + per-wire caching | Always send stable `x-opencode-session: <thread_id>` + `User-Agent: flora/<ver>`. Use `cache_control` on `/anthropic/v1/messages`; **never** send unsupported `promptCacheKey`/`setCacheKey`. |
| **Command Code** | Cross-turn prefix caching + Anthropic `cache_control` on `/provider/v1/messages` | Stable thread ID & byte-identical prefix on `/chat/completions`; 3-breakpoint `cache_control` on `/messages` routes. |

#### 3. Cache Observability & Prefix Hash Guard
- **Prefix Hash Guard:** On every turn, `florad` hashes the serialized `[tools, system, prior_messages]` bytes. Unexpected mutations trigger a `CACHE_PREFIX_MUTATION` warning with the exact layer that shifted.
- **Normalized Usage & Telemetry:** Every stored message tracks `input_tokens`, `cache_read_tokens`, `cache_write_tokens`, `output_tokens`, `cache_hit_pct`, and estimated USD — shown live via `/usage`, `flora stats`, and `/v1/stats`.

### 6.4 ACP (Agent Client Protocol) Harness Bridge

### Embedded mora engine (default)

`harness/mora_loop.colibri` (`run_mora_turn`) runs a bot turn with the [mora](https://github.com/jalatodeguerra/mora) coding agent used as a Colibri library (`[dependencies] mora = { git = ..., rev = ... }`), in-process, with Flora's observable behaviour (DB rows, thread status, EventBus events, `done` / `handoff_required`, taint, cancel, approvals, Auto-Review, redaction, usage). `run_bot_turn` picks it for every engine that is not `acp` (`mora`, empty, unknown). The former `native` engine is retired: `engine = "native"` still parses (as `mora`) and a storage migration (v4) moved stored `native` bots to `mora`. Shared per-turn helpers live in `harness/bot_support.colibri`; the provider routing key is the bot id, so a new thread's first call shares the prompt-cache prefix of the bot's other threads.

- **Providers:** Flora's provider config stays the source of truth. `resolve_provider_spec` results become mora `ProviderSpec`s (same endpoints, headers, wire choice, caching) and the API key is handed to mora's `Registry.set_keys` in memory. The fallback models become mora's model chain (any error moves on to the next model: `AgentConfig.fallback_on_error`). `routing_id` is the bot id, so the OpenCode Go `x-opencode-session` header is shared by a bot's threads and a new thread's first call can hit the prompt cache.
- **Tools:** the toolset decides which of mora's coding tools exist (`read`, `write`, `edit`, `bash` + `bash_output` / `bash_kill`, `grep`, `find`, `ls`; `readonly` has no `bash` / `write` / `edit`); Flora-only tools (memory, skills, drafts, handoff, room, blackboard, task and coordinator tools) and MCP tools are wrapped as mora tools over Flora's existing executors, keeping `marks_tainted` and `handoff_requested`. mora's `todo` (a per-turn plan) is offered; its web tools are not.
- **Approvals:** a mora `Hooks.before_tool` runs `ApprovalGatekeeper.evaluate_static` (hard `[never]` rules, grants, taint, policy), Auto-Review and `request_and_wait` under Flora's names (`bash` -> `run_shell`, `write` -> `write_file`, `edit` -> `edit_file`, `read` -> `read_file`, `ls` -> `list_dir`, `find` -> `glob`), so existing grants and rules apply. The file tools stay confined to the workspace (`fs_tools.resolve_workspace_path`). mora vets a whole tool batch before running it, so a call that follows an MCP call in the same message is treated as tainted.
- **History:** Flora's DB is the single source of truth. The model context is rebuilt from the thread's rows every turn (tool calls and results included, `compact_history` for long threads) into an in-memory mora store; the rows are deterministic, so the prompt prefix is byte-stable between turns, and rows written by rooms, handoff resume or other bots are seen without a second store to keep in sync. mora's own compaction is off.

A bot with `engine = "acp"` runs any ACP v1/v2 harness as a managed subprocess via `flora_native.PipeChild`:

```toml
[harnesses.opencode]
command = "opencode"
args = ["acp"]

[harnesses.claude]
command = "claude-agent-acp"
args = []

[harnesses.commandcode]
command = "cmd"
args = ["acp"]

# Built-in presets (no entry needed): opencode, claude, commandcode, codex, mora.
# `acp_harness = "mora"` runs `mora acp`; an entry with the same name overrides the preset,
# e.g. to set MORA_HOME or a provider key:
[harnesses.mora]
command = "mora"
args = ["acp"]

[harnesses.mora.env]
MORA_HOME = "/srv/flora/mora"
```

- **Lifecycle:** `initialize` → optional `authenticate` → `session/new` (with bot workspace/worktree `cwd` & `mcpServers`) or `session/load`/`session/resume` → optional `session/set_config_option` (model) → `session/prompt` → streaming `session/update` notifications → `session/cancel`.
- **mora (`mora acp`):** providers, keys and the default model come from mora's own `$MORA_HOME/config.json` and environment; Flora picks the model per turn with `session/set_config_option {configId: "model", value: "provider/model"}` (the id format of Flora's model ids, e.g. `opencode-go/deepseek-v4.1-flash`) and keeps one ACP session per thread (`session/resume`, mora advertises `sessionCapabilities.resume`). mora asks `session/request_permission` before `write`, `edit` and `bash`; Flora's gatekeeper answers (a user's "no" is sent as a `reject` option, not as `cancelled`). The bot's `mcp_servers` are converted to the ACP `mcpServers` shape (`env`/`headers` as `[{name, value}]`, HTTP entries with `type: "http"`).
- **ACP tool identity:** grants, policy and audit match on a stable tool name, never on the toolCall `title` (that is display text such as "Run: echo hi"). The name is the agent's own, from `_meta.toolName` or `_meta["mora/tool"]` (mora sends `_meta.toolName`), aliased to Flora's native names (`bash` -> `run_shell`, `write` -> `write_file`, `edit`/`hashline_edit` -> `edit_file`, `read` -> `read_file`; anything else, such as `mcp__srv__tool`, is kept as is). Without a name it is derived from the ACP `kind`: `execute` -> `run_shell`, `edit` -> `edit_file`, `read` -> `read_file`, `search` -> `grep`, `fetch` -> `web_fetch`, `think` -> `think`, `delete` -> `acp_delete`, `move` -> `acp_move`, `other` -> `acp_other`. A grant stored under the agent's own spelling (`bash`) also matches. Risk comes from the `kind` as before.
- **MCP allowlists for ACP bots:** the `mcpServers` of `session/new` are filtered per server, with Flora's MCP rules: disabled servers are dropped; a server with its own `allowlist` is kept; otherwise the bot's `mcp_allowlist` applies (empty = all servers; a bare server name, `server/*`, `mcp__server__*` or any `server/...` / `mcp__server__...` entry keeps that server; entries scoped to other servers do not; a bare entry that is not a configured server's name may be a raw tool name and keeps every server). **Limitation:** a per-tool allowlist inside a server (a server's `allowlist`, or `server/tool` / `mcp__server__tool` entries) cannot be enforced by passing config to an external agent, which connects to the server itself and sees all of its tools. It could only be enforced at permission time, and only if the agent asks `session/request_permission` for MCP tools; mora asks for `write`, `edit` and `bash` only, so for ACP bots such entries narrow the set of servers but not the tools of a kept server.
- **Unified Approvals & Rooms:** `session/request_permission` routes into Flora's **Approval Gatekeeper**, and ACP bot replies stream straight into the shared Room feed & Task Board just like mora bots.

---

## 7. Persistent Data Model (SQLite + FTS5)

Stored at `~/.flora/flora.db` (local) or `/var/lib/flora/flora.db` (remote):

- **`bots`**: `id`, `name` (unique slug), `display_name`, `role`, `is_coordinator` (bool), `profile_dir`, `engine` (`mora` (default) | `acp`; empty, unknown or the retired `native` means `mora`), `provider_id`, `model`, `fast_model`, `fallback_models_json`, `acp_harness`, `toolset`, `mcp_allowlist_json`, `workspace_path`, `approval_policy` (`strict` | `balanced` | `auto`), `learning_enabled`, `mcp_servers_json`, `created_at`, `updated_at`
- **`room_groups`**: `id`, `name` (unique slug), `description`, `repo_path`, `blueprint`, `budget_usd_limit`, `budget_token_limit`, `created_at`
- **`rooms`**: `id`, `group_id` (nullable for global rooms), `name`, `purpose`, `lead_bot_id`, `paused` (bool), `max_hops`, `budget_usd_limit`, `created_at`
- **`room_members`**: `room_id`, `bot_id`, `role`, `joined_at`
- **`threads`**: `id`, `bot_id` (nullable if room-backed), `room_id` (nullable if DM), `title`, `model_override`, `acp_session_id`, `status` (`idle` | `running` | `waiting_approval` | `handoff_required` | `paused`), `handoff_note`, `tainted` (bool), `last_prefix_hash`, `created_at`, `updated_at`
- **`messages`** + **`messages_fts` (FTS5)**: `id`, `thread_id`, `room_id`, `sender_type` (`user` | `bot` | `system` | `cross_room`), `sender_bot_id`, `from_room_id`, `role` (`user` | `assistant` | `tool` | `system`), `content`, `reasoning_content`, `tool_calls_json`, `tool_call_id`, `model_used`, `usage_json`, `created_at`
- **`tasks`**: `id`, `group_id`, `room_id`, `title`, `description`, `assignee_bot_id`, `reviewer_bot_id`, `status` (`backlog` | `in_progress` | `in_review` | `blocked` | `done`), `git_branch`, `worktree_path`, `created_by`, `created_at`, `updated_at`
- **`task_dependencies`**: `task_id`, `depends_on_task_id`
- **`blackboard_docs`**: `id`, `group_id`, `name`, `path`, `locked` (bool — human-writable only when true), `version`, `updated_by`, `updated_at`
- **`drafts`**: `id`, `bot_id`, `thread_id`, `room_id`, `kind` (`patch` | `pr` | `command` | `message` | `custom`), `title`, `body`, `action_payload_json`, `status` (`pending` | `executed` | `discarded`), `created_at`, `resolved_at`
- **`routines`**: `id`, `bot_id`, `room_id`, `name`, `trigger_type` (`cron` | `interval` | `webhook`), `schedule_expr`, `hook_name`, `hook_secret_hash`, `prompt`, `model_override`, `mode` (`read_only` | `draft_first` | `act`), `quiet_no_reply` (bool), `thread_mode`, `enabled`, `next_run_at`, `last_run_at`
- **`model_cache`**: `provider_id`, `model_id`, `display_name`, `context_length`, `capabilities_json`, `supported_endpoints_json`, `fetched_at`
- **`review_decisions`** · **`review_outcomes`** · **`review_groups`**: the risk-based review decision log (per task: diff hash, branch commit, `tier`, reasons, categories, `route`, `status`, reviewer/human approver, `landed_by`) and the outcomes later recorded for landed changes (`ok` | `revert` | `fixforward` | `incident`)
- **`approvals`** · **`approval_grants`** · **`audit_log`**: pending approvals, scoped grants (`thread`/`bot` + `expires_at`), and immutable audit trail

---

## 8. Daemon HTTP + SSE API (`florad`)

Built in Colibri on top of `httpd` (streamed responses + coroutine concurrency):

| Endpoint | Purpose |
|---|---|
| `GET /v1/health` · `GET /v1/stats` | Health, mode, active bots/rooms, token & cache hit-rate / cost stats |
| `GET / PUT /v1/user` · `GET / PUT /v1/rules` | Inspect & edit shared `USER.md` and 3-tier/Auto-Review `rules.toml` |
| `GET /v1/providers` · `GET /v1/models` · `POST /v1/models/refresh` | Providers & unified searchable live model catalog |
| `GET / POST /v1/bots` · `GET / PATCH / DELETE /v1/bots/:id` · `POST /v1/bots/bulk-model` | Bot CRUD, role/toolset/model assignment, single or fleet-wide model switching |
| `GET / PUT /v1/bots/:id/soul` · `/memory` · `GET / POST /v1/bots/:id/skills` · `/recall?q=` | Remote `SOUL.md`/`MEMORY.md` editing, skills, and FTS5 recall |
| `GET / POST /v1/groups` · `POST /v1/groups/spawn` · `GET /v1/groups/:id/standup` | Room Groups, blueprint spawning, and Coordinator standup digests |
| `GET / POST /v1/groups/:id/blackboard` · `GET / PUT /v1/groups/:id/blackboard/:doc` | Shared Group Blackboard docs (with `locked` enforcement) |
| `GET / POST /v1/rooms` · `POST /v1/rooms/:id/members` · `POST /v1/rooms/:id/pause` | Room CRUD, bot membership/roles, pause/resume |
| `GET / POST /v1/rooms/:id/messages` · `GET /v1/rooms/:id/stream` (SSE) | Multi-bot room feed, send message / cross-room handoff, live SSE stream |
| `GET / POST / PATCH /v1/tasks` · `POST /v1/tasks/:id/deps` | Shared Task Board + DAG dependencies |
| `GET /v1/review/policy` · `GET /v1/review/tasks/:id` · `POST /v1/review/outcomes` · `GET /v1/review/stats` | Risk-based review: effective `review.toml` policy, a task's routing decisions, outcome recording, auto-landed vs human stats |
| `GET / POST /v1/bots/:id/threads` · `PATCH /v1/threads/:id` · `POST /v1/threads/:id/messages` · `POST /v1/threads/:id/resume` · `GET /v1/threads/:id/stream` | Direct bot threads, per-thread model overrides, streaming turns, human handoff resume, cancel |
| `GET /v1/drafts` · `PATCH /v1/drafts/:id` · `POST /v1/drafts/:id/execute` · `DELETE /v1/drafts/:id` | Draft-First queue: inspect, edit, approve & execute, or discard staged actions |
| `POST /v1/hooks/:name` | HMAC/token-verified incoming event/webhook trigger endpoint |
| `GET /v1/events` (SSE) | Global multiplexed event stream (approvals, handoffs, drafts, blockers, milestones, room updates) |
| `GET /v1/approvals` · `POST /v1/approvals/:id/resolve` · `GET /v1/audit` | Scoped approvals (`once`/`grant_thread`/`grant_bot`/`deny`) & immutable audit trail |
| `GET / POST / PATCH / DELETE /v1/routines` | Quiet heartbeat, cron, and webhook-driven routines |

**Security model:** Local bind defaults to `127.0.0.1:7420` + auto-generated token; remote bind requires explicit `--token` / `FLORA_API_TOKEN`. Provider/daemon secrets stay strictly in `florad` and are scrubbed from tool shells. Deterministic redaction strips API keys, private keys, OTPs, and magic login links before LLM ingestion; `MEMORY.md`/`USER.md` writes are injection-scanned; hard `never` rules are enforced in daemon code; external tool results taint the turn and escalate side effects.

---

## 9. CLI Experience (v1)

```bash
# Setup, providers & unified model discovery
flora init                                  # creates `chief`, ~/.flora/USER.md, and rules.toml
flora auth set openrouter                   # or deepseek, command-code, opencode-go
flora models list --search kimi
flora models refresh

# Talk to your Main Coordinator (default entrypoint)
flora                                       # opens REPL with `chief`
# > "Spin up a payments group from fullstack-squad for ~/code/payments and build invoice pagination"

# Or manage Groups, Blueprints, Rooms, Bots, Toolsets & Locked Specs directly
flora group spawn payments --blueprint fullstack-squad --repo ~/code/payments
flora blackboard lock payments API_CONTRACT.md
flora room list payments                    # #coord, #backend, #frontend, #qa
flora room join payments/#backend           # live multi-bot room REPL (watch, /pause, /steer, /model)
flora room send payments/#frontend "Check API_CONTRACT.md on the blackboard and wire up pagination"

# Switch models per bot, per role, per room, or fleet-wide
flora bot set-model api-dev opencode-go/deepseek-v4.1-flash
flora bot set-model --role reviewer command-code/kimi-k3
flora bot set-model --room payments/#frontend @coding
flora bot set-model --all @fast

# Shared Task Board, Drafts, Handoffs, Standups & Cache/Cost Telemetry
flora task list payments                    # Kanban / dependency tree view
flora drafts list                           # inspect staged patches, PRs, replies
flora drafts execute <id>                   # approve & execute (or `flora drafts edit/discard <id>`)
flora resume <thread-id>                    # resume after completing a human handoff (2FA/login/manual step)
flora review policy payments --path src/billing/a.rs   # effective review.toml policy for a path
flora review explain <task-id>              # why a change was routed to a human or auto-landed
flora review outcome <task-id> revert       # record what happened after landing (ok|revert|fixforward|incident)
flora review stats                          # auto-landed vs human decisions, outcomes per tier
flora standup                               # Coordinator rollup across all groups
flora stats                                 # Token spend + prompt cache hit % by bot/provider

# Quiet heartbeats, webhooks, 3-tier rules, scoped approvals & audit log
flora routine add chief --every "0 9 * * 1-5" --mode read_only \
  --prompt "Compile morning standup across all active groups."
flora routine add ops --every "*/30 * * * *" --mode draft_first --quiet \
  --prompt "Check CI & server health. Stage fix drafts for failures; otherwise reply NO_REPLY."
flora hook add ci-failed --room payments/#backend --prompt "Triage failing CI payload and stage a fix draft"
flora rules list                            # inspect allow/ask/never + plain-English Auto-Review rules
flora approvals list
flora approve <id> --scope thread
flora audit tail

# Local & remote daemon control
flora daemon start | stop | status
flora remote add cloud https://flora.example.com --token ...
flora remote use cloud
flora remote use local
```

---

## 10. Path to Desktop, Android & Chat Bridges (Phases 2–3)

Because `florad` owns all orchestration, rooms, tasks, drafts, and streaming over `/v1` HTTP + SSE:
- **Desktop App (Phase 2):** Tauri (Rust + web UI) or native Rust UI embedding/spawning `florad` locally while switching seamlessly to remote `florad` profiles. Layout mirrors the architecture: **Coordinator home** + **Room Group sidebar (`#backend`, `#frontend`, ...)** + **Kanban Task Board** + **Drafts & Approvals inbox** + **Blackboard/SOUL/USER/MEMORY editor** + **live cache/cost meter** + **interactive Pages/deliverable cards**.
- **Android App (Phase 3):** Lightweight Kotlin/Jetpack Compose (or Flutter) app talking to your remote `florad` over HTTPS/Tailscale. Designed for texting your **Main Coordinator**, peeking into live rooms, reading **Standup digests**, switching bot/room models, and **one-tap push approvals, draft sign-offs, & handoff resumes** (via webhook / ntfy / FCM).
- **Optional Chat Bridges:** Thin Telegram / Discord / Slack adapters subscribing to `/v1/events` so you can talk to `chief` or rooms from existing chat apps too.

---

## 11. Phased Implementation Milestones

Each milestone produces a clean, tested, runnable slice — no big-bang rewrites:

- **Milestone 0 — Toolchain & Native Bridge**
  - Build/verify the `colibri` CLI (from [Colibri](https://github.com/jalatodeguerra/Colibri)).
  - Scaffold [flora](../README.md): `colibri.toml`, `native/flora-native` (`HttpStream` + `PipeChild`), SQLite setup, and deterministic `core/json_util.colibri`.
  - Unit tests verifying SSE streaming & bidirectional child process pipes from Colibri.
- **Milestone 1 — Core Daemon, Storage, Providers & Prompt Caching**
  - SQLite schema & FTS5 migrations, shared `USER.md` + per-bot profile manager (`SOUL.md`, `MEMORY.md`, `skills/`).
  - `providers/cache_policy.colibri` (4-layer append-only layout, provider breakpoints, prefix hash guard).
  - `wire_openai` & `wire_anthropic` streaming adapters + **Command Code**, **OpenCode Go**, **OpenRouter**, **DeepSeek**, and BYOK + live model catalog & role tiers.
  - `florad` HTTP + SSE server (`httpd`) with auth and local auto-start.
- **Milestone 2 — Native Agent Loop, Toolsets, Security/Redaction, Drafts & Base CLI**
  - Built-in tools (`fs`, scrubbed `shell`, `grep/glob`, `memory` + FTS5 recall, `skill_save`, `draft_create`, `request_handoff`) + named `toolsets.colibri`.
  - `core/redaction.colibri` (deterministic secret/OTP/magic-link scrubber + memory-write injection scan).
  - 3-tier Policy (`allow`/`ask`/`never`) + plain-English Auto-Review (`rules.toml` via `fast_model`) + scoped grants + taint escalation + audit log + post-task skill distillation nudge.
  - Draft-First queue (`flora drafts`) & human handoff (`handoff_required` + `flora resume`).
  - Base `flora` CLI (`init`, `auth`, `models`, `bot`, `chat` REPL, `send`, `drafts`, `rules`, `approvals`, `resume`, `audit`, `stats`).
- **Milestone 3 — Main Coordinator, Rooms, Room Groups, Task DAG, Blackboard & Circuit Breakers**
  - `orchestrator/` modules: Main Coordinator (`chief`) with orchestration tools, multi-bot Rooms with `@mention` routing & `NO_REPLY`, Room Groups & cross-room `send_to_room`.
  - Shared Task Board with DAG dependency auto-wake & Group Blackboard docs (including `locked = true` read-only specs).
  - Hop counter, ping-pong loop detector, and per-room/group/daily token & USD budget circuit breakers.
  - Live `flora room join` REPL + `flora task` + `flora blackboard` CLI commands + multi-bot integration tests.
- **Milestone 4 — Git Worktrees, Room Blueprints, Role Model Tiers & Smart Standups**
  - Automatic per-bot/task `git worktree` provisioning & diff/merge helpers.
  - TOML Room Blueprints (`fullstack-squad.toml`, `research-desk.toml`, `security-audit.toml`) + `flora group spawn`.
  - Bulk model switching (`--role`, `--room`, `--bots`, `--all`) + `flora standup` & Coordinator noise filtering.
- **Milestone 5 — ACP Harness Bridge & MCP Client**
  - `acp_client.colibri` (JSON-RPC 2.0 over `PipeChild`, session lifecycle, model config forwarding, unified permission bridging, mixed-engine rooms).
  - `mcp_client.colibri` (stdio + Streamable HTTP tool discovery & MCP allowlist filtering).
  - Integration tests with mock ACP harness & mock MCP server.
  - `tests/m5_mora_acp.colibri`: the real ACP client against the real `mora acp` and mora's mock LLM server (text, session reuse, fs callbacks, approvals, cancel, MCP). Needs `MORA_BIN` (or `mora` on PATH) and `MORA_SRC` (a mora checkout) or `MORA_MOCK_SERVER`, plus `python3`; skips with a `SKIPPED:` line otherwise.
- **Milestone 6 — Quiet Routines, Event Webhooks & Remote Cloud Deployment**
  - Cron/interval scheduler coroutine (`read_only` / `draft_first` / `act` modes + `NO_REPLY` suppression) + `POST /v1/hooks/:name` HMAC-verified webhook triggers.
  - `flora remote` profile management, `Dockerfile` / `docker-compose.yml`, and remote VPS/Tailscale deployment guide.
- **Milestone 8 — Risk-Based Review Routing**
  - `review.toml` policy (workspace, group and per-repo-folder, nearest wins), deterministic pre-checks, fail-closed model classifier, routing at `in_review` -> `done` through the approvals queue, decision log + outcomes (migration v3), `flora review policy|explain|outcome|stats`, standup monitor and auto-land suspension. See 4.8.
- **Phase 2 / v2 Expansion** *(after v1 CLI + daemon is rock-solid)*
  - **Accessibility-tree-first** persistent browser tool (Muse-inspired), surrogate-credential egress proxy, pluggable `MemoryProvider` interface (Honcho/Mem0), self-authored custom connectors, stale-task/quiet-thread watcher, interactive Pages/deliverable cards, optional Telegram/Discord bridges, **Desktop app**, **Android app**, and **Hybrid Local + Cloud Rooms**.

---

## 12. Upstream Colibri Issue Backlog

Whenever we hit a genuine gap or bug in [Colibri](https://github.com/jalatodeguerra/Colibri), we will file a concise, reproducible issue matching the repo's style:

1. **Enhancement: `http` streaming responses (chunked / SSE)** — `http.request` currently buffers the full response; streaming readers would let Flora consume LLM SSE and daemon streams in pure Colibri.
2. **Enhancement: `process.Child` interactive stdin/stdout/stderr pipes** — live pipe handles (`stdin.write`, `stdout.read_line`) would enable native ACP and stdio MCP transports without a Rust binding.
3. *(Future, as needed)* **Enhancement: `io` raw terminal / TTY mode** — for building a richer full-screen TUI directly in Colibri.
4. *(Already tracked)* `#159` (`json.encode` omitting `none` fields) — handled cleanly via `core/json_util.colibri` until `#159` lands.
