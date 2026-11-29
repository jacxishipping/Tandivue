#!/usr/bin/env bash
# Local uptime probe (run every 2 minutes from cron). Alerts via webhook on failure.
set -euo pipefail

ENV_FILE="${ENV_FILE:-/etc/tandivue/alert.env}"
[ -f "$ENV_FILE" ] && set -a && . "$ENV_FILE" && set +a

WEB_DOMAIN="${WEB_DOMAIN:-tandivue.jacxilabs.com}"
STREAM_DOMAIN="${STREAM_DOMAIN:-streaming.jacxilabs.com}"
ALERT_WEBHOOK_URL="${ALERT_WEBHOOK_URL:-}"
ALERT_WEBHOOK_TOKEN="${ALERT_WEBHOOK_TOKEN:-}"

fail=0
msgs=()

probe() {
  local name="$1" url="$2"
  local code body
  code=$(curl -sS -m 25 -o /tmp/tandivue-probe.json -w "%{http_code}" "$url" || echo "000")
  if [ "$code" != "200" ]; then
    body=$(head -c 400 /tmp/tandivue-probe.json 2>/dev/null || true)
    fail=1
    msgs+=("$name HTTP $code url=$url body=$body")
  fi
}

probe "web" "https://${WEB_DOMAIN}/api/health"
probe "gateway" "https://${STREAM_DOMAIN}/health"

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