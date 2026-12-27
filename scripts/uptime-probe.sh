#!/usr/bin/env bash
# Local uptime probe (run every 2 minutes from cron). Alerts via webhook on failure.
set -euo pipefail

ENV_FILE="${ENV_FILE:-/etc/tandivue/alert.env}"
[ -f "$ENV_FILE" ] && set -a && . "$ENV_FILE" && set +a

WEB_DOMAIN="${WEB_DOMAIN:-tandivue.jacxilabs.com}"
STREAM_DOMAIN="${STREAM_DOMAIN:-tandivue-edge.onrender.com}"
STREAM_DOMAIN="${STREAM_DOMAIN#https://}"
STREAM_DOMAIN="${STREAM_DOMAIN#http://}"
STREAM_DOMAIN="${STREAM_DOMAIN%%/*}"
ALERT_WEBHOOK_URL="${ALERT_WEBHOOK_URL:-}"
ALERT_WEBHOOK_TOKEN="${ALERT_WEBHOOK_TOKEN:-}"

fail=0
msgs=()

probe() {
  local name="$1" url="$2" resolve="$3"
  local code body status
  set +e
  if [ -n "$resolve" ]; then
    code=$(curl -sS -m 25 --resolve "$resolve" -o /tmp/tandivue-probe.json -w "%{http_code}" "$url")
  else
    code=$(curl -sS -m 25 -o /tmp/tandivue-probe.json -w "%{http_code}" "$url")
  fi
  status=$?
  set -e
  if [ "$status" -ne 0 ] || [ "$code" != "200" ]; then
    body=$(head -c 400 /tmp/tandivue-probe.json 2>/dev/null || true)
    fail=1
    msgs+=("$name HTTP ${code:-000} url=$url body=$body")
  fi
}

probe "web" "https://${WEB_DOMAIN}/api/health" "${WEB_DOMAIN}:443:127.0.0.1"
probe "gateway" "https://${STREAM_DOMAIN}/health" ""

if command -v systemctl >/dev/null 2>&1; then
  for unit in tandivue-web tandivue-gateway nginx; do
    if systemctl cat "$unit" >/dev/null 2>&1; then
      state=$(systemctl is-active "$unit" 2>/dev/null || true)
      if [ "$state" != "active" ]; then
        fail=1
        msgs+=("$unit is ${state:-unknown}")
      fi
    fi
  done
fi

if [ "$fail" -eq 0 ]; then
  exit 0
fi

msg=$(printf '%s\n' "${msgs[@]}")
logger -t tandivue-uptime "$msg"

if [ -z "$ALERT_WEBHOOK_URL" ]; then
  echo "$msg" >&2
  exit 1
fi

payload=$(WEB_DOMAIN="$WEB_DOMAIN" STREAM_DOMAIN="$STREAM_DOMAIN" MSG="$msg" node -e "
const m = process.env.MSG || '';
console.log(JSON.stringify({
  text: 'Tandivue uptime probe failed',
  web: process.env.WEB_DOMAIN,
  streaming: process.env.STREAM_DOMAIN,
  detail: m
}));
")

extra=()
if [ -n "$ALERT_WEBHOOK_TOKEN" ]; then
  extra+=(-H "Authorization: Bearer ${ALERT_WEBHOOK_TOKEN}")
fi

curl -sS -m 15 -X POST "${ALERT_WEBHOOK_URL}" \
  -H 'Content-Type: application/json' \
  "${extra[@]}" \
  -d "$payload" >/dev/null || true

exit 1