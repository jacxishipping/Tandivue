# Tandivue Production Guide

Consolidated architecture, deployment, security, monitoring, and operations reference for running **Tandivue** in production.

---

## 1. Architecture & Topology

The default production layout runs both the Next.js web dashboard/viewer and the edge WebSocket gateway on a single Linux VPS (Ubuntu EC2) behind Nginx with Let's Encrypt TLS. Windows 11 hosts connect outbound to the edge gateway via `bridge/host-agent.mjs`—no inbound firewall rules or local Cloudflare tunnel are required on the Windows PC.

| Hostname (default) | Role | Upstream (loopback) | Systemd Service |
|---|---|---|---|
| `tandivue.jacxilabs.com` | Next.js dashboard + `/s/[id]` viewer + `/api/pair` BFF | `http://127.0.0.1:3000` | `tandivue-web` |
| `streaming.jacxilabs.com` | Edge gateway (HTTP API, `/pair`, `/_agent`, viewer WSS) | `http://127.0.0.1:8090` | `tandivue-gateway` |

```text
Windows 11 Host
  Tandivue.Host.exe ──► screen-relay engine (:8080, loopback only)
                    ──► bridge/host-agent.mjs ──► wss://streaming.jacxilabs.com/_agent

Browser (Operator)
  https://tandivue.jacxilabs.com/         (authenticated dashboard)
  POST /api/pair                          (BFF injects X-Pairing-Service-Key → edge POST /pair)

Browser (Guest)
  https://tandivue.jacxilabs.com/s/<id>#<token>
  wss://streaming.jacxilabs.com/...       (H.264 WebCodecs stream, chat, annotations, control)
```

> **Alternative layouts:**
> - **Local PC gateway + Cloudflare Tunnel:** Run the gateway locally on Windows and expose `http://127.0.0.1:8090` via `cloudflared` (see `config/cloudflared-streaming.example.yml` and `scripts/cloudflared-streaming.ps1`).
> - **Vercel web hosting:** Deploy `web/` with **Root Directory = `web`** and **Include source files outside of the Root Directory in the Build Step** enabled (required because `web/` imports `bridge/origin.mjs`). The gateway must remain on a persistent host—Vercel Functions do not proxy persistent WebSocket streams.
> - **Current managed edge:** The production client defaults to `https://tandivue-edge.onrender.com`. Keep the EC2, nginx, and Cloudflare instructions when self-hosting the edge.

---

## 2. Infrastructure Prerequisites

### Server (Ubuntu EC2 / VPS)
- **OS:** Ubuntu Linux (22.04/24.04 LTS) with `ubuntu` deploy user and `sudo` privileges.
- **Sizing:** Minimum `t3.small` recommended (the deploy script provisions a 2 GiB `/swapfile` automatically for small instances during Next.js builds).
- **Runtime:** Node.js `>= 22`, Nginx, `certbot` + `python3-certbot-nginx`, `curl`, `openssl` (installed automatically by `scripts/deploy-ec2-remote.sh` if missing).
- **Network / Security Group:**
  - Allow inbound **TCP 80** (HTTP / ACME redirect) and **TCP 443** (HTTPS / WSS).
  - Restrict **TCP 22** (SSH) to operator IPs or CI deploy access.
  - **Never** expose ports `3000`, `8080`, or `8090` publicly; all backend services bind to `127.0.0.1`.

### DNS & TLS
Create `A` records pointing both hostnames to the VPS public IP before issuing TLS certificates:
- `tandivue.jacxilabs.com` → `<VPS_PUBLIC_IP>`
- `streaming.jacxilabs.com` → `<VPS_PUBLIC_IP>`

> The web origin and gateway origin **must be distinct hostnames** and use `https://` in production. Plain HTTP is accepted only for loopback development.

---

## 3. Secrets & Environment Configuration

Generate 256-bit hex secrets on a trusted machine or the VPS:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Never commit real secrets to Git. Keep all production env files under `/etc/tandivue/` with `chmod 600`.

### 3.1 Edge Gateway (`/etc/tandivue/gateway.env`)
Template: `scripts/gateway.env.example`

| Variable | Required | Description |
|---|---|---|
| `GATEWAY_ROLE` | Yes | Must be `edge` on the VPS. |
| `GATEWAY_BIND` | Yes | `127.0.0.1` (Nginx terminates TLS). |
| `GATEWAY_PORT` | Yes | `8090`. |
| `WEB_ORIGIN` | Yes | Exact dashboard origin, e.g. `https://tandivue.jacxilabs.com`. |
| `PUBLIC_BRIDGE_URL` | Yes | Exact gateway origin, e.g. `https://streaming.jacxilabs.com`. |
| `PAIRING_SERVICE_KEY` | Yes | Shared secret with Next.js (`web.env`); never exposed to browsers. |
| `AGENT_REGISTRATION_SECRET` | Yes | Shared secret required on `/_agent` WebSocket upgrades from Windows hosts. |
| `GATEWAY_TENANT_ID` | Recommended | Tenant shard identifier; must match `TANDIVUE_GATEWAY_TENANT_ID` on Windows hosts. |
| `PAIRING_TTL_MS` | Optional | Pairing code lifetime in ms (default `900000` = 15 min). |
| `TRUST_PROXY_HOPS` | Yes behind nginx | Number of proxies that append `X-Forwarded-For` (the bundled nginx setup uses `1`; `0` when directly reachable). |
| `HISTORY_RETENTION_DAYS` | Optional | Ended-session/meeting and recording-blob retention in days (default `90`; `0` keeps forever). |
| `METRICS_TOKEN` | Optional | Bearer / `X-Metrics-Token` secret protecting `GET /metrics`; without it, metrics return `403`. |

### 3.2 Web Application (`/etc/tandivue/web.env`)
Template: `scripts/web.env.example`

| Variable | Required | Description |
|---|---|---|
| `DASHBOARD_AUTH_MODE` | Yes | `basic`, `jwt`, or `trusted-header` (`off` is dev-only). |
| `DASHBOARD_AUTH_USER` / `DASHBOARD_AUTH_PASSWORD` | If `basic` | Basic auth credentials. Also synced to `/etc/tandivue/dashboard.htpasswd` for Nginx on deploy. |
| `OIDC_JWKS_URL`, `OIDC_ISSUER`, `OIDC_AUDIENCE` | If `jwt` | OIDC / JWT verification settings (Auth0, Clerk, Entra ID, etc.). |
| `DASHBOARD_AUTH_TRUSTED_HEADER` | If `trusted-header` | Identity header from oauth2-proxy / Cloudflare Access (default `x-forwarded-email`). |
| `DASHBOARD_AUTH_TRUST_PROXY` | If `trusted-header` | Must be `1`; enable only when the proxy overwrites the identity header. |
| `PUBLIC_BRIDGE_URL` | Yes | Edge gateway HTTPS origin used by server-side `/api/pair`. |
| `WEB_ORIGIN` | Yes | Public dashboard HTTPS origin. |
| `PAIRING_SERVICE_KEY` | Yes | Must match `/etc/tandivue/gateway.env`. |
| `BUILD_SHA` | Optional | Exposed by `GET /api/health` for deploy verification. |

> `web/proxy.ts` protects `/` and `/api/pair`. The viewer route `/s/*` and `/api/health` remain publicly accessible so guests with a capability link can join and monitors can probe health.

### 3.3 Managed Windows Hosts (Machine / MDM Environment)
Configure on host PCs running `Tandivue.Host.exe` (restart app after changing):

| Variable | Purpose |
|---|---|
| `TANDIVUE_WEB_ORIGIN` | Override saved web origin (default `https://tandivue.jacxilabs.com`). |
| `TANDIVUE_GATEWAY_URL` | Override saved gateway URL (default `https://streaming.jacxilabs.com`). |
| `TANDIVUE_AGENT_REGISTRATION_SECRET` | Must match `AGENT_REGISTRATION_SECRET` on the edge gateway. |
| `TANDIVUE_GATEWAY_TENANT_ID` | Must match `GATEWAY_TENANT_ID` when tenant sharding is enabled. |

### 3.4 Alerting & SIEM (`/etc/tandivue/alert.env`, `/etc/tandivue/siem.env`)
- **`alert.env`** (template `scripts/alert.env.example`): `WEB_DOMAIN`, `STREAM_DOMAIN`, `CERT_WARN_DAYS=30`, `ALERT_WEBHOOK_URL` (Slack / PagerDuty / generic JSON), optional `ALERT_WEBHOOK_TOKEN`.
- **`siem.env`** (template `scripts/siem.env.example`): `SIEM_HTTP_ENDPOINT`, `SIEM_HTTP_TOKEN` (used by Vector to ship `tandivue-gateway` and `tandivue-web` journal logs).

---

## 4. Deployment & Rollback

### 4.1 First-Time Server Bootstrap
1. Provision Ubuntu VPS, configure DNS `A` records, and open ports `80`/`443`.
2. Run initial deploy (from GitHub Actions or workstation below).
3. Populate secrets in `/etc/tandivue/gateway.env`, `/etc/tandivue/web.env`, and `/etc/tandivue/alert.env` (`chmod 600`).
4. Issue Let's Encrypt TLS certificates (if not already present):
   ```bash
   sudo WEB_DOMAIN=tandivue.jacxilabs.com CERTBOT_EMAIL=ops@jacxilabs.com \
     bash /opt/tandivue/scripts/configure-ec2-https.sh
   sudo WEB_DOMAIN=tandivue.jacxilabs.com STREAM_DOMAIN=streaming.jacxilabs.com \
     CERTBOT_EMAIL=ops@jacxilabs.com \
     bash /opt/tandivue/scripts/configure-ec2-gateway.sh
   ```
5. Re-run `deploy-ec2-remote.sh` (or restart services) so `web.env` and `dashboard.htpasswd` are active:
   ```bash
   sudo systemctl restart tandivue-gateway tandivue-web nginx
   ```

### 4.2 Automated Deploy (GitHub Actions)
Workflow: `.github/workflows/deploy-ec2.yml` (`workflow_dispatch`, serialized via concurrency group `deploy-ec2`).

Configure these repository secrets and variables:

| Name | Type | Description |
|---|---|---|
| `EC2_HOST` | Secret | VPS hostname or IP. |
| `EC2_USER` | Secret | SSH username (e.g. `ubuntu`). |
| `EC2_SSH_KEY` | Secret | Private SSH key (PEM). |
| `METRICS_TOKEN` | Secret | Token for the protected `/metrics` endpoint and its post-deploy smoke check. |
| `WEB_DOMAIN` | Variable | Optional override (default `tandivue.jacxilabs.com`). |
| `STREAM_DOMAIN` | Variable | Optional override (default `streaming.jacxilabs.com`). |

Trigger via **Actions → Deploy EC2 → Run workflow** (toggle `install_monitoring` as needed; defaults to `true`).

### 4.3 Manual Deploy from Workstation
```bash
bash scripts/deploy-from-workstation.sh ubuntu@your-ec2-host ~/.ssh/key.pem
```

### 4.4 What `deploy-ec2-remote.sh` Does
1. Ensures 2 GiB `/swapfile`, Nginx, `curl`, `certbot`, and Node.js 22+ are present.
2. Archives existing `/opt/tandivue` to `/var/backups/tandivue-<YYYYMMDDHHMMSS>.tgz` (retains newest 5).
3. Extracts `/tmp/tandivue-deploy.tgz`, runs `npm ci`, `npm --prefix web ci`, and `npm --prefix web run build` (`NODE_OPTIONS=--max-old-space-size=768`).
4. Installs Nginx security headers (`/etc/nginx/snippets/tandivue-security-headers.conf`), rate limiting on `/pair` (`12r/m`, `burst=4`), and `tandivue` + `tandivue-streaming` vhosts (with 3600s WebSocket proxy timeouts).
5. Syncs `/etc/tandivue/dashboard.htpasswd` if `DASHBOARD_AUTH_USER` and `DASHBOARD_AUTH_PASSWORD` are set.
6. Writes and restarts `tandivue-web`, `tandivue-gateway`, and `nginx`, then verifies local `/api/health`, `/health`, and `/ready`.

### 4.5 Rollback
Restore the latest pre-deploy archive (or specify a tarball path):

```bash
sudo bash /opt/tandivue/scripts/rollback-ec2.sh
# Or target a specific snapshot:
sudo bash /opt/tandivue/scripts/rollback-ec2.sh /var/backups/tandivue-20261129120000.tgz
```

> Both systemd units use `Restart=on-failure` (`RestartSec=5`). Restarting `tandivue-gateway` drains and closes active sessions because session state is in memory; hosts must click **Start sharing** again after a restart or rollback.

---

## 5. Windows Host Release & Distribution

### Automated Release (GitHub Actions)
Pushing a `v*` semver tag (e.g. `v0.1.0`) or dispatching `.github/workflows/release-windows.yml` on `windows-latest`:
1. Runs `npm test`, `./scripts/node-runtime.test.ps1`, and `tests/native/NativeChecks.csproj`.
2. Builds a self-contained portable x64 archive via `./scripts/publish-windows.ps1 -Version <X.Y.Z> -Zip`.
3. Publishes `Tandivue-<version>-windows-x64.zip` and `Tandivue-<version>-windows-x64.zip.sha256` to GitHub Releases.

### Local Portable Build
```powershell
./scripts/publish-windows.ps1 -Version 0.1.0 -Zip
```
Output is written to `dist/tandivue-windows-x64/` and `dist/Tandivue-0.1.0-windows-x64.zip` (+ `.sha256`), bundling the self-contained .NET 8 WinUI 3 binary, gateway/agent scripts, production `node_modules`, and Node.js runtime + `NODE-LICENSE.txt`.

### Current Windows Release Caveats
- **Signing requires credentials:** `publish-windows.ps1` supports a trusted PFX certificate and timestamped Authenticode signing for portable executables and MSIX. GitHub Releases signs automatically when `WINDOWS_SIGNING_CERT_BASE64` and `WINDOWS_SIGNING_CERT_PASSWORD` are configured. The MSIX publisher must exactly match the certificate subject; the script derives it when `-MsixPublisher` is omitted.
- **Engine bundle:** GitHub release artifacts contain the prebuilt Windows `screen-relay` engine and its runtime DLLs, avoiding first-run compiler/MSYS2 setup. Development builds run the installer if no bundled engine is present. Capture still requires an interactive signed-in Windows desktop.
- **Single host per machine:** Ports `8080` and `8090` must be free; multiple simultaneous native hosts on one PC are unsupported.

---

## 6. Health Checks, Monitoring & Backups

### 6.1 Health & Metrics Endpoints

| Endpoint | Host | Auth | Purpose |
|---|---|---|---|
| `GET /api/health` | Web (`:3000`) | None | Process uptime, Node version, optional `BUILD_SHA`. |
| `GET /health` | Edge gateway (`:8090`) | None | Liveness check (`"status":"ok"`). |
| `GET /ready` | Edge gateway (`:8090`) | None | Readiness & live counters (agents, peers, sessions). |
| `GET /metrics` | Edge gateway (`:8090`) | `METRICS_TOKEN` by default | Operational counters for scrapers/dashboards; `METRICS_PUBLIC=1` is local-dev only. |

### 6.2 Synthetic Smoke Test
Run after every deploy or configuration change:

```bash
WEB_DOMAIN=tandivue.jacxilabs.com STREAM_DOMAIN=streaming.jacxilabs.com \
  METRICS_TOKEN='…' bash ./scripts/smoke-production.sh
```

Verifies:
- `GET https://<WEB_DOMAIN>/api/health` → `200`
- `GET https://<WEB_DOMAIN>/` (unauthenticated) → `401`
- `GET https://<STREAM_DOMAIN>/health` → `200`
- `GET https://<STREAM_DOMAIN>/ready` → `200`
- `GET https://<STREAM_DOMAIN>/metrics` (when `METRICS_TOKEN` is set) → `200`

### 6.3 On-Host & External Monitoring
Install on-host cron jobs (`/etc/cron.d/tandivue-monitoring`):

```bash
sudo bash /opt/tandivue/scripts/install-ec2-monitoring.sh /opt/tandivue
```

| Monitor | Schedule | Action / Log |
|---|---|---|
| `tandivue-uptime-probe` | Every 2 min | Checks HTTPS health + `tandivue-web`, `tandivue-gateway`, `nginx` active (`/var/log/tandivue-uptime.log`). |
| `tandivue-journal-to-slack` | Every 2 min | Ships new `pair_fail`, `agent_reject`, `host_rate_limit` JSON events to `ALERT_WEBHOOK_URL` (`/var/log/tandivue-journal.log`). |
| `tandivue-check-cert-expiry` | Daily 06:15 UTC | Alerts when TLS certs expire within `CERT_WARN_DAYS` (30 days) (`/var/log/tandivue-cert.log`). |
| `tandivue-backup-config` | Daily 06:45 UTC | Archives `/etc/tandivue` and `/etc/letsencrypt` to `/var/backups/tandivue-config-*.tgz` (mode `600`, retains 7). |
| GitHub `uptime-smoke.yml` | Every 5 min | External smoke check from GitHub Actions runners. |
| UptimeRobot (recommended) | Every 2 min | External HTTPS + SSL monitoring; see `scripts/monitoring/uptimerobot.md`. |

### 6.4 Optional SIEM Forwarding (Vector)
```bash
sudo cp /opt/tandivue/scripts/siem.env.example /etc/tandivue/siem.env
# Edit /etc/tandivue/siem.env with SIEM_HTTP_ENDPOINT and SIEM_HTTP_TOKEN
sudo bash /opt/tandivue/scripts/install-journal-siem.sh /opt/tandivue
```

### 6.5 Alert Severity Matrix

| Signal | Severity | Response |
|---|---|---|
| `/health` or `/api/health` non-200 for 2+ min | **Page** | Inspect systemd/nginx logs; restart or rollback. |
| `tandivue-gateway` or `tandivue-web` inactive | **Page** | Inspect `journalctl`; restart or rollback. |
| TLS certificate expiry < 30 days | **Ticket** | Check `certbot renew --dry-run` and renewal timer. |
| Spike in `pair_fail`, `agent_reject`, or `host_rate_limit` | **Ticket** | Review IPs/WAF rules; verify host secrets did not drift. |
| `agentsConnected == 0` during business hours | **Info** | Confirm expected host connectivity. |

### 6.6 Backups
- **Application snapshots:** `/var/backups/tandivue-<timestamp>.tgz` (created on each deploy, newest 5 kept).
- **Config & TLS snapshots:** `/var/backups/tandivue-config-<timestamp>.tgz` (created daily at 06:45 UTC, `chmod 600`, newest 7 kept).
- Archive `/etc/tandivue/` and `/etc/letsencrypt/` off-host monthly to encrypted backup storage.

---

## 7. Security Baseline & Operational Limits

### Security Controls
- **Identity before pairing:** Dashboard (`/`) and `/api/pair` require authentication via `web/proxy.ts` (and Nginx Basic Auth when `DASHBOARD_AUTH_USER`/`PASSWORD` are configured).
- **Single-use pairing codes:** Edge gateway deletes pairing entries immediately on redemption and requires `X-Pairing-Service-Key` from the web BFF; Nginx rate-limits `/pair` to `12r/m` (`burst=4`).
- **Host enrollment & sharding:** `/_agent` WebSocket upgrades require `AGENT_REGISTRATION_SECRET` and optional `GATEWAY_TENANT_ID`.
- **Capability URLs for guests:** Viewer tokens are 256-bit secrets passed in URL fragments (`#token`) and WebSocket subprotocols (never query strings), keeping tokens out of HTTP referrers and access logs.
- **Nginx security headers:** `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Strict-Transport-Security: max-age=31536000`.
- **Audit logging:** Gateway emits single-line JSON security events to stderr/journald with hashed IPs/tokens (no raw host keys or pairing codes).

### Runtime & Capacity Limits
- **In-memory state:** All sessions, tokens, chat, and annotations live strictly in gateway RAM. Sessions expire after **1 hour** or **15 minutes** without active streams; restarting the gateway invalidates all links.
- **Exclusive control & clipboard:** Only one guest may hold remote control at a time; view-only sockets forward ACK frames only. Clipboard sync is explicit and controller-only; text is capped at **64 KiB** and PNG images at **2 MiB** by default.
- **Browser recording:** Local and cloud WebM recording composite the shared screen, annotations, and active call audio. Local in-memory recording is capped at **512 MiB** when the File System Access API is unavailable.
- **Browser support:** Primary targets are Chrome and Edge with H.264 WebCodecs support.
- **Scaling:** A single edge gateway process holds live host-agent/WebSocket state and is deliberately configured as one active Render service. Preserve session affinity and never add replicas until live sessions, agent routing, RTC rooms, and recording state are moved to a shared coordination store. Persistent history/blob data already use disk/SQLite.

---

## 8. Pre-Release Validation & Go-Live Checklist

### Automated Verification
Run locally or confirm green in `.github/workflows/validate.yml`:

```powershell
npm ci
npm --prefix web ci
npm test
node --check bridge/server.mjs
npm --prefix web run typecheck
npm run build
npm audit --audit-level=low
npm --prefix web audit --audit-level=low
./scripts/node-runtime.test.ps1
dotnet run --project tests/native/NativeChecks.csproj -- (Get-Command node -CommandType Application).Source
dotnet build windows/ScreenShare.Host.csproj -c Release -p:Platform=x64
dotnet list windows/ScreenShare.Host.csproj package --vulnerable --include-transitive
./scripts/publish-windows.ps1
```

### Production Readiness & Manual Verification
- [ ] All secrets generated and stored (`chmod 600`) in `/etc/tandivue/gateway.env`, `/etc/tandivue/web.env`, and `/etc/tandivue/alert.env`.
- [ ] `DASHBOARD_AUTH_MODE` is not `off` (`basic`, `jwt`, or `trusted-header`).
- [ ] Unauthenticated `GET https://<WEB_DOMAIN>/` returns `401`.
- [ ] Unauthenticated `POST https://<STREAM_DOMAIN>/pair` from the internet returns `403`.
- [ ] `scripts/smoke-production.sh` passes from an external machine.
- [ ] TLS certificates valid on both domains and `certbot renew --dry-run` succeeds.
- [ ] Monitoring cron installed and test alert received at `ALERT_WEBHOOK_URL` (plus UptimeRobot configured).
- [ ] Two-browser live E2E test passed over HTTPS from a separate machine: H.264 decode, view-only input rejection, exclusive control request/release, clipboard transfer, high-DPI pointer accuracy, pause/resume, end-session invalidation, and clean shutdown during sharing.
- [ ] Optional: external penetration test covering pairing brute force, WebSocket auth, session replay, CORS bypass, and clipboard abuse.

---

## 9. Incident Response Runbook

### 1. Dashboard Down (`tandivue.jacxilabs.com`)
```bash
systemctl status tandivue-web nginx
journalctl -u tandivue-web -n 100 --no-pager
curl -sf http://127.0.0.1:3000/api/health
```
- If broken immediately after a deploy, run `sudo bash /opt/tandivue/scripts/rollback-ec2.sh`.
- Check Nginx config syntax with `sudo nginx -t` and error logs in `/var/log/nginx/error.log`.

### 2. Streaming / Gateway Down (`streaming.jacxilabs.com`)
```bash
systemctl status tandivue-gateway nginx
journalctl -u tandivue-gateway -n 100 --no-pager
curl -sf http://127.0.0.1:8090/health
curl -sf http://127.0.0.1:8090/ready
```
- Restart gateway: `sudo systemctl restart tandivue-gateway`.
- Verify the Windows host shows an active share and can reach `wss://streaming.jacxilabs.com/_agent`.

### 3. Pairing Failures
- Confirm `PAIRING_SERVICE_KEY` is identical in `/etc/tandivue/web.env` and `/etc/tandivue/gateway.env`.
- Confirm `AGENT_REGISTRATION_SECRET` and `GATEWAY_TENANT_ID` match the Windows host environment variables.
- Inspect rejection reasons in the gateway audit log:
  ```bash
  journalctl -u tandivue-gateway -n 100 --no-pager | grep -E 'pair_|agent_'
  ```
- Confirm pairing code has not already been redeemed (single-use) or expired (`PAIRING_TTL_MS`).

### 4. Guests Cannot Connect to an Active Link
- Check whether the session expired (1h max / 15m idle), was paused by the host, or was cleared by a gateway restart.
- Verify the guest is using a supported browser (Chrome/Edge with H.264 WebCodecs) and copied the **complete URL including the `#fragment` token**.
- Have the host click **Start sharing** again to mint a fresh session link.

---

## 10. Related Documentation

- [README.md](README.md) — Local setup, native build, protocol details, and validation commands
- [docs/OPS-TIER2.md](docs/OPS-TIER2.md) — Tier 2 reliability, alerting, and operations baseline
- [docs/SECURITY-SAAS.md](docs/SECURITY-SAAS.md) — Tier B SaaS security controls and rollout steps
- [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md) — Assets, adversaries, trust boundaries, and accepted risks
- [scripts/monitoring/uptimerobot.md](scripts/monitoring/uptimerobot.md) — External 2-minute UptimeRobot monitor setup
