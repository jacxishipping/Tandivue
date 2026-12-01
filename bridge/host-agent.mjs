import { pathToFileURL } from 'node:url';
import { configuredOrigin } from './origin.mjs';
import { AGENT_PATH, parseStreamFrame, rpc, streamFrame } from './agent-wire.mjs';
import { hostRegistration } from './host-identity.mjs';
import { createWindowsRichClipboard } from './windows-clipboard.mjs';
const token = process.env.HOST_TOKEN;
if (!token || token.length < 32) throw Error('HOST_TOKEN must contain at least 32 characters');
const gateway = configuredOrigin(process.env.GATEWAY_URL || process.env.PUBLIC_BRIDGE_URL, 'GATEWAY_URL');
const engine = configuredOrigin(process.env.ENGINE_URL || 'http://127.0.0.1:8080', 'ENGINE_URL');
const engineToken = process.env.ENGINE_TOKEN || '';

const { createClient } = await import('screen-relay');
const { WebSocket } = await import('ws');
const client = createClient({ url: engine, token: engineToken, timeout: 5000 });
const richClipboard = createWindowsRichClipboard();
const streams = new Map();

function gatewayWsUrl() {
  const u = new URL(gateway);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = AGENT_PATH;
  return u;
}

async function handleRpc(ws, msg) {
  const reply = (data, error, status) => ws.send(JSON.stringify({ id: msg.id, data, error, status }));
  try {
    if (msg.op === 'capabilities') {
      await client.capabilities();
      reply({});
    } else if (msg.op === 'clipboard') {
      const text = await client.clipboard();
      if (typeof text !== 'string') throw Object.assign(new Error('Clipboard returned non-text data'), { status: 503 });
      reply({ text });
    } else if (msg.op === 'setClipboard') {
      if (typeof msg.text !== 'string' || msg.text.includes('\0')) throw Object.assign(new Error('Invalid clipboard text'), { status: 400 });
      await client.setClipboard(msg.text);
      reply({ ok: true });
    } else if (msg.op === 'clipboardRich') {
      const dataBase64 = await richClipboard.readImage();
      reply(dataBase64 ? { type: 'image/png', dataBase64 } : {});
    } else if (msg.op === 'setClipboardRich') {
      if (msg.type !== 'image/png' || typeof msg.dataBase64 !== 'string') {
        throw Object.assign(new Error('Clipboard image must be a base64 PNG'), { status: 400 });
      }
      await richClipboard.writeImage(msg.dataBase64);
      reply({ ok: true });
    } else if (msg.op === 'openStream') {
      const target = new URL(msg.control ? '/stream?take=1' : '/stream?view=1', engine);
      target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
      const upstream = new WebSocket(target, ['nsl1', ...(engineToken ? [`bearer.${engineToken}`] : [])]);
      await new Promise((resolve, reject) => {
        upstream.once('open', resolve);
        upstream.once('error', reject);
      });
      streams.set(msg.peerId, upstream);
      upstream.on('message', (data, binary) => {
        if (ws.readyState === 1 && binary) ws.send(streamFrame(msg.peerId, data));
      });
      const close = () => {
        streams.delete(msg.peerId);
        if (upstream.readyState < 2) upstream.close();
      };
      upstream.on('close', close);
      upstream.on('error', close);
      reply({ ok: true });
    } else if (msg.op === 'closeStream') {
      const upstream = streams.get(msg.peerId);
      if (upstream?.readyState < 2) upstream.close();
      streams.delete(msg.peerId);
      reply({ ok: true });
    } else throw Object.assign(new Error('Unknown op'), { status: 400 });
  } catch (e) {
    reply(undefined, e.message || 'Agent error', e.status || 503);
  }
}

const pairingCode = process.env.PAIRING_CODE || '';
// The published Windows host inherits TANDIVUE_* from the user environment and does not remap them.
const { secret: agentRegistration, tenant: gatewayTenant } = hostRegistration();

function connect() {
  const protocols = ['nsl1', `bearer.${token}`];
  const headers = {};
  if (agentRegistration) headers['X-Agent-Registration-Secret'] = agentRegistration;
  const ws = new WebSocket(gatewayWsUrl(), protocols, Object.keys(headers).length ? { headers } : undefined);
  ws.on('open', () => {
    const register = { op: 'register' };
    if (gatewayTenant) register.tenantId = gatewayTenant;
    if (pairingCode) register.pairingCode = pairingCode;
    if (pairingCode || gatewayTenant) ws.send(JSON.stringify(register));
  });
  ws.on('message', async (raw, binary) => {
    if (binary) {
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      const frame = parseStreamFrame(buf);
      if (!frame) return;
      const upstream = streams.get(frame.peerId);
      if (upstream?.readyState === 1) upstream.send(frame.payload, { binary: true });
      return;
    }
    const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (msg.op && msg.id) await handleRpc(ws, msg);
  });
  ws.on('close', () => {
    for (const upstream of streams.values()) {
      if (upstream.readyState < 2) upstream.close();
    }
    streams.clear();
    setTimeout(connect, 2000);
  });
  ws.on('error', () => {});
  return ws;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ws = connect();
  console.log(`Tandivue host agent connected to ${gateway}`);
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
      ws.close();
      process.exit();
    });
  }
}