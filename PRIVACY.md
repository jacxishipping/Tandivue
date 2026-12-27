# Privacy

Tandivue does not contain advertising, analytics, or telemetry.

The Windows host and browser connect only to the services explicitly configured by the operator, including:

- the Tandivue web application;
- the configured session gateway;
- optional WebRTC STUN/TURN infrastructure; and
- optional update/download infrastructure used to obtain a release.

Screen pixels, remote-control input, call media, chat, annotations, shared files, and clipboard data are sent only for an active session through the configured gateway. Session links carry capability tokens that must be kept private. Cloud recording is activated only through an explicit user action.

The edge gateway keeps active session state in memory and may retain configured session history and recordings on its operator-managed storage. Gateway security and audit logs do not intentionally store raw host keys or pairing codes.

The Windows application stores non-secret connection preferences under the user's local Tandivue application-data folder. It does not store the host key or engine token in that preferences file.

Release artifacts record build metadata such as product version, source commit, bundled runtime version, and signature status. They do not include session or user secrets.
