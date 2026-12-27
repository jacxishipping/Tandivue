# Tandivue SaaS security (Tier B)

Internet-facing production uses **identity before pairing**, **edge enrollment secrets**, **single-use pairing**, and **audit logs**. Viewer links remain capability URLs (fragment token); protect the dashboard and pairing path.

## Control summary

| Control | Implementation |
|--------|------------------|
| Dashboard login | `web/proxy.ts` + `DASHBOARD_AUTH_MODE` (production fails closed when unset) |
| Pairing | Browser → `POST /api/pair` (authenticated) → edge `POST /pair` with `X-Pairing-Service-Key` |
| Single-use codes | Edge deletes pairing entry on success (`bridge/server.mjs`) |
| Host enrollment | `AGENT_REGISTRATION_SECRET` header on `/_agent` WebSocket |
| Tenant shard | `GATEWAY_TENANT_ID` on edge + `TANDIVUE_GATEWAY_TENANT_ID` on Windows host |
| Rate-limit identity | `TRUST_PROXY_HOPS`; only rightmost proxy-appended `X-Forwarded-For` entries are trusted |
| Metrics | `METRICS_TOKEN` required by default; `METRICS_PUBLIC=1` is local-dev only |
| Audit | JSON lines on stderr: `pair_success`, `pair_fail`, `agent_connect`, `agent_reject`, … |
| Abuse | App rate limits + nginx `limit_req` on `/pair` |

## Edge (`/etc/tandivue/gateway.env`)

Set on the VPS (see `scripts/gateway.env.example`):

- `PAIRING_SERVICE_KEY` — shared with Next.js only; **never** ship to browsers.
- `AGENT_REGISTRATION_SECRET` — set on edge and on each managed host (`TANDIVUE_AGENT_REGISTRATION_SECRET`).
- `GATEWAY_TENANT_ID` — one deployment per tenant (or per customer shard).
- `TRUST_PROXY_HOPS` — number of reverse proxies that append `X-Forwarded-For`. The bundled nginx deployment uses `1`; use `0` when clients reach the gateway directly.
- `HISTORY_RETENTION_DAYS` — retention for ended sessions/meetings and recording blobs (default `90`; `0` disables pruning).

Redeploy: `sudo systemctl restart tandivue-gateway`.

## Web (`web` systemd / Vercel env)

| Variable | Purpose |
|----------|---------|
| `DASHBOARD_AUTH_MODE` | `basic`, `jwt`, `trusted-header`; `off` is dev-only. Unset defaults to required in production. |
| `DASHBOARD_AUTH_USER` / `DASHBOARD_AUTH_PASSWORD` | Basic auth |
| `OIDC_JWKS_URL`, `OIDC_ISSUER`, `OIDC_AUDIENCE` | JWT mode (Auth0, Clerk, Entra, etc.) |
| `DASHBOARD_AUTH_TRUSTED_HEADER` | Email from oauth2-proxy / Cloudflare Access (default `x-forwarded-email`) |
| `DASHBOARD_AUTH_TRUST_PROXY` | Must be `1` for `trusted-header`; only enable when the proxy overwrites the header |
| `PUBLIC_BRIDGE_URL` | Edge URL for server-side pairing |
| `PAIRING_SERVICE_KEY` | Same value as edge |
| `WEB_ORIGIN` | Public dashboard origin (for legacy direct pairing fallback) |

Viewer route `/s/*` is **not** middleware-protected so guests with a link can still join.

## Windows hosts

Machine or MDM environment variables:

- `TANDIVUE_AGENT_REGISTRATION_SECRET` — matches edge.
- `TANDIVUE_GATEWAY_TENANT_ID` — matches edge when `GATEWAY_TENANT_ID` is set.

## Observability (SIEM)

Ship `journalctl -u tandivue-gateway` or stderr to your stack. Events are single-line JSON with hashed IPs/tokens (no raw host keys or pairing codes).

Suggested alerts:

- Spike in `pair_fail` / `agent_reject`
- Sustained `host_rate_limit`
- Gateway process restarts

## WAF and pen test

- Terminate TLS at nginx or Cloudflare; enable WAF rules on `/pair` and `/_agent`.
- Run an external pen test on: pairing brute force, WebSocket auth, session token replay, CORS bypass, clipboard abuse.
- Configure `WINDOWS_SIGNING_CERT_BASE64` and `WINDOWS_SIGNING_CERT_PASSWORD` before production distribution. Unsigned portable artifacts are explicitly identified in `release-manifest.json`; MSIX packaging remains separate release work.

## Rollout checklist

1. Generate secrets; fill `gateway.env` and web env.
2. Set `DASHBOARD_AUTH_MODE=jwt` (or `basic` for internal pilot); never use `off` in production.
3. Push web + restart gateway on EC2.
4. Distribute host env vars with the signed Windows build.
5. Verify: unauthenticated `POST /pair` from internet returns 403; dashboard pairing works once per code.
