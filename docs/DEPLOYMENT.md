# Self-Hosting & Remote Cloud Deployment Guide (`florad`)

Flora's daemon (`florad`) owns all bots, rooms, SQLite + FTS5 history, scheduled routines, webhook triggers, approvals, and drafts behind one HTTP/1.1 + SSE `/v1` API.

You can run `florad` on a VPS, a home server, or a Docker container and connect from any workstation (`flora` CLI), future Desktop app, or Android client.

---

## 1. Security Model for Remote Daemons

When started with `--remote`, `florad`:

1. **Requires an explicit bearer token** via `--token <token>` or `FLORA_API_TOKEN` (refusing to start without one).
2. **Isolates secrets inside `florad`**: provider API keys (`OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`, `COMMANDCODE_API_KEY`, `OPENCODE_API_KEY`) live only in `florad` and are scrubbed from tool subprocesses.
3. **Authenticates webhooks independently** via `POST /v1/hooks/:name` using per-hook HMAC-SHA256 signatures (`X-Hub-Signature-256` / `X-Flora-Signature`) or `X-Flora-Hook-Secret` — **never** exposing your daemon bearer token to external webhook senders.
4. **Never returns secrets** over `/v1/providers` or `/v1/routines`. Provider keys can be set write-only via `PUT /v1/providers/:id/key` (bearer token required; stored in `config.toml` like `flora auth set`; over a remote bind, use TLS so the key is not sent in cleartext).

> **Always front remote `florad` with HTTPS** (Tailscale Serve, Caddy, or Nginx) before exposing it outside localhost.

---

## 2. Option A: Docker Compose (Recommended for VPS / Cloud)

### Prerequisites
- Docker & Docker Compose v2
- A strong daemon bearer token:
  ```bash
  export FLORA_API_TOKEN="$(openssl rand -hex 32)"
  ```

### Configure `.env`
In the repository root, create `.env` (never commit `.env` to git):

```dotenv
FLORA_API_TOKEN=replace-with-openssl-rand-hex-32
DEEPSEEK_API_KEY=sk-...
OPENROUTER_API_KEY=sk-or-...
# COMMANDCODE_API_KEY=...
# OPENCODE_API_KEY=...
```

### Launch `florad`

```bash
docker compose -f docker/docker-compose.yml up -d --build
docker compose -f docker/docker-compose.yml logs -f florad
```

Verify health:

```bash
curl -fsS http://127.0.0.1:7420/v1/health
```

### Enable Automatic TLS with Caddy

1. Create `docker/Caddyfile`:
   ```caddyfile
   flora.example.com {
       reverse_proxy florad:7420 {
           flush_interval -1
       }
   }
   ```
   `flush_interval -1` ensures SSE streams (`/v1/events`, `/v1/threads/:id/stream`, `/v1/rooms/:id/stream`) are never buffered.
2. Uncomment the `caddy` service and `caddy_data`/`caddy_config` volumes in `docker/docker-compose.yml`.
3. Run `docker compose -f docker/docker-compose.yml up -d`.

---

## 3. Option B: Bare-Metal Linux VPS + systemd + Tailscale Serve

### Build standalone binary
On the server (or a matching Linux host):

```bash
colibri bindings --release
colibri build --release -o /usr/local/bin/flora
sudo useradd --system --home /var/lib/flora --create-home flora
```

### Create `/etc/systemd/system/florad.service`

```ini
[Unit]
Description=Flora AI Team Workspace Daemon (florad)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=flora
Group=flora
WorkingDirectory=/var/lib/flora
EnvironmentFile=/etc/flora/florad.env
ExecStart=/usr/local/bin/flora daemon start --host 127.0.0.1 --port 7420 --remote --home /var/lib/flora
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Put `FLORA_API_TOKEN=...` and provider keys in `/etc/flora/florad.env` (`chmod 600`), then enable:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now florad
```

### Expose Privately over Tailscale Serve (Zero Open Firewall Ports)

```bash
sudo tailscale serve --bg 7420
```

Tailscale provisions automatic HTTPS at `https://<hostname>.<tailnet>.ts.net` accessible only to your tailnet devices (laptop, Desktop, Android).

> **Note on public webhooks with Tailscale:** If GitHub or external CI needs to reach `POST /v1/hooks/:name` while `/v1/*` admin routes stay private, either use `tailscale funnel` (restricting paths via a local Caddy proxy to `/v1/hooks/*` only) or host behind Caddy on a VPS.

---

## 4. Connecting from the `flora` CLI

Register your remote daemon once on your laptop:

```bash
# Direct token
flora remote add cloud https://flora.example.com --token "$FLORA_API_TOKEN"

# Or read token from a local environment variable at runtime
flora remote add cloud https://flora.example.com --token-env FLORA_CLOUD_TOKEN

# Switch active profile
flora remote use cloud
flora daemon status
```

Switch back to your local daemon at any time:

```bash
flora remote use local
```

---

## 5. Scheduling Quiet Heartbeat Routines

Create scheduled background routines that run inside `florad`:

```bash
# Weekday 09:00 UTC executive standup (read-only)
flora routine add chief --every "0 9 * * 1-5" --mode read_only \
  --prompt "Compile morning standup across all active groups."

# Every 30 minutes CI & health check in draft-first mode with NO_REPLY suppression
flora routine add ops --every "*/30 * * * *" --mode draft_first --quiet \
  --prompt "Check CI and server health. Stage fix drafts via draft_create; otherwise reply NO_REPLY."

# Simple interval syntax
flora routine add ops --every "@every 5m" --mode read_only --quiet \
  --prompt "Check queue depth. Reply NO_REPLY if healthy."

flora routine list
flora routine disable <id>
flora routine enable <id>
flora routine delete <id>
```

---

## 6. Setting Up GitHub / CI Event Webhooks

Create a webhook routine on `florad`:

```bash
flora hook add ci-failed \
  --room payments/#backend \
  --secret "whsec_your_github_webhook_secret" \
  --mode draft_first \
  --prompt "Triage this failing CI payload and stage a fix draft via draft_create."
```

In your GitHub repository (**Settings → Webhooks → Add webhook**):
- **Payload URL:** `https://flora.example.com/v1/hooks/ci-failed`
- **Content type:** `application/json`
- **Secret:** `whsec_your_github_webhook_secret`
- **Events:** Workflow runs / Check suites (or Push / Pull requests)

`florad` verifies `X-Hub-Signature-256: sha256=<hmac>` (as well as `X-Flora-Signature` or `X-Flora-Hook-Secret`) in constant time, logs `webhook_triggered` to `audit_log`, emits `routine_triggered` on `/v1/events`, and dispatches the room/bot turn.

Test locally with `curl`:

```bash
PAYLOAD='{"action":"completed","conclusion":"failure","workflow":"ci"}'
SIG="sha256=$(printf '%s' "$PAYLOAD" | openssl dgst -sha256 -hmac 'whsec_your_github_webhook_secret' | awk '{print $2}')"

curl -i -X POST https://flora.example.com/v1/hooks/ci-failed \
  -H "Content-Type: application/json" \
  -H "X-Hub-Signature-256: ${SIG}" \
  -d "$PAYLOAD"
```

---

## 7. Endpoint Contract for Desktop & Android Clients

Future Desktop (Phase 2) and Android (Phase 3) clients connect to the exact same `florad` `/v1` surface:

| Capability | Endpoint |
|---|---|
| Health & version | `GET /v1/health` (unauthenticated) |
| Live event stream (approvals, handoffs, drafts, routine triggers) | `GET /v1/events` (SSE; supports `Authorization: Bearer` or `?token=`) |
| Coordinator & bot chat + streaming | `POST /v1/threads/:id/messages` + `GET /v1/threads/:id/stream` |
| Rooms & live feeds | `GET /v1/rooms`, `POST /v1/rooms/:id/messages`, `GET /v1/rooms/:id/stream` |
| Approvals & Draft-First sign-offs | `GET /v1/approvals`, `POST /v1/approvals/:id/resolve`, `GET /v1/drafts`, `POST /v1/drafts/:id/execute` |
| Routines & webhooks | `GET/POST /v1/routines`, `PATCH/DELETE /v1/routines/:id`, `POST /v1/hooks/:name` |
| Executive standups & telemetry | `GET /v1/standup`, `GET /v1/stats`, `GET /v1/audit` |

Make sure your reverse proxy keeps SSE connections open (`proxy_buffering off;` in Nginx, `flush_interval -1` in Caddy, read timeout >= 300s).

---

## 8. Persistent Surrogate Credentials (`~/.flora/egress.toml`)

`florad` keeps real third-party API credentials inside `SurrogateVault` and hands bots opaque surrogate tokens (`flora_surrogate_<name>_<hash>`). When a bot uses `http_fetch` or a custom connector, `florad` substitutes the real secret only if the target URL uses HTTPS (unless `require_https = false`) and matches `allowed_hosts`, then scrubs any leaked secret from the response.

Create `~/.flora/egress.toml` (`$FLORA_HOME/egress.toml`):

```toml
[[credentials]]
name = "github"
env_var = "GITHUB_EGRESS_TOKEN"
allowed_hosts = ["api.github.com", "*.github.com"]
require_https = true

[[credentials]]
name = "stripe"
env_var = "STRIPE_API_KEY"
allowed_hosts = ["api.stripe.com"]
require_https = true
```

**Security rules enforced at daemon boot (`init_daemon_context`):**
- **Env-var-only secrets:** Plaintext `secret = "..."` keys anywhere in `egress.toml` are **strictly rejected** and prevent `florad` from starting.
- **Graceful optional skip:** If `env_var` is unset or empty in `florad`'s environment, that credential is logged as a warning and skipped without failing startup.
- **Runtime registration:** You can also inspect or add credentials at runtime (without printing raw secrets) via:
  ```bash
  flora egress list
  flora egress add github --secret-env GITHUB_EGRESS_TOKEN --hosts api.github.com,*.github.com
  ```

---

## 9. Declarative Custom Connectors (`~/.flora/connectors/<slug>.toml`)

Declarative connectors turn REST endpoints into typed bot tools (`connector_list`, `connector_call`) and CLI actions (`flora connector ...`) backed by `SurrogateVault` and SSRF guards.

Create a connector spec (for example `github.toml`) and register it into `$FLORA_HOME/connectors/github.toml`:

```toml
name = "GitHub REST"
description = "Read and manage GitHub issues via SurrogateVault"
base_url = "https://api.github.com"
auth_header = "Authorization"
auth_prefix = "Bearer "
auth_surrogate_name = "github"
allowed_hosts = ["api.github.com"]

[[operations]]
id = "list_issues"
method = "GET"
path_template = "/repos/{owner}/{repo}/issues"
description = "List open repository issues"
risk_level = "readonly"

[[operations]]
id = "create_issue"
method = "POST"
path_template = "/repos/{owner}/{repo}/issues"
description = "Create a new issue"
```

Register and test it from the CLI:

```bash
flora connector add github --file ./github.toml
flora connector list
flora connector invoke github list_issues
```

**Validation & fail-closed SSRF policy:**
- Connector TOML specs are scanned with `redaction.scan_memory_write` on load/save, `base_url` must match `allowed_hosts`, `{param}` path placeholders reject traversal tokens (`/`, `\`, `..`, `\0`), and any non-`GET`/`HEAD` operation is automatically elevated to `risk_level = "external"`.
- **Private-network fail-closed policy:** `http_fetch`, `connector_call`, and `POST /v1/connectors/:slug/invoke` block `localhost`, `.localhost`/`.local`/`.internal`, RFC1918/CGNAT, link-local/cloud metadata (`169.254.169.254`), and numeric shorthand IP literals by default. To permit private-network connector calls in a controlled environment, set `FLORA_ALLOW_PRIVATE_CONNECTORS=1` in `florad`'s environment (HTTP invoke callers must also explicitly pass `"allow_private_egress": true`).

---

## 10. Live Telegram & Discord Chat Bridges (`~/.flora/bridges.toml`)

`florad` exposes stateless webhook receivers for thin Telegram and Discord runners with constant-time secret verification, slash commands (`/approve`, `/deny`, `/resume`, `/standup`), channel-to-room routing, and platform-safe reply chunking (`<= 4096` chars for Telegram, `<= 2000` chars for Discord).

Create `~/.flora/bridges.toml` (`$FLORA_HOME/bridges.toml`):

```toml
telegram_secret = "replace-with-telegram-webhook-secret"
discord_secret = "replace-with-discord-bridge-secret"

[[routes]]
platform = "telegram"
channel_id = "-100123456789"
target_kind = "room"
target_ref = "payments/#backend"

[[routes]]
platform = "discord"
channel_id = "123456789012345678"
target_kind = "room"
target_ref = "payments/#coord"
```

- **Endpoints & authentication headers:**
  - `POST /v1/bridges/telegram` — verifies `X-Telegram-Bot-Api-Secret-Token` against `telegram_secret` (or `FLORA_TELEGRAM_BRIDGE_SECRET`).
  - `POST /v1/bridges/discord` — verifies `X-Flora-Bridge-Secret` against `discord_secret` (or `FLORA_DISCORD_BRIDGE_SECRET`).
  - If a platform secret is not configured in `bridges.toml` or env, the endpoint falls back to requiring the daemon's `Authorization: Bearer <token>`.
- **Default routing:** Messages from unmapped channels route to the Main Coordinator (`chief`) on a per-channel bridge thread (`bridge:<platform>:<channel_id>`). Bot-authored messages (`is_bot: true` / `author.bot: true`) and empty/non-text updates are ignored to prevent echo loops.

---

## 11. Pluggable External Memory (`~/.flora/memory_provider.toml`)

By default, `recall_history` and `memory_update` use Flora's built-in SQLite FTS5 (`local_fts`) index over `memory_chunks` and message history. You can layer an external memory service (Honcho, Mem0, or a custom REST memory adapter) by creating `~/.flora/memory_provider.toml`:

```toml
kind = "composite"          # "local_fts" | "http" | "composite"
base_url = "https://memory.example.com"
api_key = "mem_..."         # optional; or set FLORA_MEMORY_PROVIDER_KEY
timeout_secs = 10.0
```

Environment fallbacks (used when omitted in `memory_provider.toml`):
- `FLORA_MEMORY_PROVIDER_URL` — sets `base_url` (and upgrades default `kind = "local_fts"` to `"http"`).
- `FLORA_MEMORY_PROVIDER_KEY` — sets the `Authorization: Bearer <key>` header.

**REST contract & graceful fallback:**
- `POST <base_url>/v1/memory/search` — receives `{"bot_id","group_id"?,"limit","query"}`; accepts `entries`, `results`, or `memories` arrays and scrubs every returned snippet via `redaction.scrub_text`.
- `POST <base_url>/v1/memory/store` — receives `{"bot_id","content","group_id"?,"title"}` only **after** passing `redaction.scan_memory_write` and `redaction.scrub_text`.
- **Graceful local FTS5 fallback:** `CompositeMemoryProvider` always searches local SQLite FTS5 first, merges deduplicated remote hits up to `limit`, and silently falls back to local FTS5 results if the external HTTP backend errors or times out.

---

## 12. Hybrid Local + Cloud Peer Federation (`~/.flora/peers.toml`)

Peer federation lets a local laptop `florad` and one or more remote cloud `florad` instances discover each other, probe health, and relay messages across rooms with loop protection.

Configure peers via CLI or directly in `~/.flora/peers.toml`:

```bash
flora peer add cloud-prod \
  --url https://flora.example.com \
  --token-env FLORA_CLOUD_PEER_TOKEN \
  --caps gpu,24x7

flora peer list
flora peer ping cloud-prod
flora peer relay cloud-prod --group payments --room backend --message "Deploy verified" --bot chief
```

Resulting `~/.flora/peers.toml` schema:

```toml
# Flora federation peers

[peers.cloud-prod]
name = "cloud-prod"
url = "https://flora.example.com"
bearer_token = "..."
capabilities = ["gpu", "24x7"]
enabled = true
```

**`POST /v1/federation/relay` hop-limit & deduplication architecture:**
- Authenticated with `Authorization: Bearer <daemon_token>` (tokens are never returned by `GET /v1/federation/peers` or recorded in `audit_log`).
- Outbound `send_relay` checks `hop_count < max_hops` (default `max_hops = 4`, clamped to `<= 16` server-side), increments `hop_count`, and scrubs secrets before sending.
- Inbound `POST /v1/federation/relay` rejects loops exceeding `max_hops` with HTTP `429`, deduplicates `origin_message_id` using a bounded in-memory `RelayDeduplicator` (2,048 entries), scrubs content, posts `[peer:<source_peer>/<sender_bot>] <content>` into the target room, records `federation_relay_received` in `audit_log`, and publishes `federation_relay` on `/v1/events`.

---

## 13. Accessibility-Tree Browser Bridge (`FLORA_BROWSER_BRIDGE_URL`)

Bots in `coding`, `research`, `ops`, and `coordinator` toolsets can browse web pages via Muse-style accessibility-tree snapshots (`browser_open`, `browser_snapshot`, `browser_act`) backed by an external Playwright or CDP bridge service:

```bash
export FLORA_BROWSER_BRIDGE_URL="http://127.0.0.1:9229"
export FLORA_BROWSER_BRIDGE_TOKEN="optional-bridge-bearer-token"
```

The bridge implements three `POST` JSON endpoints accepting `session_id` (defaulting to `thread_id`) and returning `{"title", "url", "snapshot", "handoff_reason"?}`:
- `POST /open` (`{"session_id", "url"}`) — SSRF-checked inside `florad` before calling the bridge.
- `POST /snapshot` (`{"session_id"}`) — re-reads the current semantic tree (`[ref=e1]`).
- `POST /act` (`{"session_id", "action", "ref"?, "text"?, "direction"?}`) — supports `click`, `type`, `select`, `scroll`, `back`, `wait` (`risk_level = "external"`).

**Automatic human handoff walls:** `browser_tool` scrubs secrets from returned snapshots, truncates output UTF-8-safely at 16,384 bytes, marks results tainted (`marks_tainted = true`), and automatically transitions the thread to `handoff_required` whenever it detects CAPTCHA/bot verification, 2FA/OTP prompts, payment checkout walls, login/SSO walls, or a bridge-supplied `handoff_reason`. Complete the step manually and resume with:

```bash
flora resume <thread-id> "Completed 2FA verification"
```

---

## 14. Pre-Flight Diagnostics & Local Smoke Verification

Before promoting a workspace or daemon deployment, run Flora's pre-flight health check:

```bash
# Inspect workspace files, SQLite DB, providers, egress, connectors, bridges, memory, browser, and peers
colibri run . -- doctor

# Machine-readable JSON output + active HTTP /v1/health probes to all registered peers
colibri run . -- doctor --json --ping-peers
```

To verify a clean local `florad` lifecycle end-to-end against an isolated temporary `FLORA_HOME`:

```bash
./scripts/smoke_local.sh
```

