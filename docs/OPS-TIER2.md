# Tandivue Tier 2 — reliability and operations

Operational baseline for running jacxilabs (or any VPS) with on-call style expectations.

## Health and metrics

| Endpoint | Host | Auth | Purpose |
|----------|------|------|---------|
| `GET /api/health` | Web (Next.js) | None | Uptime, Node version, optional `BUILD_SHA` |
| `GET /health` | Edge gateway | None | Liveness |
| `GET /ready` | Edge gateway | None | JSON summary (agents, peers, session flags) |
| `GET /metrics` | Edge gateway | `METRICS_TOKEN` by default | Same counters as `/ready`; closed unless a token is configured |

Synthetic checks from your laptop or CI:

```bash
WEB_DOMAIN=tandivue.jacxilabs.com STREAM_DOMAIN=streaming.jacxilabs.com \
  METRICS_TOKEN='…' ./scripts/smoke-production.sh
```

Rate limiting uses the socket address unless `TRUST_PROXY_HOPS` is set. The
deployed nginx is one proxy hop, so production uses `TRUST_PROXY_HOPS=1`; the
rightmost forwarded entry is used so a client-supplied prefix cannot spoof it.

`HISTORY_RETENTION_DAYS` defaults to 90. Ended sessions, meetings, and their
recording blobs are pruned at gateway startup and hourly; set it to `0` to keep
history indefinitely. `METRICS_PUBLIC=1` is for local development only.

On the VPS after deploy:

```bash
curl -s http://127.0.0.1:8090/health
curl -s http://127.0.0.1:8090/ready
curl -s http://127.0.0.1:3000/api/health
```

## Deploy and rollback

**Deploy** (`scripts/deploy-ec2-remote.sh`):

1. Backs up existing `/opt/tandivue` to `/var/backups/tandivue-<timestamp>.tgz` (keeps last 5).
2. Extracts new tarball, `npm ci`, builds web.
3. Ensures `/etc/tandivue/web.env` and gateway env exist.
4. Restarts `tandivue-web`, nginx, then runs `configure-ec2-gateway.sh`.
5. Curls local health endpoints.

**Rollback**:

```bash
sudo bash /opt/tandivue/scripts/rollback-ec2.sh
# or: rollback-ec2.sh /var/backups/tandivue-20261129120000.tgz
```

## Configuration files (back up separately)

| Path | Contents |
|------|----------|
| `/etc/tandivue/gateway.env` | Edge secrets (`scripts/gateway.env.example`) |
| `/etc/tandivue/web.env` | Dashboard auth and pairing service key |
| `/etc/letsencrypt/` | TLS certificates (Certbot) |
| `/var/backups/tandivue-*.tgz` | Application rollbacks |

Archive gateway/web env and TLS monthly; never commit real secrets to git.

## Logging and alerting

- **Gateway**: `journalctl -u tandivue-gateway -f` — includes security audit JSON (`pair_*`, `agent_*`) from Tier 1.
- **Web**: `journalctl -u tandivue-web -f`.

### Installed monitoring (on EC2)

```bash
sudo bash /opt/tandivue/scripts/install-ec2-monitoring.sh /opt/tandivue
# Edit /etc/tandivue/alert.env — set ALERT_WEBHOOK_URL (Slack/PagerDuty HTTP)
```

| Component | Schedule |
|-----------|----------|
| `tandivue-uptime-probe` | Every **2 minutes**. HTTPS health plus `tandivue-web`, `tandivue-gateway`, and nginx active |
| `tandivue-journal-to-slack` | Every **2 minutes**. New `pair_fail`, `agent_reject`, and `host_rate_limit` lines go to `ALERT_WEBHOOK_URL` |
| `tandivue-check-cert-expiry` | Daily 06:15 UTC; warns within **30 days** |
| `tandivue-backup-config` | Daily 06:45 UTC. `/etc/tandivue` and Let's Encrypt keys, mode 600, newest 7 archives |
| UptimeRobot (external) | See [scripts/monitoring/uptimerobot.md](../scripts/monitoring/uptimerobot.md) |
| GitHub `uptime-smoke.yml` | Every **5 minutes** (external vantage; not a substitute for 2-minute checks) |

Slack is the on-call channel when `ALERT_WEBHOOK_URL` is set. A separate HTTP collector is optional.

### Journal → SIEM

```bash
sudo cp /opt/tandivue/scripts/siem.env.example /etc/tandivue/siem.env
# set SIEM_HTTP_ENDPOINT, SIEM_HTTP_TOKEN
sudo bash /opt/tandivue/scripts/install-journal-siem.sh /opt/tandivue
```

Forwards `tandivue-gateway` and `tandivue-web` journal lines (including Tier 1 `pair_*` JSON) via **Vector** to your HTTP collector.

| Signal | Severity |
|--------|----------|
| `GET /health` or `/api/health` not 200 for 2+ min | Page |
| `tandivue-gateway` or `tandivue-web` not active | Page |
| Cert expiry &lt; 30 days (`check-cert-expiry`) | Ticket |
| Spike in `pair_fail` in journal | Ticket |
| `agentsConnected == 0` during business hours | Info (optional) |

## systemd behaviour

Both units use `Restart=on-failure` with `RestartSec=5`. Gateway drain on SIGTERM closes sessions (`gateway.close()`).

Zero-downtime is intentionally not enabled: live host-agent connections, WebSocket peers, RTC rooms, and the controller lease are process-local. A second Render/EC2 instance would split state and break sessions. Move those states to Redis/Postgres plus sticky WebSocket routing before adding a load balancer.

## Capacity notes

- Default deploy enables 2 GiB swap on small EC2 instances (build headroom). Right-size to **t3.small** or larger if you drop swap.
- One edge process holds all sessions in memory; plan vertical scale before horizontal.
- Windows hosts: document screen-relay first-run network needs for locked-down PCs (see README).

## Deploy CI

**GitHub Actions** (`.github/workflows/deploy-ec2.yml`):

| Secret / variable | Purpose |
|-------------------|---------|
| `EC2_HOST` | Instance hostname or IP |
| `EC2_USER` | e.g. `ubuntu` |
| `EC2_SSH_KEY` | Private key PEM |
| `METRICS_TOKEN` | Optional smoke check |
| `vars.WEB_DOMAIN` / `vars.STREAM_DOMAIN` | Override defaults |

Add those as repository secrets, then run **Deploy EC2** → `workflow_dispatch`. Repository secrets are visible to this workflow. An environment named `production` is not required.

**From laptop**:

```bash
bash scripts/deploy-from-workstation.sh ubuntu@your-ec2-host ~/.ssh/key.pem
```

## Incident runbook (short)

1. **Dashboard down** — `systemctl status tandivue-web nginx`; `journalctl -u tandivue-web -n 100`; rollback if recent deploy.
2. **Streaming down** — `systemctl status tandivue-gateway nginx`; `curl localhost:8090/health`; restart gateway; check agent on Windows host.
3. **Pairing failures** — verify `PAIRING_SERVICE_KEY` matches web + edge; host agent env secrets; journal for `pair_fail` reason.
4. **Guests cannot connect** — session expiry, host paused, or edge restart (in-memory session lost); host must start sharing again.

See also [SECURITY-SAAS.md](SECURITY-SAAS.md) for abuse and identity controls.
