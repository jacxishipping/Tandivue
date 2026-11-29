#!/usr/bin/env bash
# Alert when a Let's Encrypt cert is within CERT_WARN_DAYS (default 30).
set -euo pipefail

ENV_FILE="${ENV_FILE:-/etc/tandivue/alert.env}"
[ -f "$ENV_FILE" ] && set -a && . "$ENV_FILE" && set +a

CERT_WARN_DAYS="${CERT_WARN_DAYS:-30}"
WEB_DOMAIN="${WEB_DOMAIN:-tandivue.jacxilabs.com}"
STREAM_DOMAIN="${STREAM_DOMAIN:-streaming.jacxilabs.com}"
ALERT_WEBHOOK_URL="${ALERT_WEBHOOK_URL:-}"
ALERT_WEBHOOK_TOKEN="${ALERT_WEBHOOK_TOKEN:-}"

warn() {
  local domain="$1" days_left="$2" not_after="$3"
  local msg="TLS cert for ${domain} expires in ${days_left} days (${not_after})"
  logger -t tandivue-cert "$msg"
  echo "$msg" >&2
  [ -z "$ALERT_WEBHOOK_URL" ] && return 0
  payload=$(DOMAIN="$domain" DAYS="$days_left" AFTER="$not_after" node -e "
console.log(JSON.stringify({
  text: 'Tandivue TLS certificate expiring',
  domain: process.env.DOMAIN,
  daysLeft: Number(process.env.DAYS),
  notAfter: process.env.AFTER
}));
")
  extra=()
  [ -n "$ALERT_WEBHOOK_TOKEN" ] && extra+=(-H "Authorization: Bearer ${ALERT_WEBHOOK_TOKEN}")
  curl -sS -m 15 -X POST "$ALERT_WEBHOOK_URL" -H 'Content-Type: application/json' "${extra[@]}" -d "$payload" >/dev/null || true
}

check_domain() {
  local domain="$1"
  local not_after epoch now days
  local cert="/etc/letsencrypt/live/${domain}/cert.pem"
  if [ -r "$cert" ]; then
    not_after=$(openssl x509 -in "$cert" -noout -enddate 2>/dev/null | sed 's/notAfter=//')
  else
    not_after=$(echo | openssl s_client -servername "$domain" -connect "127.0.0.1:443" 2>/dev/null \
      | openssl x509 -noout -enddate 2>/dev/null | sed 's/notAfter=//')
  fi
  [ -z "$not_after" ] && return 0
  epoch=$(date -d "$not_after" +%s 2>/dev/null || echo 0)
  [ "$epoch" -eq 0 ] && return 0
  now=$(date +%s)
  days=$(( (epoch - now) / 86400 ))
  if [ "$days" -le "$CERT_WARN_DAYS" ]; then
    warn "$domain" "$days" "$not_after"
  fi
}

check_domain "$WEB_DOMAIN"
check_domain "$STREAM_DOMAIN"

# Certbot post-renewal hook (optional): drop this script in /etc/letsencrypt/renewal-hooks/deploy/