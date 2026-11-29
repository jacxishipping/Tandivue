import { randomUUID } from 'node:crypto';

/** JSON RPC + binary stream relay between edge gateway and host agent. */
export const AGENT_PATH = '/_agent';
const ID_LEN = 36;

export function streamFrame(peerId, payload) {
  if (peerId.length !== ID_LEN) throw Error('bad peer id');
  const head = Buffer.alloc(1 + ID_LEN);
  head[0] = 1;
  head.write(peerId, 1, ID_LEN, 'ascii');
  return Buffer.concat([head, Buffer.isBuffer(payload) ? payload : Buffer.from(payload)]);
}

export function parseStreamFrame(data) {
  if (!Buffer.isBuffer(data) || data.length < 1 + ID_LEN || data[0] !== 1) return null;
  const peerId = data.toString('ascii', 1, 1 + ID_LEN);
  return { peerId, payload: data.subarray(1 + ID_LEN) };
}

export function rpc(ws, op, payload = {}) {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(Object.assign(new Error('Agent RPC timed out'), { status: 503 }));
    }, 12000);
    function onMessage(raw) {
      if (!Buffer.isBuffer(raw)) return;
      try {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.id !== id) return;
        clearTimeout(timer);
        ws.off('message', onMessage);
        if (msg.error) reject(Object.assign(new Error(msg.error), { status: msg.status || 503 }));
        else resolve(msg.data);
      } catch { /* ignore binary */ }
    }
    ws.on('message', onMessage);
    ws.send(JSON.stringify({ id, op, ...payload }));
  });
}