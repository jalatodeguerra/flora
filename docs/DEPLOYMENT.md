# Self-Hosting & Remote Cloud Deployment Guide (`florad`)

Flora's daemon (`florad`) owns all bots, rooms, SQLite + FTS5 history, scheduled routines, webhook triggers, approvals, and drafts behind one HTTP/1.1 + SSE `/v1` API.

You can run `florad` on a VPS, a home server, or a Docker container and connect from any workstation (`flora` CLI), future Desktop app, or Android client.

---

## 1. Security Model for Remote Daemons

When started with `--remote`, `florad`:

1. **Requires an explicit bearer token** via `--token <token>` or `FLORA_API_TOKEN` (refusing to start without one).
2. **Isolates secrets inside `florad`**: provider API keys (`OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`, `COMMANDCODE_API_KEY`, `OPENCODE_API_KEY`) live only in `florad` and are scrubbed from tool subprocesses.
3. **Authenticates webhooks independently** via `POST /v1/hooks/:name` using per-hook HMAC-SHA256 signatures (`X-Hub-Signature-256` / `X-Flora-Signature`) or `X-Flora-Hook-Secret` — **never** exposing your daemon bearer token to external webhook senders.
4. **Never returns secrets** over `/v1/providers` or `/v1/routines`.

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
