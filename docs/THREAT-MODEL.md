# Tandivue threat model

Internet-facing jacxilabs deployment. One edge process, one Windows host per session.

## Assets

- Live desktop pixels and optional remote control
- Clipboard text (64 KiB default) and PNG images (2 MiB default)
- Host key (controls the session API until the agent disconnects)
- Pairing code (single-use, short TTL)
- Viewer link (capability URL; the token is in the fragment)

## Adversaries

- Someone on the internet guessing pairing codes or opening `/_agent`
- A guest who received a viewer link
- A person who can load the dashboard in a browser
- A stolen host key from a signed-in dashboard tab

## What we rely on

- The dashboard origin and the edge origin are the ones we operate.
- The person who clicks **Start sharing** is at the Windows desktop and intends to share it.
- TLS certificates on both hostnames are valid.
- `PAIRING_SERVICE_KEY` is only on the web server and the edge, not in the browser.
- `AGENT_REGISTRATION_SECRET` is only on the edge and managed Windows hosts.

## Accepted for this deployment

- A viewer link is the guest password. Anyone who has the link can watch until the session ends.
- Restarting the edge drops every session. State is in memory.
- One tenant id per gateway process.

## Out of scope

- Malware already running on the Windows host
- A stolen TLS private key
- A signed-in operator who chooses to share the wrong desktop
