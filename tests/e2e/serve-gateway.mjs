// Fixture gateway for browser E2E tests.
//
// Starts a real gateway (bridge/server.mjs) against a stub screen-relay engine,
// opens one share session, and writes the connection details to .session.json
// so specs can drive the host API and open the viewer link.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { createGateway } from '../../bridge/server.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const sessionFile = path.join(root, 'tests', 'e2e', '.session.json');
const hostToken = 'h'.repeat(64);
const engineToken = 'e'.repeat(64);
const webOrigin = process.env.E2E_WEB_ORIGIN || 'http://localhost:3100';
const gatewayPort = Number(process.env.E2E_GATEWAY_PORT || 8090);

fs.rmSync(sessionFile, { force: true });

const engine = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.headers.authorization !== `Bearer ${engineToken}`) {
    res.writeHead(401).end('{}');
    return;
  }
  if (req.url === '/capabilities') {
    res.end('{}');
    return;
  }
  res.writeHead(404).end('{}');
});
const engineWss = new WebSocketServer({ server: engine });
engineWss.on('connection', (socket) => socket.on('error', () => {}));

await new Promise((resolve) => engine.listen(0, '127.0.0.1', resolve));

const gateway = await createGateway({
  HOST_TOKEN: hostToken,
  ENGINE_TOKEN: engineToken,
  ENGINE_URL: `http://127.0.0.1:${engine.address().port}`,
  WEB_ORIGIN: webOrigin,
  PUBLIC_BRIDGE_URL: `http://127.0.0.1:${gatewayPort}`,
});
await new Promise((resolve) => gateway.server.listen(gatewayPort, '127.0.0.1', resolve));

const base = `http://127.0.0.1:${gatewayPort}`;
const started = await fetch(`${base}/host`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${hostToken}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'start' }),
});
if (!started.ok) throw new Error(`Could not start the E2E session: ${started.status} ${await started.text()}`);
const session = await started.json();
const token = new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');

fs.writeFileSync(
  sessionFile,
  JSON.stringify({ base, hostToken, id: session.id, token, link: session.link }, null, 2),
);
console.log(`E2E gateway ready at ${base} (session ${session.id})`);

async function shutdown() {
  fs.rmSync(sessionFile, { force: true });
  try { await gateway.close(); } catch {}
  try { engineWss.close(); } catch {}
  engine.closeAllConnections();
  engine.close();
  process.exit(0);
}
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
