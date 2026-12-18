// Regenerates fixtures/stream-320x240.json for the stream E2E tests.
//
// The gateway has no H.264 encoder, so the fixture is produced once with the
// browser's WebCodecs VideoEncoder (Annex B output) and committed. Run:
//   npx playwright install chromium
//   node tests/e2e/make-stream-fixture.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('../..', import.meta.url));
const outputFile = path.join(root, 'tests', 'e2e', 'fixtures', 'stream-320x240.json');
const width = 320;
const height = 240;
const frameCount = 8;

const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><title>stream fixture</title>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const result = await page.evaluate(async ({ width, height, frameCount }) => {
    if (!('VideoEncoder' in window)) throw new Error('This browser does not expose VideoEncoder.');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    const config = {
      codec: 'avc1.42001E',
      width,
      height,
      bitrate: 400_000,
      framerate: 15,
      latencyMode: 'realtime',
      avc: { format: 'annexb' },
    };
    const support = await VideoEncoder.isConfigSupported(config);
    if (!support.supported) throw new Error('This browser cannot encode H.264 Annex B.');

    const chunks = [];
    let failure = null;
    const encoder = new VideoEncoder({
      output: (chunk) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        chunks.push({ key: chunk.type === 'key', timestamp: chunk.timestamp, data: Array.from(data) });
      },
      error: (error) => { failure = error; },
    });
    encoder.configure(config);
    for (let index = 0; index < frameCount; index++) {
      context.fillStyle = ['#123b6d', '#1c5a3a', '#6d3b12', '#4a1c5a'][index % 4];
      context.fillRect(0, 0, width, height);
      context.fillStyle = '#f5f7fa';
      context.fillRect(20 + index * 28, 60, 80, 60);
      context.fillStyle = '#ffb020';
      context.beginPath();
      context.arc(80 + index * 24, 170, 24, 0, Math.PI * 2);
      context.fill();
      const frame = new VideoFrame(canvas, { timestamp: index * 33_333, duration: 33_333 });
      encoder.encode(frame, { keyFrame: index === 0 });
      frame.close();
      if (failure) throw failure;
    }
    await encoder.flush();
    encoder.close();
    if (failure) throw failure;
    if (!chunks.length) throw new Error('The encoder produced no chunks.');
    return chunks.map((chunk) => ({
      key: chunk.key,
      timestamp: chunk.timestamp,
      data: btoa(String.fromCharCode(...chunk.data)),
    }));
  }, { width, height, frameCount });

  const frames = result.map((frame) => ({ ...frame, data: Buffer.from(frame.data, 'base64') }));
  const keyframe = frames.find((frame) => frame.key);
  if (!keyframe) throw new Error('No keyframe was produced.');
  const nalTypes = [];
  for (let index = 0; index + 4 < keyframe.data.length; index++) {
    if (keyframe.data[index] === 0 && keyframe.data[index + 1] === 0 && keyframe.data[index + 2] === 1) {
      nalTypes.push(keyframe.data[index + 3] & 31);
    }
  }
  if (!nalTypes.includes(7) || !nalTypes.includes(8)) throw new Error(`Keyframe is missing SPS/PPS (NAL types: ${nalTypes.join(',')}).`);

  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  fs.writeFileSync(outputFile, `${JSON.stringify({
    width,
    height,
    codec: 'avc1.42001E',
    frames: result,
  }, null, 2)}\n`);
  console.log(`Wrote ${frames.length} frames (${frames.filter((frame) => frame.key).length} keyframes) to ${outputFile}`);
} finally {
  await browser.close();
  server.close();
}
