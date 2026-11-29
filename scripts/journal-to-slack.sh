#!/usr/bin/env bash
# Forward new gateway and web security events to the Slack webhook.
# The first run stores a journal cursor and does not replay old lines.
set -euo pipefail

ENV_FILE="${ENV_FILE:-/etc/tandivue/alert.env}"
[ -f "$ENV_FILE" ] && set -a && . "$ENV_FILE" && set +a
ALERT_WEBHOOK_URL="${ALERT_WEBHOOK_URL:-}"
[ -n "$ALERT_WEBHOOK_URL" ] || exit 0

STATE_DIR=/var/lib/tandivue
CURSOR="$STATE_DIR/journal.cursor"
mkdir -p "$STATE_DIR"

if [ ! -s "$CURSOR" ]; then
  journalctl -n 0 -o cat --show-cursor 2>/dev/null | sed -n 's/^-- cursor: //p' | head -n 1 > "$CURSOR" || true
  exit 0
fi

mapfile -t lines < <(journalctl -u tandivue-gateway -u tandivue-web --cursor-file="$CURSOR" -o cat --no-pager 2>/dev/null || true)
interesting=()
for line in "${lines[@]}"; do
  if printf '%s' "$line" | grep -Eq '"event":"(pair_fail|agent_reject|host_rate_limit)"'; then
    interesting+=("$line")
  fi
done

[ "${#interesting[@]}" -gt 0 ] || exit 0

detail=$(printf '%s\n' "${interesting[@]}" | tail -n 8)
payload=$(DETAIL="$detail" node -e "
const detail = process.env.DETAIL || '';
console.log(JSON.stringify({ text: 'Tandivue security events\n' + detail.slice(0, 2500) }));
")
curl -sS -m 15 -X POST "$ALERT_WEBHOOK_URL" \
  -H 'Content-Type: application/json' \
  -d "$payload" >/dev/null || true
