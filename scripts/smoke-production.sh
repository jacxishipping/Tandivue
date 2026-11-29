#!/usr/bin/env bash
# Post-deploy synthetic checks (run on the VPS or with WEB_DOMAIN / STREAM_DOMAIN set).
set -euo pipefail

WEB_DOMAIN="${WEB_DOMAIN:-tandivue.jacxilabs.com}"
STREAM_DOMAIN="${STREAM_DOMAIN:-streaming.jacxilabs.com}"
METRICS_TOKEN="${METRICS_TOKEN:-}"

check() {
  local name="$1" url="$2" extra="${3:-}"
  echo -n "CHECK $name ... "
  if [ -n "$extra" ]; then
    code=$(curl -sS -o /tmp/tandivue-smoke.json -w "%{http_code}" -H "$extra" "$url")
  else
    code=$(curl -sS -o /tmp/tandivue-smoke.json -w "%{http_code}" "$url")
  fi
  if [ "$code" != "200" ]; then
    echo "FAIL (HTTP $code)"
    cat /tmp/tandivue-smoke.json || true
    exit 1
  fi
  echo "OK"
}

check "web health" "https://${WEB_DOMAIN}/api/health"
echo -n "CHECK dashboard auth ... "
dash=$(curl -sS -o /dev/null -w "%{http_code}" "https://${WEB_DOMAIN}/")
if [ "$dash" != "401" ]; then
  echo "FAIL (HTTP $dash, expected 401)"
  exit 1
fi
echo "OK"
check "gateway health" "https://${STREAM_DOMAIN}/health"
check "gateway ready" "https://${STREAM_DOMAIN}/ready"
if [ -n "$METRICS_TOKEN" ]; then
  check "gateway metrics" "https://${STREAM_DOMAIN}/metrics" "Authorization: Bearer ${METRICS_TOKEN}"
fi
echo "All smoke checks passed."