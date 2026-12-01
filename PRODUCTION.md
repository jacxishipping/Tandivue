# Tandivue production plan

This is the finish line for Tandivue as a production screen-sharing product. A release is done when a person who does not have this git checkout can install a signed Windows host, pair it to the dashboard, and run a live session that includes the desktop picture, exclusive control, chat, annotations, microphone audio, and a recording of what the guest saw and heard.

The product name is Tandivue. The Windows project and C# namespace stay `ScreenShare.Host`. The executable is `Tandivue.Host.exe`.

Related docs: [README.md](README.md), [docs/SECURITY-SAAS.md](docs/SECURITY-SAAS.md), [docs/OPS-TIER2.md](docs/OPS-TIER2.md), [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).

## Definition of done

All of the following are true on a tagged release:

1. The signed installer runs on a clean Windows 11 x64 desktop and does not need the git repository, a manual Node install, or a first-run compiler.
2. **Start sharing** reaches “Sharing your desktop” and stays there. `GET https://streaming.jacxilabs.com/ready` shows the host agent connected.
3. A second computer, using Chrome or Edge, joins from the dashboard pairing code, sees the real desktop, and can take exclusive control when the host allows it.
4. Chat, annotations, clipboard, mute, and host/guest microphones work between the Windows app and the guest while the share is up.
5. **Record** produces a WebM that contains the shared picture, the drawings on it, and the microphone audio from that session.
6. Ending the session, closing the app, or crashing the gateway leaves ports 8080 and 8090 free and makes the old viewer link fail.
7. `npm test`, web typecheck, the native checks, `./scripts/test-native-ui.ps1 -LiveCapture`, and `.github/workflows/validate.yml` are green on the tag.
8. Dashboard login is on, unauthenticated internet `POST /pair` returns 403, and the ops alerts in [docs/OPS-TIER2.md](docs/OPS-TIER2.md) are delivering.

## What this release includes

- One Windows desktop, chosen in the host, shared through screen-relay 0.1.5 (or a later pinned release that still speaks the same H.264 session protocol).
- Edge gateway on `streaming.jacxilabs.com` and the dashboard on `tandivue.jacxilabs.com`.
- Pairing code `XXXX-XXXX`, plus the existing advanced host-key path.
- View-only and one controlling guest at a time.
- Pause, resume, end, QR invite, guest list, tray actions.
- Session chat, live annotations, clipboard (4 KiB, controller only).
- Microphone for the host and for each guest, with mute.
- Desktop audio when the pinned screen-relay build reports audio capture. Until that build exists, the release still ships microphones and says so in the UI.
- Local recording in the guest browser of picture, drawings, and session mics.
- Signed installer, offline engine bundle, health checks, audit logs, and rollback.

## What a later release owns

Waiting rooms, scheduled meetings, account directories, multi-host meetings, window picking, Firefox and Safari decoders, and a managed NAT path that replaces the edge gateway. Those are real products of their own. They are not required to call this release complete.

## System as it ships

```text
Windows host
  screen-relay engine     127.0.0.1:8080   H.264 desktop, input, clipboard
  host-agent.mjs          outbound WSS     wss://streaming.jacxilabs.com/_agent
Edge gateway              streaming.jacxilabs.com
  /host /activity /clipboard /pair /s/:id /_agent /health /ready /metrics
Dashboard + viewer        tandivue.jacxilabs.com
  Next.js 15, guest page /s/[id], token in the URL fragment
```

The viewer decodes Annex B H.264 with WebCodecs onto a canvas. Input frames use sequence 0 and the stream generation. The edge accepts a host only when `X-Agent-Registration-Secret` matches and, when set, `GATEWAY_TENANT_ID` matches. Secrets stay in `/etc/tandivue/gateway.env`, `/etc/tandivue/web.env`, and the host environment. They are never written into `connection.json` or the viewer URL.

## Current gaps

These are the reasons the product is not production-complete today.

| Area | What the code does now | Production behavior |
|---|---|---|
| Published host | `dist/tandivue-windows-x64/Tandivue.Host.exe` starts the engine, then the edge rejects the agent because that build does not send the registration secret. Sharing stops after about 45 seconds. | The exe, `host-agent.mjs`, and `host-identity.mjs` are one signed build. Missing secret or tenant is shown before the engine starts. |
| Registration source | `bridge/host-identity.mjs` can read `TANDIVUE_AGENT_REGISTRATION_SECRET` and `TANDIVUE_GATEWAY_TENANT_ID`. The published exe predates that file. | Installer writes those variables. The host reads them. |
| Chat | `web/components/session-tools.tsx` posts to `/activity` and polls every 2.5 seconds. The Windows window has no thread. Names over 32 characters are rejected by `bridge/server.mjs` even though the field allows 40. | Push delivery. Same thread on the host and every guest. One name limit. |
| Annotations | Strokes are stored on the session and pulled on the same poll. | A stroke is visible on the other side while the pointer is moving. |
| Record | `web/components/stream.tsx` records the canvas with `MediaRecorder`. The button stays disabled while the status string is set. The file is picture only. | Enabled after the first decoded frame. File includes drawings and mic audio. |
| Microphones | No mic control. The live engine reports `"audio": false`. | Mute control on the host and the guest. Opus audio on the session. Each side hears the other. |
| Desktop audio | No capture path. | Included when the pinned engine reports an audio capability. The UI states when it is unavailable. |
| Install | Portable zip. First engine setup can compile screen-relay and needs a network. The exe is unsigned. | Signed installer, bundled engine, Start menu entry, no repo on disk. |
| Proof | Gateway tests and native startup checks pass. Live decode, control, clipboard, and a second machine are still manual and unrecorded. | The checklist in this file is filled in for the tag. |
| CI | `.github/workflows/validate.yml` exists and has not been confirmed green from this workspace. | Required on `main` and on the release tag. |

## 1. Host startup

Files: `windows/MainWindow.xaml.cs`, `windows/HostStartup.cs`, `bridge/host-agent.mjs`, `bridge/host-identity.mjs`, `scripts/publish-windows.ps1`.

Work:

- Republish so the executable and the agent scripts are the same commit. `scripts/publish-windows.ps1` must copy `host-identity.mjs` with the other bridge files.
- On launch, resolve the registration secret and tenant from the process environment. If the edge deployment requires them and they are empty, show that on the status bar and leave **Start sharing** enabled only after the operator fixes the setting. Do not start screen-relay first.
- Pass `AGENT_REGISTRATION_SECRET` and `GATEWAY_TENANT_ID` into the agent process. Keep the `TANDIVUE_` fallback in `hostRegistration()` for older hosts.
- Surface agent stderr when the WebSocket upgrade is refused. The status text names registration, tenant mismatch, or gateway unreachable. It does not tell the operator to check port 8090 when the public gateway is the edge.
- Keep one named relay per process. Closing the window during startup still cancels the child and stops that relay.
- Desktop Duplication failure stays a hard stop with the existing message. A locked, service, or capture-less session does not create a share.

Done when a clean start against `https://streaming.jacxilabs.com` stays in “Sharing your desktop,” and `/ready` reports `agentsConnected: 1` until the app exits.

## 2. Chat

Files: `bridge/server.mjs`, `web/components/session-tools.tsx`, `web/lib/participant.mjs`, `windows/MainWindow.xaml`, `windows/MainWindow.xaml.cs`.

The session object already stores `messages` (id, name, text, createdAt), capped at 100, with a 1,000-character body. Keep that store. Change delivery.

- Add a session event on the existing guest WebSocket and on the host agent socket: `message.created`. The edge fans a new message out to every connected viewer and to the host agent. Polling remains as a catch-up every 15 seconds, not the live path.
- Use one name limit of 40 characters in the viewer, the Windows app, and `POST /activity`. Reject control characters. Collapse whitespace the way `sanitizeParticipantName` already does.
- Windows host panel: list, composer, and the same display name field. Send with the host bearer token. Receive `message.created` from the agent and append it.
- Guest panel: keep the current composer. Append pushed messages without waiting for the poll. Deduplicate by `id`.
- End session, gateway restart, and host disconnect clear the list. Nothing is written to disk.

Done when a line typed on Windows appears in the guest, and the reply appears on Windows, without a manual refresh.

## 3. Annotations

Files: `web/components/session-tools.tsx`, `bridge/server.mjs`, the same event path as chat.

- On pointer-up, the stroke is already posted. Also emit the in-progress points on a short interval (about 50 ms) as `annotation.draft`, and the finished stroke as `annotation.created`.
- Other viewers draw the draft in the sender’s color and replace it with the stored stroke on `annotation.created`.
- The host window shows the same overlay on a preview thumbnail once section 6 has a preview. Until then, the Windows app lists “Guest is drawing” only if a preview is too large to ship in the same change. Prefer the thumbnail.
- Keep the existing limits: colors `#f8c56a`, `#f3736c`, `#7ab8ff`, 2–256 normalized points, 100 stored strokes.
- Clear annotations still uses `DELETE /activity`.

Done when a guest stroke is visible on the other open viewer while the pointer is still down, and the finished stroke survives a poll.

## 4. Microphones

The H.264 desktop stream stays video. Voice is a second channel on the session that already exists. Do not open a second public port.

### Protocol

- Opus frames inside a binary session message with a distinct type byte, separate from screen input (type 3) and ACK (type 2). Document the byte in `bridge/agent-wire.mjs` and reject unknown types as today.
- Each sender has a track id: `host` or the viewer peer id.
- Frames are 20 ms. Drop a frame if the outbound buffer is already past 200 ms. Do not grow memory to “catch up” audio.
- Mute sends no frames and sends a `mic.muted` event so the other side shows the muted state immediately.

### Guest

- **Mic** on the viewer toolbar in `web/components/stream.tsx`. Off until the person turns it on. `getUserMedia({ audio: true, video: false })` only after that click.
- Play remote tracks through one `AudioContext`. The host track and each other guest are mixed. The local mic is not played back.
- Leaving the page, pausing the session, or ending it stops the tracks and closes the context.

### Host

- **Mic** on the Windows session card, off by default.
- Capture with WASAPI in the host process. Encode Opus in the host process and send through `host-agent.mjs`.
- Play guest tracks on the default output device. A guest who is muted disappears from the mix on the next `mic.muted`.
- The host mic never goes to the edge except as Opus frames on the already authenticated agent socket.

### Desktop audio

- Read the engine capabilities object the host already requires at startup.
- When `audio` is true, mix the captured desktop audio into the host send track and label the toggle **Desktop audio**.
- When `audio` is false, the toggle is absent and the status line says the desktop has no audio capture. Microphones still work.

### Limits

- A viewer link is still the guest password, so a guest who has the link can hear the mics until the session ends. Say that next to the mic button.
- No recording of mic audio to disk on the host. The only file is the guest’s explicit recording in section 5.
- Pause closes mic tracks the same way it closes video sockets.

Done when an unmuted host mic is heard in the guest, an unmuted guest mic is heard on Windows, and mute cuts that direction within one frame period.

## 5. Recording

Files: `web/components/stream.tsx`, `web/components/session-tools.tsx`.

- Enable **Record screen** once a frame has been drawn. A connecting status must not leave the button disabled after the picture is up.
- Record from a canvas that already has the annotation layer drawn, so the file matches the screen.
- Add the mixed remote-and-local-playback audio (everything the guest hears, plus the guest mic if it is unmuted) onto the `MediaRecorder` stream.
- Keep the 512 MiB cap, the WebM mime selection, and the download button.
- The button label and the finished toast name what is in the file: screen, drawings, and microphone audio. When desktop audio is absent, the toast says that too.
- Stopping the share, navigating away, or hitting the size cap stops the recorder and still offers the partial file unless the cap path already discarded it. Keep the current discard-on-cap behavior and say why.

Done when a guest who spoke and drew during the take can download a WebM that contains that picture, that drawing, and that speech.

## 6. Windows session window

The host window is the operator’s console. Bring it up to the session the guest already has.

- Chat column, mic toggle, desktop-audio toggle when the engine allows it, and the existing permission, pause, and end controls.
- Guest list stays accurate, including who holds control and who is unmuted.
- A small preview of the outgoing frame is optional and only from the engine’s authenticated screenshot or the same H.264 stream. Do not add a second capture API.
- Tray: open, mute, pause, end, exit. Closing the window still shuts the share down. Minimizing to the tray can ship in the same release if the close path remains the one that stops the engine.

## 7. Installer and signing

- Pin the screen-relay engine binary inside the install directory. **Start sharing** must not download MSYS2, run winget, or compile on first use.
- Authenticode-sign `Tandivue.Host.exe` and the installer. The certificate thumbprint is a release secret, not a repo file.
- The installer sets `TANDIVUE_WEB_ORIGIN`, `TANDIVUE_GATEWAY_URL`, `TANDIVUE_AGENT_REGISTRATION_SECRET`, and `TANDIVUE_GATEWAY_TENANT_ID` for the machine or the user, creates the Start menu entry, and removes them on uninstall.
- `./scripts/publish-windows.ps1 -Version <tag> -Zip` remains the folder layout the installer packs. The zip checksum is the GitHub Release checksum.
- Tag `v*` runs `.github/workflows/release-windows.yml` and uploads that signed archive. A release is blocked when the workflow’s PRI check or the native smoke test fails.

Done when a clean Windows user installs from the release asset, starts the app from the Start menu, and completes section 1 without a developer shell.

## 8. Web and edge production

- `DASHBOARD_AUTH_MODE` is `basic` for a private pilot or `jwt` for a real login. `off` is only for local development.
- `PAIRING_SERVICE_KEY` stays on the Next server and the edge. The browser calls `POST /api/pair` only.
- From the public internet, `POST /pair` without that server-side key returns 403. A used code returns 404 the second time.
- Viewer `/s/*` stays open so a link still joins. The link token remains in the fragment.
- Security headers and the development-only `unsafe-eval` CSP stay as they are. Production `script-src` does not add `unsafe-eval`.
- Redeploy with `scripts/deploy-ec2-remote.sh`. Prove `scripts/rollback-ec2.sh` once on a backup tarball and record the result in the release notes.
- Alerts from [docs/OPS-TIER2.md](docs/OPS-TIER2.md) are actually sending: health every 2 minutes, `pair_fail`, `agent_reject`, `host_rate_limit`, and certificate expiry inside 30 days.

## 9. Security for the new media

Update [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md) in the same change that adds mics.

- Microphone audio and recordings are assets, next to desktop pixels and clipboard text.
- Opus frames travel only on the authenticated viewer socket or the authenticated agent socket. They use the same origin check and bearer token as video.
- A guest cannot publish audio before the host has an active session, and cannot publish after pause or end.
- The recording file is created only in the guest browser, only after **Record screen**, and is not uploaded.
- Chat text stays in gateway memory for the session lifetime and is covered by the existing size and rate limits.
- Logs continue to hash tokens, pairing codes, and addresses. They do not log message bodies, clipboard text, or audio.
- External check before the tag: pairing brute force, `/_agent` without the registration secret, session-token replay, CORS from a foreign origin, clipboard without the controller credential, and a viewer socket sending mic frames after the session ended.

## 10. Tests

Add tests next to the behavior, in the style of `bridge/*.test.mjs` and `tests/native`.

| Check | Where |
|---|---|
| `hostRegistration` reads explicit vars first, then `TANDIVUE_` vars | `bridge/host-identity.test.mjs` (already present) |
| Edge rejects an agent with no registration secret and with the wrong tenant | `bridge/saas-edge.test.mjs` |
| `message.created` reaches a second viewer and the host socket, and a 41-character name is rejected | new activity test |
| Annotation draft and created events, then `DELETE /activity` | same |
| Mic frames from a non-controller are forwarded, frames after pause are dropped, mute event is forwarded | new audio test using the fixture engine |
| Record button enablement is a pure function of “a frame has been drawn” and `MediaRecorder` support | small unit next to the viewer helpers |
| Native UI: start, missing registration secret, mic control present and off, end | `scripts/test-native-ui.ps1` |

Commands for the tag:

```powershell
npm test
npm --prefix web run typecheck
npm run build
dotnet run --project tests/native/NativeChecks.csproj -- (Get-Command node -CommandType Application).Source
dotnet build windows/ScreenShare.Host.csproj -c Release -p:Platform=x64
./scripts/publish-windows.ps1 -Version <version>
./scripts/test-native-ui.ps1 -LiveCapture
```

### Live checklist

Run on a signed-in desktop where Desktop Duplication works, plus a second computer.

1. Install the signed build. Start sharing. The agent stays connected.
2. Pair with the code. The guest picture is this desktop.
3. Allow control. The guest moves the pointer and types. Release returns the desktop to the host.
4. Clipboard both ways, under 4 KiB, only while that guest is the controller.
5. Chat from Windows to the guest and back.
6. Draw on the guest. The stroke appears on the other side while the pointer is down.
7. Unmute the host mic and hear it in the guest. Unmute the guest mic and hear it on Windows. Mute cuts that side immediately.
8. Record during that talk and drawing. The WebM contains the picture, the drawing, and the speech.
9. Pause and resume. End the session. The old link fails.
10. Close the app during an active share. Ports 8080 and 8090 are free. `/ready` shows `agentsConnected: 0`.

Write the date, build version, and pass or fail for each line into the GitHub Release notes.

## 11. Order of work

Do these in order. Later items depend on a host that stays connected.

1. **Startup.** Republish the host with registration, tenant, and a clear failure when either is missing. Confirm `/ready`.
2. **Live video path.** Run checklist items 1–4 and 9–10. Fix whatever fails before adding media.
3. **Chat and annotations.** Push events, name limit, Windows thread.
4. **Microphones.** Guest first, then the Windows capture and playback, then desktop audio if the engine capability is true.
5. **Recording.** Canvas plus drawings plus the mic mix.
6. **Installer and signing.** Offline engine, signed assets, release workflow.
7. **Production ops and the security pass.** Auth, alerts, rollback drill, threat-model update, external checks.
8. **Tag.** Green CI, filled-in checklist, signed zip on the GitHub Release.

## 12. Release record

For version `vX.Y.Z` the release notes include:

- The installer URL and SHA-256.
- The certificate subject used to sign the exe.
- The screen-relay version and whether desktop audio was available.
- The ten checklist lines with pass or fail.
- The rollback drill date.
- Any known limit that is still true: one controlling guest, Chrome and Edge for decode, 4 KiB clipboard, 512 MiB recording, session state stored in memory on the edge.

When those notes can be written with every checklist line passing, this plan is complete.
