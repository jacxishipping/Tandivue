import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

type Session = { base: string; engine: string; hostToken: string; id: string; token: string; link: string };
type EngineConnection = { kind: 'view' | 'control'; inputs: { type: string; key: number; x: number; y: number; buttons: number }[]; acks: number; closed: boolean };

const session: Session = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), 'tests', 'e2e', '.session.json'), 'utf8'),
);

async function host(action?: Record<string, unknown>) {
  const response = await fetch(`${session.base}/host`, action
    ? {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.hostToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(action),
      }
    : { headers: { Authorization: `Bearer ${session.hostToken}` } });
  if (!response.ok) throw new Error(`Host command failed: ${response.status} ${await response.text()}`);
  return response.json();
}

async function engineState(): Promise<{ connections: EngineConnection[]; totalInputs: number; totalAcks: number }> {
  const response = await fetch(`${session.engine}/state`);
  if (!response.ok) throw new Error(`Engine state failed: ${response.status} ${await response.text()}`);
  return response.json();
}

async function openViewer(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto(session.link);
  return page;
}

async function waitAdmitted(page: Page) {
  await expect(page.getByText('View only', { exact: true })).toBeVisible();
}

async function waitForDecodedFrame(page: Page) {
  const canvas = page.locator('canvas');
  await expect(canvas).toHaveAttribute('width', '320');
  await expect(canvas).toHaveAttribute('height', '240');
  await expect(page.getByText(/320×240 · .* fps decoded/)).toBeVisible();
}

async function interactWithCanvas(page: Page) {
  const canvas = page.locator('canvas');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Canvas is not visible.');
  await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await page.keyboard.press('KeyA');
  await page.mouse.wheel(0, 120);
}

test.describe.configure({ mode: 'serial' });

test('an incomplete share link explains what is missing', async ({ page }) => {
  await page.goto(`/s/${session.id}`);
  await expect(page.getByRole('heading', { name: 'This link is incomplete' })).toBeVisible();
});

test('a waiting-room guest is admitted by the host', async ({ browser }) => {
  await host({ action: 'waitingRoom', enabled: true });
  const context = await browser.newContext();
  try {
    const page = await openViewer(context);
    await expect(page.getByRole('heading', { name: 'Waiting for host approval' })).toBeVisible();
    const snapshot = await host();
    expect(snapshot.lobby).toHaveLength(1);
    await host({ action: 'admit', guestId: snapshot.lobby[0].id });
    await waitAdmitted(page);
  } finally {
    await context.close();
    await host({ action: 'waitingRoom', enabled: false });
  }
});

test('chat reaches other viewers and raises an unread badge', async ({ browser }) => {
  const alice = await browser.newContext();
  const bob = await browser.newContext();
  try {
    const alicePage = await openViewer(alice);
    const bobPage = await openViewer(bob);
    await waitAdmitted(alicePage);
    await waitAdmitted(bobPage);

    await alicePage.getByRole('button', { name: 'Chat', exact: true }).click();
    await alicePage.getByLabel('Your name in this session').fill('Alice');
    await alicePage.getByPlaceholder('Write a message…').fill('hello from Alice');
    await alicePage.getByRole('button', { name: 'Send', exact: true }).click();

    const unread = bobPage.getByRole('button', { name: /Chat, \d+ unread messages/ });
    await expect(unread).toBeVisible();
    await unread.click();
    await expect(bobPage.getByText('hello from Alice')).toBeVisible();
    await expect(bobPage.getByRole('button', { name: 'Chat', exact: true })).toBeVisible();
  } finally {
    await alice.close();
    await bob.close();
  }
});

test('annotations drawn by one viewer appear for another and clear', async ({ browser }) => {
  const alice = await browser.newContext();
  const bob = await browser.newContext();
  try {
    const alicePage = await openViewer(alice);
    const bobPage = await openViewer(bob);
    await waitAdmitted(alicePage);
    await waitAdmitted(bobPage);
    const bobLayer = bobPage.getByLabel('Shared screen annotations');
    const before = await bobLayer.locator('polyline').count();

    await alicePage.getByRole('button', { name: 'Annotate' }).click();
    const layer = alicePage.getByLabel('Draw on the shared screen');
    await expect(layer).toBeVisible();
    const box = await layer.boundingBox();
    if (!box) throw new Error('Annotation layer is not visible.');
    await alicePage.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await alicePage.mouse.down();
    await alicePage.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.8, { steps: 6 });
    await alicePage.mouse.up();
    await expect(bobLayer.locator('polyline')).toHaveCount(before + 1);

    await alicePage.getByRole('button', { name: 'Clear marks' }).click();
    await expect(bobLayer.locator('polyline')).toHaveCount(0);
  } finally {
    await alice.close();
    await bob.close();
  }
});

test('a shared file appears for other viewers and downloads', async ({ browser }) => {
  await host({ action: 'files', enabled: true });
  const alice = await browser.newContext();
  const bob = await browser.newContext();
  try {
    const alicePage = await openViewer(alice);
    const bobPage = await openViewer(bob);
    await waitAdmitted(alicePage);
    await waitAdmitted(bobPage);

    await alicePage.getByRole('button', { name: 'Files', exact: true }).click();
    await alicePage.getByLabel('Choose a file to share').setInputFiles({
      name: 'e2e-note.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('shared through the gateway'),
    });
    await expect(alicePage.getByText('e2e-note.txt')).toBeVisible();

    await bobPage.getByRole('button', { name: 'Files', exact: true }).click();
    await expect(bobPage.getByText('e2e-note.txt')).toBeVisible();
    const download = bobPage.waitForEvent('download');
    await bobPage.getByRole('button', { name: 'Download', exact: true }).click();
    expect((await download).suggestedFilename()).toBe('e2e-note.txt');
  } finally {
    await alice.close();
    await bob.close();
    const snapshot = await host();
    for (const file of snapshot.files || []) await host({ action: 'deleteFile', fileId: file.id });
    await host({ action: 'files', enabled: false });
  }
});

test('the viewer decodes H.264 frames and acknowledges them', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const page = await openViewer(context);
    await waitAdmitted(page);
    await waitForDecodedFrame(page);
    const painted = await page.locator('canvas').evaluate((element: HTMLCanvasElement) => {
      const data = element.getContext('2d')?.getImageData(0, 0, element.width, element.height).data;
      let nonBlank = 0;
      if (data) for (let index = 0; index < data.length; index += 4) {
        if (data[index] || data[index + 1] || data[index + 2] || data[index + 3]) nonBlank += 1;
      }
      return nonBlank;
    });
    expect(painted).toBeGreaterThan(0);
    await expect.poll(async () => (await engineState()).totalAcks).toBeGreaterThan(0);
  } finally {
    await context.close();
  }
});

test('the viewer reconnects and resumes decoding after the engine drops', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const page = await openViewer(context);
    await waitAdmitted(page);
    await waitForDecodedFrame(page);
    const before = await engineState();
    const dropped = await fetch(`${session.engine}/drop`, { method: 'POST' });
    expect(dropped.ok).toBe(true);
    await expect.poll(async () => (await engineState()).connections.length).toBeGreaterThan(before.connections.length);
    await waitForDecodedFrame(page);
    await expect.poll(async () => (await engineState()).totalAcks).toBeGreaterThan(before.totalAcks);
  } finally {
    await context.close();
  }
});

test('view-only viewers cannot send input to the engine', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const page = await openViewer(context);
    await waitAdmitted(page);
    await waitForDecodedFrame(page);
    const before = await engineState();
    await interactWithCanvas(page);
    await page.waitForTimeout(500);
    const after = await engineState();
    expect(after.totalInputs).toBe(before.totalInputs);
    expect(after.totalAcks).toBeGreaterThan(before.totalAcks);
  } finally {
    await context.close();
  }
});

test('requesting control hands the viewer a generation and forwards input', async ({ browser }) => {
  await host({ action: 'permission', control: true });
  const context = await browser.newContext();
  try {
    const page = await openViewer(context);
    await waitAdmitted(page);
    await waitForDecodedFrame(page);
    await page.getByRole('button', { name: 'Request control' }).click();
    await expect(page.getByText('Controlling', { exact: true })).toBeVisible();
    await waitForDecodedFrame(page);
    await interactWithCanvas(page);
    await expect.poll(async () => {
      const state = await engineState();
      return state.connections.filter((connection) => connection.kind === 'control')
        .reduce((sum, connection) => sum + connection.inputs.length, 0);
    }).toBeGreaterThan(0);
    const types = (await engineState()).connections
      .filter((connection) => connection.kind === 'control')
      .flatMap((connection) => connection.inputs.map((input) => input.type));
    expect(types).toEqual(expect.arrayContaining(['pointerMove', 'buttonDown', 'keyDown']));
  } finally {
    await context.close();
    await host({ action: 'permission', control: false });
  }
});
