# Flora

An open-source, self-hostable **Grok Bot / AI Team Workspace alternative** written in [Colibri](https://github.com/jalatodeguerra/Colibri).

Talk to a single **Main Coordinator** bot (your Chief of Staff) that manages **Rooms**, **Room Groups** (e.g., `#backend`, `#frontend`, `#qa`), **specialized bots** with roles and models, a **shared Task Board (DAG)**, a **Group Blackboard**, and **cross-room collaboration** — running locally or remotely on one daemon built to power **CLI**, **Desktop**, and **Android** clients.

> **Status:** v1 CLI + `florad` Daemon complete (Milestones 0–6 implemented and tested). See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for architecture & roadmap and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for local/remote cloud deployment.

---

## Core Capabilities

- **One Chief of Staff, Many Specialist Rooms:** Converse with your Main Coordinator (`chief`) by default, or drop live into any Room (`payments/#backend`) to observe streaming turns, steer bots, pause/resume work, or swap models mid-flight.
- **Room Groups, Cross-Room Handoffs & Shared Blackboard:** Organize rooms by project or life area with reusable TOML **Room Blueprints**, structured `send_to_room` handoffs, versioned Group Blackboard specs (with `locked = true` read-only contracts), a **DAG Task Board** with dependency auto-wake, and automatic per-task **git worktree** isolation.
- **Multi-Provider LLM + Dual-Engine ACP Rooms:** Mix **Flora's agent engine** (the [mora](https://github.com/jalatodeguerra/mora) coding agent embedded in-process, with Flora's own loop kept as `engine = "native"`; powered by **Command Code**, **OpenCode Go**, **OpenRouter**, **DeepSeek**, or generic OpenAI/Anthropic BYOK endpoints) with external **ACP (Agent Client Protocol)** harnesses (OpenCode, Claude Code, Command Code, Codex, Gemini CLI, mora) in the same room under one thread feed, task board, and approval queue.
- **Prompt-Cache-First Architecture:** Enforces a universal 4-layer append-only prompt layout, deterministic sorted-key JSON serialization, batched context compaction, provider-exact caching (Anthropic 3-breakpoint `cache_control`, DeepSeek disk caching, OpenRouter sticky routing, OpenCode Go session affinity), and a live prefix-hash guard with token/cache hit-rate telemetry.
- **Defense-in-Depth Guardrails & Calm Proactive Work:** Secrets stay inside `florad` and are scrubbed from tool shells; deterministic redaction strips keys/OTPs/magic links before LLM ingestion; 3-tier `allow`/`ask`/`never` rules pair with plain-English Auto-Review (`rules.toml`); **Draft-First** staging (`flora drafts`), **human handoff** pause/resume, quiet heartbeats (`NO_REPLY`), webhook triggers, and anti-loop/budget circuit breakers keep autonomous teams safe and calm.
- **Risk-Based Review Routing:** A `review.toml` policy (workspace default, per group, per repo folder; nearest wins) decides per change who must approve it before a task lands: deterministic always-human rules (billing, payments, auth, credentials/secrets, user data, security, migrations, size) first, then a model classifier fed your plain-English description of where mistakes are expensive. Low-risk changes can land on the reviewer bot's OK when you opt in with `auto_land = true`; everything else goes to you as an approval. Every decision is logged, outcomes (`flora review outcome <task> revert|fixforward|incident|ok`) feed `flora review stats` and the standup, and auto-landing pauses after bad outcomes. Off by default: with no `review.toml` nothing changes.
- **Daemon-First, Local & Remote (`CLI -> Desktop -> Android`):** All orchestration, storage (SQLite + FTS5), tools, MCP, and ACP harnesses live inside **`florad`** behind a single HTTP + SSE `/v1` API — auto-starting locally on `127.0.0.1:7420` or connecting seamlessly to a remote VPS / Docker / Tailscale daemon.

---

## Planned CLI Workflow (v1)

```bash
# Initialize workspace (`chief`, ~/.flora/USER.md, rules.toml) & configure providers
flora init
flora auth set openrouter       # or deepseek, command-code, opencode-go
flora models list --search kimi

# Talk to your Main Coordinator
flora

# Spawn a multi-room project team from a blueprint & lock critical specs
flora group spawn payments --blueprint fullstack-squad --repo ~/code/payments
flora blackboard lock payments API_CONTRACT.md
flora room join payments/#backend

# Switch models per bot, per role, per room, or fleet-wide
flora bot set-model --role reviewer command-code/kimi-k3
flora bot set-model --room payments/#frontend opencode-go/deepseek-v4.1-flash

# Review tasks, staged drafts, approvals, standups, and prompt-cache telemetry
flora task list payments
flora review explain <task-id>   # why a change needs you (or did not)
flora review stats               # auto-landed vs human decisions and their outcomes
flora drafts list
flora standup
flora stats

# Switch between local and remote `florad` instances
flora remote add cloud https://flora.example.com --token <token>
flora remote use cloud
```

---

## Architecture & Roadmap

Flora is written primarily in idiomatic Colibri, keeping its Rust binding crate (`native/flora-native`) strictly minimal (only primitives missing from Colibri's standard library today: streaming HTTP/SSE client responses and bidirectional subprocess stdio pipes).

Client roadmap:
1. **v1 (Current Focus):** `florad` daemon + full-featured `flora` CLI & live Room REPL (local & remote).
2. **Phase 2:** Desktop app backed by local or remote `florad`.
3. **Phase 3:** Android app backed by remote `florad` (Coordinator chat, room monitoring, standups, one-tap approvals & draft sign-offs).

Read the full specification, data model, API surface, prompt-caching design, and milestone breakdown in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.
