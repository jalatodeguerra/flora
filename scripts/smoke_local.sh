#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "$REPO_ROOT"

FLORA_HOME="$(mktemp -d "${TMPDIR:-/tmp}/flora-smoke.XXXXXX")"
DAEMON_PID=""
DAEMON_STOPPED=0

export FLORA_HOME
export FLORA_NO_AUTO_DAEMON=1
export NO_COLOR=1

pass() {
  printf '[PASS] %s\n' "$1"
}

fail() {
  printf '[FAIL] %s\n' "$1" >&2
  if [[ -f "${FLORA_HOME}/smoke_daemon.log" ]]; then
    printf '--- florad log ---\n' >&2
    cat "${FLORA_HOME}/smoke_daemon.log" >&2 || true
  fi
  exit 1
}

cleanup() {
  local rc=$?
  set +e
  if [[ -n "$DAEMON_PID" ]] && kill -0 "$DAEMON_PID" 2>/dev/null; then
    if [[ "$DAEMON_STOPPED" -eq 0 ]]; then
      colibri run . -- daemon stop --home "$FLORA_HOME" >/dev/null 2>&1 || true
      for _ in $(seq 1 20); do
        if ! kill -0 "$DAEMON_PID" 2>/dev/null; then
          break
        fi
        sleep 0.1
      done
    fi
    if kill -0 "$DAEMON_PID" 2>/dev/null; then
      kill "$DAEMON_PID" 2>/dev/null || true
      wait "$DAEMON_PID" 2>/dev/null || true
    fi
  fi
  rm -rf "$FLORA_HOME"
  exit "$rc"
}
trap cleanup EXIT INT TERM

PORT="$(python3 -c 'import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
print(s.getsockname()[1])
s.close()')"

printf 'Using isolated FLORA_HOME=%s on 127.0.0.1:%s\n' "$FLORA_HOME" "$PORT"

# 1. Initialize workspace
colibri run . -- init --home "$FLORA_HOME" >/dev/null
[[ -f "${FLORA_HOME}/config.toml" ]] || fail "config.toml not created by init"
[[ -f "${FLORA_HOME}/daemon.token" ]] || fail "daemon.token not created by init"
[[ -f "${FLORA_HOME}/flora.db" ]] || fail "flora.db not created by init"

# Align daemon_port in config.toml so CLI commands target the ephemeral smoke port
python3 - "$FLORA_HOME/config.toml" "$PORT" <<'PY'
import re, sys
path, port = sys.argv[1], sys.argv[2]
with open(path, "r", encoding="utf-8") as f:
    text = f.read()
text, n = re.subn(r"(?m)^daemon_port\s*=\s*\d+", f"daemon_port = {port}", text, count=1)
if n != 1:
    raise SystemExit(f"expected daemon_port in {path}")
with open(path, "w", encoding="utf-8") as f:
    f.write(text)
PY
pass "flora init (config.toml, daemon.token, flora.db)"

TOKEN="$(tr -d '[:space:]' < "${FLORA_HOME}/daemon.token")"
[[ -n "$TOKEN" ]] || fail "daemon.token is empty"

# 2. Start florad in background and wait up to 15s for /v1/health
colibri run . -- daemon start --home "$FLORA_HOME" --host 127.0.0.1 --port "$PORT" \
  >"${FLORA_HOME}/smoke_daemon.log" 2>&1 &
DAEMON_PID=$!

HEALTH_OK=0
for _ in $(seq 1 150); do
  if ! kill -0 "$DAEMON_PID" 2>/dev/null; then
    fail "florad exited unexpectedly during startup"
  fi
  if curl -fsS -H "Authorization: Bearer ${TOKEN}" "http://127.0.0.1:${PORT}/v1/health" >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 0.1
done
[[ "$HEALTH_OK" -eq 1 ]] || fail "timed out waiting for GET /v1/health on 127.0.0.1:${PORT}"
pass "florad started and GET /v1/health returned 200"

# 3. Exercise live CLI commands against florad
STATUS_OUT="$(colibri run . -- daemon status --home "$FLORA_HOME")"
printf '%s\n' "$STATUS_OUT" | grep -q "florad is ok" || fail "unexpected daemon status output: $STATUS_OUT"
pass "flora daemon status"

DOCTOR_OUT="$(colibri run . -- doctor --json --home "$FLORA_HOME")"
printf '%s\n' "$DOCTOR_OUT" | grep -q '"ok":true' || fail "unexpected doctor output: $DOCTOR_OUT"
pass "flora doctor --json (ok=true, 0 failures)"

BOTS_OUT="$(colibri run . -- bot list --home "$FLORA_HOME")"
printf '%s\n' "$BOTS_OUT" | grep -q "chief" || fail "chief bot missing in bot list: $BOTS_OUT"
pass "flora bot list"

SPAWN_OUT="$(colibri run . -- group spawn smoke-demo --blueprint fullstack-squad --home "$FLORA_HOME")"
printf '%s\n' "$SPAWN_OUT" | grep -q "smoke-demo" || fail "unexpected group spawn output: $SPAWN_OUT"
pass "flora group spawn smoke-demo --blueprint fullstack-squad"

GROUPS_OUT="$(colibri run . -- group list --home "$FLORA_HOME")"
printf '%s\n' "$GROUPS_OUT" | grep -q "smoke-demo" || fail "smoke-demo missing in group list: $GROUPS_OUT"
pass "flora group list"

ROOMS_OUT="$(colibri run . -- room list --home "$FLORA_HOME")"
printf '%s\n' "$ROOMS_OUT" | grep -q "#backend" || fail "#backend missing in room list: $ROOMS_OUT"
pass "flora room list"

STANDUP_OUT="$(colibri run . -- standup --home "$FLORA_HOME")"
[[ -n "$STANDUP_OUT" ]] || fail "standup returned empty output"
pass "flora standup"

EGRESS_OUT="$(colibri run . -- egress list --home "$FLORA_HOME")"
[[ -n "$EGRESS_OUT" ]] || fail "egress list returned empty output"
pass "flora egress list"

CONN_OUT="$(colibri run . -- connector list --home "$FLORA_HOME")"
[[ -n "$CONN_OUT" ]] || fail "connector list returned empty output"
pass "flora connector list"

PEER_OUT="$(colibri run . -- peer list --home "$FLORA_HOME")"
[[ -n "$PEER_OUT" ]] || fail "peer list returned empty output"
pass "flora peer list"

# 4. Graceful shutdown and exit verification
STOP_OUT="$(colibri run . -- daemon stop --home "$FLORA_HOME")"
[[ -n "$STOP_OUT" ]] || fail "daemon stop returned empty output"

WAIT_EXIT=0
for _ in $(seq 1 100); do
  if ! kill -0 "$DAEMON_PID" 2>/dev/null; then
    WAIT_EXIT=1
    break
  fi
  sleep 0.1
done
[[ "$WAIT_EXIT" -eq 1 ]] || fail "florad did not exit cleanly after daemon stop"
wait "$DAEMON_PID" || fail "florad exited with non-zero status"
DAEMON_STOPPED=1
pass "flora daemon stop (graceful shutdown verified)"

printf '\nAll local smoke checks passed!\n'
