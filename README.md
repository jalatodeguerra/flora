# Flora

An open-source, self-hostable **Grok Bot / AI Team Workspace alternative** written in [Colibri](https://github.com/jalatodeguerra/Colibri).

Flora gives you a single **Main Coordinator** bot (`chief`, your Chief of Staff) that orchestrates **Rooms**, **Room Groups** (e.g. `#coord`, `#backend`, `#frontend`, `#qa`), **specialized bots** with roles and model tiers, a **shared Task Board (DAG)**, and a **Group Blackboard** — running locally or remotely on one daemon (`florad`) with a thin CLI-first client.

> **Documentation:** [Architecture & Design](docs/ARCHITECTURE.md) · [CLI Reference](docs/CLI_REFERENCE.md) · [Self-Hosting & Deployment](docs/DEPLOYMENT.md)

---

## Core Architecture

Flora is built **daemon-first and Colibri-first**:

- **`florad` Daemon (Colibri + `httpd` + SQLite FTS5):** Owns all bots, rooms, room groups, task DAG state, blackboard documents, memory/skill profiles, scheduled routines, webhook triggers, guardrails, surrogate egress vault, and federation relay behind a unified HTTP/1.1 + SSE `/v1` API.
- **Thin `flora` CLI & Streaming REPL:** Speaks only to `florad` over `/v1`, transparently auto-starting a local daemon on `127.0.0.1:7420` (unless `--no-auto-daemon` or `FLORA_NO_AUTO_DAEMON=1`) or targeting a remote profile (`flora remote use cloud`).
- **Minimal Native Bridge (`native/flora-native`):** Keeps Rust bindings strictly minimal — isolating only primitives absent from Colibri's stdlib today (streaming HTTP/SSE client responses and bidirectional subprocess stdio pipes).

---

## Capabilities

- **Coordinator (`chief`), Rooms, Groups & TOML Blueprints:** Converse with `chief` by default, spawn entire multi-room teams (`fullstack-squad`, `research-desk`, `security-audit`, or custom TOML blueprints), coordinate via a **shared Task DAG** with dependency auto-wake, isolate code changes in per-task **git worktrees**, lock canonical specs on the **Group Blackboard**, and generate executive **Standup** digests (`flora standup`).
- **Prompt-Cache-Optimized Multi-Provider Engine:** Enforces a 4-layer append-only prompt prefix, deterministic sorted-key JSON serialization, batched context compaction, live prefix-hash guards, and provider-exact caching across **Command Code**, **OpenCode Go**, **OpenRouter**, **DeepSeek**, and generic OpenAI/Anthropic **BYOK** endpoints.
- **Dual-Engine Native & ACP Harnesses:** Mix Flora's built-in native tool-calling loop with external **ACP (Agent Client Protocol)** harnesses (OpenCode, Claude Code, Command Code, Codex, Gemini CLI) in the same room under one thread feed, task board, and approval queue.
- **MCP (Stdio & Streamable HTTP):** Connects to external Model Context Protocol servers over stdio (`PipeChild`) or Streamable HTTP (`application/json` + SSE) with per-bot tool allowlists, deterministic sorting, secret redaction, and taint tracking.
- **Hermes-Style Self-Improving Skill Distillation:** Maintains shared `~/.flora/USER.md` alongside per-bot `SOUL.md`, `MEMORY.md`, and reusable `SKILL.md` procedures distilled from multi-step turns and security-scanned before saving.
- **Duet Stale-Task Watcher, Quiet Heartbeats & HMAC Webhooks:** Detects stalled `in_progress`/`in_review` tasks (`stale_task_nudge`), runs cron/interval routines with `NO_REPLY` quiet suppression (`read_only`, `draft_first`, `act`), and verifies inbound `POST /v1/hooks/:name` triggers using constant-time HMAC-SHA256 (`X-Hub-Signature-256`, `X-Flora-Signature`, `X-Flora-Hook-Secret`).
- **SurrogateVault Egress & SSRF-Guarded `http_fetch`:** Keeps real API credentials inside `florad` (`~/.flora/egress.toml`, env-var-backed only — plaintext secrets are rejected on boot). Bots reference surrogate tokens (`flora_surrogate_<name>_...`), and `florad` enforces HTTPS, host allowlists, private-IP/SSRF blocking, and response secret scrubbing.
- **Declarative Custom Connectors:** Register REST API integrations as TOML specs (`~/.flora/connectors/<slug>.toml`) with path-template traversal checks, automatic `external` risk elevation on mutating methods, SurrogateVault header injection, and fail-closed private-network gating (`FLORA_ALLOW_PRIVATE_CONNECTORS=1`).
- **Accessibility-Tree Browser Tool & Human Handoff Walls:** Muse-inspired `browser_open`, `browser_snapshot`, and `browser_act` tools connect to an external Playwright/CDP accessibility bridge (`FLORA_BROWSER_BRIDGE_URL`) with SSRF guards, secret scrubbing, and automatic `handoff_required` pauses when encountering CAPTCHA, 2FA/OTP, login/SSO, or payment checkout walls (`flora resume <thread-id>`).
- **Pluggable `MemoryProvider`:** Combines local SQLite FTS5 BM25 recall (`memory_chunks` + message history) with optional external REST memory backends (Honcho, Mem0, or custom HTTP endpoints via `~/.flora/memory_provider.toml`) and graceful local fallback.
- **Live Telegram & Discord Chat Bridges:** Stateless webhook endpoints (`POST /v1/bridges/telegram`, `POST /v1/bridges/discord`) configured via `~/.flora/bridges.toml` with constant-time secret verification, slash commands (`/approve`, `/deny`, `/resume`, `/standup`), channel-to-room routing, and platform-safe reply chunking.
- **Hybrid Local + Cloud Peer Federation:** Register local and remote `florad` peers (`~/.flora/peers.toml`), check health (`flora peer ping`), and relay cross-daemon room messages (`POST /v1/federation/relay`) with hop-limit circuit breakers, secret redaction, and bounded message deduplication.
- **Pre-Flight Diagnostics:** Run `flora doctor [--json] [--ping-peers]` to verify workspace files, SQLite health, provider credentials, egress rules, connectors, bridges, memory provider, browser bridge, and federation peers.

---

## Quick Start

> **Note on `colibri build`:** Due to an upstream Colibri packed-binary issue (`jalatodeguerra/Colibri#190`), use `colibri run . -- ...` from the repository root until packed-binary compilation is resolved upstream.

```bash
# 1. Verify your workspace & run diagnostics
colibri run . -- init
colibri run . -- auth set deepseek "$DEEPSEEK_API_KEY"   # or openrouter, command-code, opencode-go
colibri run . -- doctor

# 2. Chat interactively with your Main Coordinator (auto-starts local florad)
colibri run . -- chat

# 3. Manage the daemon explicitly
colibri run . -- daemon start
colibri run . -- daemon status
colibri run . -- daemon stop
```

Once `florad` is running (or via auto-daemon):

```bash
# Spawn a multi-room team from a built-in blueprint
colibri run . -- group spawn payments --blueprint fullstack-squad --repo ~/code/payments
colibri run . -- room join payments/#backend

# Inspect tasks, blackboard, standups, and prompt-cache telemetry
colibri run . -- task list payments
colibri run . -- blackboard list payments
colibri run . -- standup payments
colibri run . -- stats
```

Run the end-to-end local smoke verification script against an isolated temporary workspace:

```bash
./scripts/smoke_local.sh
```

---

## Documentation

- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — System architecture, 4-layer prompt-cache policy, dual-engine harness design, security guardrails, and milestone specifications.
- **[docs/CLI_REFERENCE.md](docs/CLI_REFERENCE.md)** — Complete reference for every `flora` command, flag, environment variable, and REPL slash command.
- **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)** — Docker Compose, bare-metal Linux + systemd + Tailscale Serve, remote CLI setup, and daemon configuration (`egress.toml`, connectors, bridges, memory provider, peer federation, browser bridge, `flora doctor`).
