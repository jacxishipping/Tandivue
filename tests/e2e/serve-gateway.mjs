// Fixture gateway for browser E2E tests.
//
// Starts a real gateway (bridge/server.mjs) against a stub screen-relay engine,
// opens one share session, and writes the connection details to .session.json
// so specs can drive the host API and open the viewer link. The stub engine
// streams a committed H.264 fixture and records viewer input/ack traffic,
// exposed to specs through GET /state on the engine origin.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { createGateway } from '../../bridge/server.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const sessionFile = path.join(root, 'tests', 'e2e', '.session.json');
const fixture = JSON.parse(fs.readFileSync(path.join(root, 'tests', 'e2e', 'fixtures', 'stream-320x240.json'), 'utf8'));
const hostToken = 'h'.repeat(64);
const engineToken = 'e'.repeat(64);
const webOrigin = process.env.E2E_WEB_ORIGIN || 'http://localhost:3100';
const gatewayPort = Number(process.env.E2E_GATEWAY_PORT || 8090);

fs.rmSync(sessionFile, { force: true });

// screen-relay wire format (see screen-relay/dist/protocol): a 20-byte header
// followed by the payload. Frame payloads carry width, height, timestamp, then
// Annex B H.264 data.
const MAGIC = 1314081841;
const MESSAGE = { frame: 1, ack: 2, input: 3, controlReady: 4 };
const INPUT_TYPES = { 1: 'keyDown', 2: 'keyUp', 3: 'pointerMove', 4: 'buttonDown', 5: 'buttonUp', 6: 'wheel', 7: 'releaseAll', 8: 'text' };
const connections = [];

function header(type, generation, sequence, payloadLength, flags = 0) {
  const bytes = Buffer.alloc(20 + payloadLength);
  bytes.writeUInt32BE(MAGIC, 0);
  bytes.writeUInt8(1, 4);
  bytes.writeUInt8(type, 5);
  bytes.writeUInt16BE(flags, 6);
  bytes.writeUInt32BE(generation, 8);
  bytes.writeUInt32BE(sequence, 12);
  bytes.writeUInt32BE(payloadLength, 16);
  return bytes;
}

function controlReadyMessage(generation) {
  const bytes = header(MESSAGE.controlReady, generation, 0, 4);
  bytes.writeUInt16BE(fixture.width, 20);
  bytes.writeUInt16BE(fixture.height, 22);
  return bytes;
}

function frameMessage(generation, sequence, timestamp, frame) {
  const data = Buffer.from(frame.data, 'base64');
  const bytes = header(MESSAGE.frame, generation, sequence, 12 + data.length, frame.key ? 1 : 0);
  bytes.writeUInt16BE(fixture.width, 20);
  bytes.writeUInt16BE(fixture.height, 22);
  bytes.writeBigUInt64BE(BigInt(timestamp), 24);
  data.copy(bytes, 32);
  return bytes;
}

function recordInput(connection, data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const type = view.getUint8(20);
  connection.inputs.push({
    type: INPUT_TYPES[type] || type,
    key: view.getUint16(22),
    x: view.getUint16(28),
    y: view.getUint16(30),
    buttons: view.getUint16(32),
  });
  if (connection.inputs.length > 500) connection.inputs.shift();
}

function streamFrames(socket, connection) {
  const generation = 1;
  let sequence = 0;
  let timestamp = 0;
  let index = 0;
  if (connection.kind === 'control') socket.send(controlReadyMessage(generation));
  const timer = setInterval(() => {
    if (socket.readyState !== socket.OPEN) return;
    const frame = fixture.frames[index % fixture.frames.length];
    sequence += 1;
    timestamp += 33_333;
    socket.send(frameMessage(generation, sequence, timestamp, frame));
    index += 1;
  }, 100);
  return timer;
}

const engine = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/state') {
    const publicConnections = connections.map(({ kind, inputs, acks, closed }) => ({ kind, inputs, acks, closed }));
    res.end(JSON.stringify({
      connections: publicConnections,
      totalInputs: publicConnections.reduce((sum, connection) => sum + connection.inputs.length, 0),
      totalAcks: publicConnections.reduce((sum, connection) => sum + connection.acks, 0),
    }));
    return;
  }
  if (req.url === '/drop' && req.method === 'POST') {
    let dropped = 0;
    for (const client of engineWss.clients) {
      client.terminate();
      dropped += 1;
    }
    res.end(JSON.stringify({ dropped }));
    return;
  }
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
engineWss.on('connection', (socket, req) => {
  const url = new URL(req.url || '/', 'http://engine');
  const connection = { kind: url.searchParams.get('take') === '1' ? 'control' : 'view', inputs: [], acks: 0, closed: false };
  connections.push(connection);
  const timer = streamFrames(socket, connection);
  socket.on('message', (data, binary) => {
    if (!binary || data.length < 20) return;
    const type = data[5];
    if (type === MESSAGE.ack) connection.acks += 1;
    else if (type === MESSAGE.input) recordInput(connection, data);
  });
  socket.on('close', () => { connection.closed = true; clearInterval(timer); });
  socket.on('error', () => { connection.closed = true; clearInterval(timer); });
});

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
  JSON.stringify({ base, engine: `http://127.0.0.1:${engine.address().port}`, hostToken, id: session.id, token, link: session.link }, null, 2),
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
