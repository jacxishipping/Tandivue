#!/usr/bin/env bash
# Post-deploy synthetic checks (run on the VPS or with WEB_DOMAIN / STREAM_DOMAIN set).
set -euo pipefail

WEB_DOMAIN="${WEB_DOMAIN:-tandivue.jacxilabs.com}"
STREAM_DOMAIN="${STREAM_DOMAIN:-tandivue-edge.onrender.com}"
METRICS_TOKEN="${METRICS_TOKEN:-}"
web_origin="https://${WEB_DOMAIN#https://}"
web_origin="${web_origin#http://}"
stream_origin="https://${STREAM_DOMAIN#https://}"
stream_origin="${stream_origin#http://}"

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

check "web health" "${web_origin%/}/api/health"
echo -n "CHECK dashboard auth ... "
dash=$(curl -sS -o /dev/null -w "%{http_code}" "${web_origin%/}/")
if [ "$dash" != "401" ]; then
  echo "FAIL (HTTP $dash, expected 401)"
  exit 1
fi
echo "OK"
check "gateway health" "${stream_origin%/}/health"
check "gateway ready" "${stream_origin%/}/ready"
if [ -n "$METRICS_TOKEN" ]; then
  check "gateway metrics" "${stream_origin%/}/metrics" "Authorization: Bearer ${METRICS_TOKEN}"
fi
echo "All smoke checks passed."