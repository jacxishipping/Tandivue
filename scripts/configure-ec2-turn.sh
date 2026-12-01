#!/usr/bin/env bash
# Configure coturn (STUN/TURN) on the Tandivue Ubuntu VPS using ephemeral HMAC secrets.
# Open UDP/TCP 3478, TCP 5349 (TURNS), and UDP 49152-65535 in the EC2 security group.
set -euo pipefail

STREAM_DOMAIN="${STREAM_DOMAIN:-streaming.jacxilabs.com}"
ENV_FILE="/etc/tandivue/gateway.env"

export DEBIAN_FRONTEND=noninteractive
sudo apt-get update -y
sudo apt-get install -y coturn

TURN_SECRET=""
if [ -f "$ENV_FILE" ]; then
  TURN_SECRET=$(sudo grep -E '^TURN_SHARED_SECRET=' "$ENV_FILE" | head -n1 | cut -d= -f2- || true)
fi
if [ -z "$TURN_SECRET" ]; then
  TURN_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
  sudo mkdir -p /etc/tandivue
  echo "TURN_URL=turn:${STREAM_DOMAIN}:3478?transport=udp,turns:${STREAM_DOMAIN}:5349?transport=tcp" | sudo tee -a "$ENV_FILE" >/dev/null
  echo "TURN_SHARED_SECRET=${TURN_SECRET}" | sudo tee -a "$ENV_FILE" >/dev/null
  sudo chmod 600 "$ENV_FILE"
fi

TLS_BLOCK=""
if [ -f "/etc/letsencrypt/live/${STREAM_DOMAIN}/fullchain.pem" ]; then
  TLS_BLOCK="cert=/etc/letsencrypt/live/${STREAM_DOMAIN}/fullchain.pem
pkey=/etc/letsencrypt/live/${STREAM_DOMAIN}/privkey.pem"
fi

sudo tee /etc/turnserver.conf >/dev/null <<CONF
listening-port=3478
tls-listening-port=5349
fingerprint
use-auth-secret
static-auth-secret=${TURN_SECRET}
realm=${STREAM_DOMAIN}
total-quota=100
bps-capacity=0
stale-nonce
no-multicast-peers
no-loopback-peers
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
${TLS_BLOCK}
CONF

sudo sed -i 's/^#*TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn || true
sudo systemctl enable coturn
sudo systemctl restart coturn
sudo systemctl restart tandivue-gateway || true
systemctl is-active coturn
echo "coturn configured for ${STREAM_DOMAIN}."
