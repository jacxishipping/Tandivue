import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';

const SAFE_SEGMENT = /^[a-zA-Z0-9_-]{1,80}$/;

function safeSegment(value, label = 'key') {
  if (typeof value !== 'string' || !SAFE_SEGMENT.test(value)) {
    throw Object.assign(new Error(`Invalid blob ${label}`), { status: 400 });
  }
  return value;
}

export function createBlobStore(env = process.env) {
  const ephemeral = !env.DATA_DIR;
  const root = env.DATA_DIR
    ? path.resolve(env.DATA_DIR, 'blobs')
    : path.join(os.tmpdir(), `tandivue-blobs-${randomUUID()}`);

  function resolvePath(namespace, key) {
    const ns = safeSegment(namespace, 'namespace');
    const id = safeSegment(key, 'key');
    return { dir: path.join(root, ns), filePath: path.join(root, ns, id) };
  }

  async function putStream(namespace, key, readable, maxBytes) {
    const { dir, filePath } = resolvePath(namespace, key);
    await fsp.mkdir(dir, { recursive: true });
    const tmpPath = `${filePath}.${randomUUID()}.tmp`;
    const hash = createHash('sha256');
    const out = fs.createWriteStream(tmpPath, { mode: 0o600 });
    let size = 0;

    try {
      for await (const raw of readable) {
        const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        size += chunk.length;
        if (size > maxBytes) {
          throw Object.assign(new Error('File exceeds maximum allowed size.'), { status: 413 });
        }
        hash.update(chunk);
        if (!out.write(chunk)) {
          await new Promise((resolve, reject) => {
            out.once('drain', resolve);
            out.once('error', reject);
          });
        }
      }
      await new Promise((resolve, reject) => {
        out.end(err => (err ? reject(err) : resolve()));
      });
      if (size === 0) {
        throw Object.assign(new Error('Uploaded file is empty.'), { status: 400 });
      }
      await fsp.rename(tmpPath, filePath);
      return { size, sha256: hash.digest('hex') };
    } catch (error) {
      out.destroy();
      await fsp.unlink(tmpPath).catch(() => {});
      throw error;
    }
  }

  async function openReadStream(namespace, key, rangeHeader) {
    const { filePath } = resolvePath(namespace, key);
    let stat;
    try {
      stat = await fsp.stat(filePath);
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
    const size = stat.size;
    let start = 0;
    let end = Math.max(0, size - 1);
    let partial = false;

    if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (match) {
        const s = match[1] ? Number(match[1]) : null;
        const e = match[2] ? Number(match[2]) : null;
        if (s !== null && e !== null && s <= e && e < size) {
          start = s;
          end = e;
          partial = true;
        } else if (s !== null && e === null && s < size) {
          start = s;
          end = size - 1;
          partial = true;
        } else if (s === null && e !== null && e > 0) {
          start = Math.max(0, size - e);
          end = size - 1;
          partial = true;
        }
      }
    }

    const stream = fs.createReadStream(filePath, { start, end });
    return { stream, size, start, end, partial };
  }

  async function appendChunk(namespace, key, readable, maxChunkBytes, maxTotalBytes) {
    const { dir, filePath } = resolvePath(namespace, key);
    await fsp.mkdir(dir, { recursive: true });
    const partPath = `${filePath}.part`;
    let existingSize = 0;
    try {
      existingSize = (await fsp.stat(partPath)).size;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }

    const chunks = [];
    let chunkSize = 0;
    for await (const raw of readable) {
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      chunkSize += buf.length;
      if (chunkSize > maxChunkBytes) {
        throw Object.assign(new Error('Recording chunk exceeds size limit.'), { status: 413 });
      }
      if (existingSize + chunkSize > maxTotalBytes) {
        throw Object.assign(new Error('Recording exceeds maximum allowed size.'), { status: 413 });
      }
      chunks.push(buf);
    }
    if (chunkSize === 0) {
      throw Object.assign(new Error('Recording chunk is empty.'), { status: 400 });
    }
    await fsp.appendFile(partPath, Buffer.concat(chunks), { mode: 0o600 });
    return { chunkSize, totalSize: existingSize + chunkSize };
  }

  async function finalizePart(namespace, key) {
    const { filePath } = resolvePath(namespace, key);
    const partPath = `${filePath}.part`;
    let stat;
    try {
      stat = await fsp.stat(partPath);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        throw Object.assign(new Error('No recording chunks uploaded.'), { status: 400 });
      }
      throw error;
    }
    if (stat.size === 0) {
      await fsp.unlink(partPath).catch(() => {});
      throw Object.assign(new Error('Recording is empty.'), { status: 400 });
    }
    await fsp.rename(partPath, filePath);
    return { size: stat.size };
  }

  async function removePart(namespace, key) {
    const { filePath } = resolvePath(namespace, key);
    await fsp.unlink(`${filePath}.part`).catch(err => {
      if (err?.code !== 'ENOENT') throw err;
    });
  }

  async function remove(namespace, key) {
    const { filePath } = resolvePath(namespace, key);
    await fsp.unlink(filePath).catch(err => {
      if (err?.code !== 'ENOENT') throw err;
    });
    await fsp.unlink(`${filePath}.part`).catch(err => {
      if (err?.code !== 'ENOENT') throw err;
    });
  }

  async function removeMany(namespace, keys) {
    await Promise.allSettled(keys.map(k => remove(namespace, k)));
  }

  async function close() {
    if (ephemeral) {
      await fsp.rm(root, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { root, ephemeral, putStream, appendChunk, finalizePart, removePart, openReadStream, remove, removeMany, close };
}
