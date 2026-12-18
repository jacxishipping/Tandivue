import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

type Session = { base: string; hostToken: string; id: string; token: string; link: string };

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

async function openViewer(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto(session.link);
  return page;
}

async function waitAdmitted(page: Page) {
  await expect(page.getByText('View only', { exact: true })).toBeVisible();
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
