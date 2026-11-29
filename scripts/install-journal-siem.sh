#!/usr/bin/env bash
# Install Vector agent to forward tandivue-gateway/web journal to HTTP SIEM.
set -euo pipefail

REPO="${1:-/opt/tandivue}"
ENV_FILE="${ENV_FILE:-/etc/tandivue/siem.env}"

if [ ! -f "$ENV_FILE" ]; then
  echo "Missing $ENV_FILE — copy scripts/siem.env.example to /etc/tandivue/siem.env" >&2
  exit 1
fi
set -a && . "$ENV_FILE" && set +a
[ -n "${SIEM_HTTP_ENDPOINT:-}" ] || { echo "Set SIEM_HTTP_ENDPOINT in $ENV_FILE" >&2; exit 1; }

if ! command -v vector >/dev/null 2>&1; then
  curl -sSfL --proto '=https' --tlsv1.2 https://sh.vector.dev | sudo bash -s -- -y
fi

sudo mkdir -p /etc/vector
sudo envsubst <"$REPO/scripts/vector/journal-siem.yaml" >/etc/vector/tandivue.yaml
sudo tee /etc/default/vector-tandivue >/dev/null <<ENV
SIEM_HTTP_ENDPOINT=${SIEM_HTTP_ENDPOINT}
SIEM_HTTP_TOKEN=${SIEM_HTTP_TOKEN:-}
ENV

sudo tee /etc/systemd/system/vector-tandivue.service >/dev/null <<'UNIT'
[Unit]
Description=Vector SIEM forwarder (Tandivue journal)
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=-/etc/default/vector-tandivue
ExecStart=/usr/bin/vector --config /etc/vector/tandivue.yaml
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT

sudo systemctl daemon-reload
sudo systemctl enable --now vector-tandivue
echo "Journal SIEM forwarder active (vector-tandivue.service)."