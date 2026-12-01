#!/usr/bin/env bash
# Edge gateway (WebSocket streaming) on EC2 — hosts connect via host-agent from Windows.
set -euo pipefail

STREAM_DOMAIN="${STREAM_DOMAIN:-streaming.jacxilabs.com}"
WEB_DOMAIN="${WEB_DOMAIN:-tandivue.jacxilabs.com}"
CERTBOT_EMAIL="${CERTBOT_EMAIL:-}"
WEB_ORIGIN="${WEB_ORIGIN:-https://${WEB_DOMAIN}}"
PUBLIC_BRIDGE_URL="${PUBLIC_BRIDGE_URL:-https://${STREAM_DOMAIN}}"

if [ ! -f /etc/tandivue/gateway.env ]; then
  sudo mkdir -p /etc/tandivue
  sudo cp /opt/tandivue/scripts/gateway.env.example /etc/tandivue/gateway.env
  echo "Edit /etc/tandivue/gateway.env: set PAIRING_SERVICE_KEY, AGENT_REGISTRATION_SECRET, and GATEWAY_TENANT_ID before production." | sudo tee /etc/tandivue/README.txt
  sudo chmod 600 /etc/tandivue/gateway.env
fi

sudo tee /etc/systemd/system/tandivue-gateway.service >/dev/null <<UNIT
[Unit]
Description=Tandivue edge gateway
After=network.target

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/opt/tandivue
EnvironmentFile=-/etc/tandivue/gateway.env
Environment=NODE_ENV=production
Environment=GATEWAY_ROLE=edge
Environment=GATEWAY_BIND=127.0.0.1
Environment=GATEWAY_PORT=8090
Environment=WEB_ORIGIN=${WEB_ORIGIN}
Environment=PUBLIC_BRIDGE_URL=${PUBLIC_BRIDGE_URL}
ExecStart=/usr/bin/node bridge/server.mjs
Restart=on-failure
RestartSec=5
StandardError=journal
StandardOutput=journal

[Install]
WantedBy=multi-user.target
UNIT

sudo tee /etc/nginx/conf.d/tandivue-rate-limit.conf >/dev/null <<'RATE'
limit_req_zone $binary_remote_addr zone=tandivue_pair:10m rate=12r/m;
RATE

sudo tee /etc/nginx/sites-available/tandivue-streaming >/dev/null <<NGINX
server {
    listen 80;
    listen [::]:80;
    server_name ${STREAM_DOMAIN};
    client_max_body_size 16k;
    include /etc/nginx/snippets/tandivue-security-headers.conf;

    location = /health {
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
    }

    location = /ready {
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
    }

    location = /pair {
        limit_req zone=tandivue_pair burst=4 nodelay;
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    location = /clipboard {
        client_max_body_size 4m;
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    location /files {
        client_max_body_size 55m;
        proxy_request_buffering off;
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    location /recordings {
        client_max_body_size 15m;
        proxy_request_buffering off;
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    location / {
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
NGINX

sudo ln -sf /etc/nginx/sites-available/tandivue-streaming /etc/nginx/sites-enabled/tandivue-streaming
sudo nginx -t
sudo systemctl daemon-reload
sudo systemctl enable tandivue-gateway
sudo systemctl restart tandivue-gateway nginx
sleep 2
if [ -d "/etc/letsencrypt/live/${STREAM_DOMAIN}" ] || [ -n "${CERTBOT_EMAIL:-}" ]; then
  if [ -n "${CERTBOT_EMAIL:-}" ]; then
    sudo certbot --nginx -d "$STREAM_DOMAIN" --non-interactive --agree-tos -m "$CERTBOT_EMAIL" --redirect || true
  else
    sudo certbot --nginx -d "$STREAM_DOMAIN" --non-interactive --redirect || true
  fi
fi
systemctl is-active tandivue-gateway nginx