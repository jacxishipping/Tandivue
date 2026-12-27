# Tandivue

## Code signing policy

Tandivue's release signing controls, maintainer roles, and privacy statement are documented in [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md). See [PRIVACY.md](PRIVACY.md) for the project's privacy policy.

Next.js 16 web dashboard and H.264 browser viewer, a local session gateway, and a C# WinUI 3 Windows 11 host. Local verification on December 27, 2026 covers 95 gateway/transport/browser-client tests, 9 Playwright E2E tests, 61 native startup/display checks, strict TypeScript 7 checking, a Next.js production build, and a self-contained Windows release package with checksum and release manifest. Real desktop capture and cross-machine HTTPS streaming still require the manual checks below.

## Name and domain

**Tandivue** (TAN-di-view) combines the idea of tandem collaboration with a shared view. The `.com` registry returned no registration record for `tandivue.com` on November 29, 2026 at 02:36 UTC. This is a point-in-time registration check, not a reservation, purchase, or trademark clearance. Recheck with a registrar before registering; do not use this as a production origin until you own and configure it.

The Windows source project and C# namespace retain the internal `ScreenShare.Host` identifier; the product and executable are named Tandivue. `TANDIVUE_ROOT` is preferred, and the older `SCREENSHARE_ROOT` environment variable remains a compatible fallback.

## Structure

* `web/`: App Router dashboard, `/s/[id]` viewer, UI SDK action primitive, Tailwind and application styles.
* `bridge/`: authenticated host API, in-memory session lifecycle, WebSocket proxy, clipboard, chat, and annotation APIs.
* `windows/`: unpackaged x64 WinUI 3 application, screen-relay process management, display selection, QR code, guest list, tray quick actions and join notifications.

## Web development

Install Node.js 22 or newer, then run from the repository root:

```powershell
npm ci
npm --prefix web ci
npm --prefix web run dev
```

The named portless command opens `https://tandivue.localhost`. Portless may need to trust its local certificate authority. For an initial plain-loopback smoke test use `npm --prefix web run dev:direct`, which serves `http://localhost:3000`. The native app defaults its Web application origin to `https://tandivue.jacxilabs.com` (override with `TANDIVUE_WEB_ORIGIN=http://localhost:3000` or in Connection settings for local web development, or `https://tandivue.localhost` for portless) and sets `Access-Control-Allow-Private-Network: true` for verified origins so the deployed HTTPS dashboard can connect to a local loopback gateway or HTTPS tunnel. The gateway accepts plain HTTP only for loopback or localhost origins; remote web, gateway, and engine endpoints must use HTTPS.

Upstream portless reference: [named commands and aliases](https://github.com/vercel-labs/portless). `portless alias relay 8090` can provide a local HTTPS gateway alias; configure `https://relay.localhost` in the app. Localhost names are local to the viewing device and cannot serve internet guests.

## Build and run the Windows host

Prerequisites: Windows 11 x64, .NET 8 SDK, Node.js 22+ available on PATH, and NuGet access for the pinned Windows SDK, WinUI, and PRI build-tool packages. Visual Studio is optional for the command-line build. Run the application in the signed-in user's interactive desktop, not a service or SSH session.

Install a workspace-local .NET SDK with Microsoft's official installer (no machine-wide installation or administrator privileges required):

```powershell
. ./scripts/install-dotnet.ps1
```

If downloads are blocked, obtain an official Windows x64 .NET 8 **SDK ZIP** on a connected machine, place it in this workspace, then run:

```powershell
. ./scripts/install-dotnet.ps1 -OfflineArchive ./dotnet-sdk-win-x64.zip
```

The installer verifies that `.dotnet/dotnet.exe --list-sdks` reports an 8.0 SDK. Dot-sourcing updates the current shell's PATH; other shells can call `.dotnet/dotnet.exe` explicitly. The portable publishing script automatically prefers this local SDK. See Microsoft's [dotnet-install reference](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-install-script).

```powershell
$env:TANDIVUE_ROOT = (Get-Location).Path
dotnet restore windows/ScreenShare.Host.csproj
dotnet build windows/ScreenShare.Host.csproj -p:Platform=x64
dotnet run --project windows/ScreenShare.Host.csproj -p:Platform=x64
```

If launching from Visual Studio, set `TANDIVUE_ROOT` or enter the repository path in Connection settings. Choose a connected display under **Screen to share**, then click **Start sharing**. The engine can select a display, but does not support selecting an individual window. First-time screen-relay setup can take several minutes and may require MSYS2/winget; the application displays startup failures. Its hidden child process runs `screen-relay up -d --yes --name <unique-name> --port 8080`, adding `--output <device>` for a selected display. Screen-relay performs the capture/encoding; no custom desktop capture code is used. The gateway starts only after the engine is ready and its SDK capabilities probe succeeds.

The app creates a private host key for the gateway, starts `node bridge/server.mjs`, creates a view-only session, and displays its link and QR code. Guests open that complete link. **Session tools** opens a host-admitted embedded viewer with the same chat, files, annotation, recording, and call controls available in the browser; **Join call** opens that viewer and starts the call. The private host-admission value is added only to the embedded viewer URL and is never copied into the public share link. Enable **Control allowed** before a guest selects **Request control**. A second controller is refused; guests release control before handing it off. Pause and permission changes disconnect streams immediately; guests use Reconnect. Ending the session invalidates its token. Closing the app awaits gateway shutdown and stops only its own named screen-relay session. Tray actions open, pause/resume, and end sharing; the app currently closes rather than minimizing to tray.

Ports 8080 and 8090 must be free. Multiple simultaneous native hosts on the same machine are not supported. To prepare a portable folder and release `.zip` + `.sha256` archive on a Windows build machine, run:

```powershell
./scripts/publish-windows.ps1 -Version 0.1.0 -Zip
```

Pushing a `v*` tag (for example `v0.1.0`) also runs `.github/workflows/release-windows.yml` on `windows-latest` to publish the portable archive directly to GitHub Releases.

This publishes the self-contained .NET/Windows App SDK app, copies the gateway, installs its production dependencies, and bundles the build machine's Node executable with its license. Launch `dist/tandivue-windows-x64/Tandivue.Host.exe`; the host finds its gateway and Node runtime beside the executable. The script rejects unsupported Node versions before building and verifies that the compiled WinUI resource index is included. If the Node installation does not contain a sibling `LICENSE` file, supply the official license matching that exact Node version with `-NodeLicensePath C:\path\to\NODE-LICENSE.txt`. `release-manifest.json` records the version, source commit, Node runtime, and Authenticode status.

To produce a signed portable release, pass `-SignCertificatePath C:\path\to\certificate.pfx -SignCertificatePassword ...` and optionally `-RequireSignature`. Add `-Msix` to create `Tandivue-<version>-windows-x64.msix`; set `-MsixPublisher` or `TANDIVUE_MSIX_PUBLISHER` to the exact publisher subject of the production certificate. When omitted for signed builds, the script derives it from the certificate. GitHub Releases signs both formats when `WINDOWS_SIGNING_CERT_BASE64` and `WINDOWS_SIGNING_CERT_PASSWORD` are configured; without a certificate the portable artifact remains explicitly unsigned and the MSIX is not distributable.

Release builds can pass `-BundleEnginePath` to include the prebuilt screen-relay Windows engine and all resolved MSYS2 runtime DLLs. The release workflow builds that engine once and bundles its GPL/source notices, so recipients do not need MSYS2, a C++ compiler, or first-run engine installation. Automatic tunnel provisioning remains separate infrastructure configuration.

Closing during startup cancels the setup child process and then attempts to stop the app's unique named relay, including partially completed startup. Native gateway commands are serialized so polling cannot race permission changes. Startup failures remain visible after cleanup.

## Web host dashboard

Select Start sharing or Connection settings. Copy the gateway URL and host key from the native application's Connection settings. Enter them in the dashboard; the host key stays in React memory and is never stored in localStorage. Start, pause, resume, change permissions, copy links, show QR codes, and end sessions from either interface. The live viewer and dashboard preview include in-call text chat, shared annotations, and optional local or cloud recording. The native app exposes the same collaboration controls through **Session tools** and **Join call** without adding a live preview to its main host window. Recording composites the received screen video, annotations, and active call audio into WebM; local recording is downloaded or written through the File System Access API, while cloud recording streams to the gateway for Session History. Without the File System Access API, the in-memory buffer is capped at 512 MiB and recording stops at that limit. Guest lists reflect active stream sockets, including a dashboard preview socket when open. The native app uses a status indicator instead of a live preview.

Chat and annotation activity is bounded and held in gateway memory for the active session only. Waiting rooms, scheduled meetings, and in-call audio/video chat are supported: hosts admit or deny guests from the waiting room, meetings can be scheduled from the dashboard, and the gateway relays WebRTC signaling while call media flows peer-to-peer (with TURN when configured).

## Connection settings and startup recovery

The Windows app validates origins and checks ports before starting the engine. It reads the named engine's authenticated status, requires a successful capabilities check, and passes its token privately to the gateway. Gateway process errors are captured rather than replaced with a generic port/dependency message. No engine or host token is saved in connection settings.

Validated settings are saved when starting in `%LOCALAPPDATA%/Tandivue/connection.json`. These optional environment variables override saved settings: `TANDIVUE_ROOT` (project/portable directory), `TANDIVUE_WEB_ORIGIN` (for this deployment: `https://tandivue.jacxilabs.com`), and `TANDIVUE_GATEWAY_URL` (`https://streaming.jacxilabs.com` when the Cloudflare tunnel is running). `TANDIVUE_CONFIG_HOME` selects an alternate settings folder. Restart the app after changing its environment. A localhost gateway creates a same-computer-only link; remote guests still require a separately configured HTTPS tunnel. The app does not provision one automatically.

If startup reports **Windows Desktop Duplication is unavailable**, no share session is created. Unlock Windows and launch the host from your signed-in desktop; if the error persists, check the display adapter/driver and test a supported desktop session. Updating this app cannot guarantee that the current virtual/remote display exposes working capture. Do not disable engine authentication or expose port 8080 to work around startup failures.

On the web dashboard, enter the complete current host key and choose **Connect host**. Typing or changing settings no longer starts background requests. Only a successfully connected host is polled; changing credentials cancels pending requests and clears the old session. Commands do not overlap, stale responses cannot restore an old link, and missing/HTML/timed-out gateway responses have recovery messages. Host keys remain in memory in the current tab only.

For **internet-facing SaaS** security (dashboard login, pairing BFF, agent enrollment, audit logs), see [docs/SECURITY-SAAS.md](docs/SECURITY-SAAS.md).

For **operations** (health checks, deploy/rollback, backups, alerting), see [docs/OPS-TIER2.md](docs/OPS-TIER2.md).

## jacxilabs.com production layout

| Host | Role | Points to |
|------|------|-----------|
| `tandivue.jacxilabs.com` | Next.js dashboard + viewer pages | EC2 (A record → instance public IP) |
| `tandivue-edge.onrender.com` | HTTPS/WSS edge gateway | Managed Render service |

The **default edge gateway** is the managed Render service (`GATEWAY_ROLE=edge`). The Windows app generates a **host key** each launch and opens `bridge/host-agent.mjs`, which registers that key over `wss://tandivue-edge.onrender.com/_agent`. No Cloudflare tunnel on the PC is required. Connection settings: web origin `https://tandivue.jacxilabs.com`, gateway `https://tandivue-edge.onrender.com` (must differ). Use **Dashboard pairing** (`XXXX-XXXX` or **Open dashboard**) so the web app exchanges the code for the host key via `POST /pair`. Manual host key entry remains under Advanced on the dashboard. The EC2/nginx/Cloudflare scripts remain available for self-hosted deployments.

## Remote guests and Vercel

Deploy the web application to Vercel with **Root Directory `web`** and **Include source files outside of the Root Directory in the Build Step** enabled: the browser imports the shared validator from `bridge/origin.mjs`. Keep the repository available to the build; do not upload `web/` alone. The gateway itself must stay on the host, not in a Vercel Function. See the [Vercel monorepo FAQ](https://vercel.com/docs/monorepos/monorepo-faq) for the shared-source setting. Point the native app's Web application origin at the resulting HTTPS origin. Provide an HTTPS tunnel/reverse proxy to `http://127.0.0.1:8090` with WebSocket upgrade support, then put its HTTPS origin in Public gateway URL **before starting**. Do not expose port 8080 directly: the gateway is the permission boundary. Keep its local upstream Host header as loopback. The gateway binds loopback; a tunnel agent on the same machine is needed for remote guests. Vercel Functions do not proxy persistent streams. This architecture requires a host tunnel; it does not supply TeamViewer-style managed NAT traversal.

```text
WinUI app -> screen-relay engine :8080 (loopback)
          -> session gateway    :8090 (loopback)
Browser   -> Next.js UI on Vercel
Browser   -> HTTPS/WSS tunnel -> gateway -> engine
```

The native UI supplies environment variables from `.env.example` to its gateway child. The standalone gateway reads process environment, not `.env` automatically. For CLI attachment on Linux/macOS, start screen-relay with `npx screen-relay up -d --yes`, set `HOST_TOKEN`, `WEB_ORIGIN`, `PUBLIC_BRIDGE_URL`, and optionally `ENGINE_URL`/`ENGINE_TOKEN`, then run `npm run bridge`. Connect through dashboard settings.

## Protocol and session design

The [screen-relay Node SDK](https://github.com/vercel-labs/screen-relay/blob/main/src/sdk/index.ts) handles capabilities and clipboard. The browser uses its [protocol exports](https://github.com/vercel-labs/screen-relay/blob/main/src/protocol/index.ts) to parse frames, derive the H.264 codec, acknowledge frames, and encode keyboard, pointer and wheel input. WebCodecs decodes Annex B H.264 into a focusable canvas. Frames are acknowledged after decoding so browser decoding time contributes to backpressure. Frames discarded while awaiting a new generation's keyframe are still acknowledged. Decoding queues and gateway send buffers are bounded. Input ownership waits for the engine's control-ready message, and held inputs release on tab blur, visibility loss, and pointer cancellation. No latency or FPS claim has been measured here.

Session IDs are UUIDs, viewer and host tokens are separate 256-bit secrets. Viewer tokens travel in URL fragments and WebSocket subprotocols, rather than query strings. Gateway HTTP APIs use bearer headers, exact-origin CORS, and no-store responses. A controller-specific socket credential gates clipboard operations. Chat and annotations require the private session token, are limited in size/rate, and live only in the active in-memory session. The gateway forwards only ACK messages from view-only sockets and reserves one controlling stream at a time. The engine adds its own input ownership enforcement. Host permission changes close every stream before changing access. Tokens are memory-only, expire after one hour, and expire after 15 minutes without streams. Restarting the gateway invalidates every link. Clipboard transfer is explicitly initiated and requires browser clipboard permission; text is capped at 64 KiB and PNG images at 2 MiB by default.

Host API mutations are serialized: ending a session during an asynchronous engine probe cannot resurrect it. Clipboard operations recheck controller ownership after reading the request body and after awaiting an engine clipboard read, protecting against permission revocation during either operation. Malformed JSON, non-object bodies, and invalid request targets return client errors rather than taking down the gateway; request sizes are bounded in UTF-8 bytes.

The web UI builds action controls with `@ui-sdk/core` primitives and `@ui-sdk/react/primitive` parts. UI SDK is a behavior library rather than a styled component kit; layouts, form inputs, and visual styling use semantic HTML and CSS. Root and web manifests pin dependency versions and include npm lockfiles; use `npm ci` for reproducible installs.

Chrome and Edge with H.264 WebCodecs are the primary targets. Other browsers show an explicit compatibility message instead of silently entering a broken viewer. Firefox and Safari need an alternate Annex B H.264 decoder before they can be supported; the current WebCodecs protocol avoids transcoding latency and preserves input acknowledgements. Clipboard, high-DPI interaction, Safari/Firefox, and real hardware streaming require manual verification.

## Managed cloud edge

The repository includes [render.yaml](render.yaml) for provisioning the persistent Tandivue edge gateway on Render. It uses Render's injected `PORT`, keeps session history on a persistent disk, exposes `/health`, and requires pairing/enrollment secrets to be entered in the Render dashboard. The desktop capture engine remains on the Windows host; the edge service proxies authenticated browser and host connections.

Automatic Linux desktop sandbox provisioning remains intentionally external to the production trust boundary. A Vercel Sandbox can run a Linux screen-relay desktop for development, but its API token must stay server-side and the sandbox must be terminated after use.

## Validation

After installing dependencies with `npm ci` in the root and `web/`:

```powershell
npm test
npm run test:e2e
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

`npm run test:e2e` runs the Playwright browser suite in `tests/e2e/` against a real gateway and a stub screen-relay engine on ports 8090/3100 (install once with `npx playwright install chromium`). It covers the viewer lobby, chat/unread badges, file sharing, decoding a committed H.264 fixture into the canvas, view-only input denial, and control handoff with forwarded input. Regenerate the stream fixture with `node tests/e2e/make-stream-fixture.mjs` after changing its dimensions or frame count.

The `-- (Get-Command node -CommandType Application).Source` suffix on the native checks command is required: the runner needs the Node.js executable path for its child-process checks, and if the argument is omitted or split by spaces in the path, it exits non-zero and prints the corrected invocation.

For an isolated Windows UI smoke test after publishing, run `./scripts/test-native-ui.ps1`; add `-LiveCapture` to start the real engine and authenticated gateway, exercise polling, then crash the test app’s own gateway and verify session cleanup. It closes only its own test app and stores nonsecret settings in an isolated ignored folder. It does not prove browser decoding, remote input, clipboard, or cross-machine streaming.

The typecheck command generates Next.js route types first, so it also works before the first production build. Use `.dotnet/dotnet.exe` for the native commands if the workspace SDK is not on PATH. Publishing additionally requires the matching Node license as described above.

Local results on December 27, 2026: all 95 gateway/transport tests, 9 Playwright E2E tests, and 61 native startup/display checks pass; the Next.js 16 production build and x64 native build pass with zero native warnings/errors. The portable Windows publish generates the expected versioned archive, SHA-256 checksum, and release manifest. The transport tests use the real pinned screen-relay SDK and ws implementation against a local HTTP/WebSocket engine fixture. They verify upstream credentials, binary forwarding, view-only input filtering, exclusive control, clipboard authorization/read/write, revocation, and foreign-origin rejection without capturing a desktop or injecting OS input. Unit tests also cover token rotation, lifecycle serialization, expiry/pause policy, endpoint validation, malformed requests, byte limits, and split UTF-8 bodies.

`.github/workflows/validate.yml` defines gateway tests, web typecheck/build, Playwright E2E, and Windows build/publish jobs, including checks for the compiled PRI resource index and release manifest.

Before release, test two independent browsers against a real engine: H.264 decoding, view-only input denial, exclusive control, clipboard permissions, high-DPI input, pause/resume, token expiry, end-session invalidation, gateway crash, and app shutdown during sharing. Test the complete share URL from a separate machine over HTTPS. Those manual scenarios, Safari compatibility, and real hardware streaming are not proven by build or fixture-based tests.
