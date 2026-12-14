import { expect, test, type Page } from '@playwright/test';
import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';
import { enterEditing, expectPanelSpacing, openToolbarMenu } from './editing-helpers';
import { parseEmbedConfigureRequest, parseEmbedSaveResult, parseEmbedGetFileRequest, parseEmbedUpdateFileRequest } from '../src/common/embed-protocol';

interface EmbedMessage {
  type: string; requestId?: string; fileRequestId?: string; viewer?: string; ok?: boolean;
  file?: File; error?: { code: string; message: string }; supported?: string[]; enabled?: string[];
  revision?: number; dirty?: boolean;
}
type EmbedWindow = typeof window & { embedMessages: EmbedMessage[] };

const parentOrigin = 'http://localhost:5174';
const viewerOrigin = 'http://localhost:5173';

async function draftSnapshot(page: Page, fileRequestId = 'edited-file') {
  const requestId = `snapshot-${crypto.randomUUID()}`;
  await sendMessage(page, { type: 'get-file', requestId, fileRequestId });
  expect(await waitMessage(page, 'get-file-result', requestId)).toMatchObject({ ok: true, fileRequestId });
  return page.evaluate(async requestId => {
    const message = (window as EmbedWindow).embedMessages.find(message => message.requestId === requestId && message.type === 'get-file-result')!;
    return { revision: message.revision!, dirty: message.dirty!, name: message.file!.name, type: message.file!.type,
      bytes: [...new Uint8Array(await message.file!.arrayBuffer())] };
  }, requestId);
}

test('host snapshots and revision-checked AI updates preserve newer local edits without saving', async ({ page }) => {
  await startEditingEmbed(page, { markdown: ['source'], tree: ['source'] });
  await openEmbeddedFile(page, 'draft.md', Buffer.from('# Original'));
  const session = page.frameLocator('iframe').locator('source-editor');
  await enterEditing(session);
  const editor = session.getByRole('textbox', { name: 'Source editor', exact: true });
  await editor.fill('# Local draft');
  const first = await draftSnapshot(page);
  expect(first).toMatchObject({ dirty: true, name: 'draft.md' });
  expect(Buffer.from(first.bytes).toString()).toBe('# Local draft');
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await expect(session.getByText('Unsaved changes', { exact: true })).toBeVisible();
  await editor.press('End');
  await page.keyboard.insertText(' newer');
  await sendMessage(page, { type: 'update-file', requestId: 'stale-ai', fileRequestId: 'edited-file',
    baseRevision: first.revision, data: new TextEncoder().encode('# Stale AI'), name: 'draft.md' });
  expect(await waitMessage(page, 'update-file-result', 'stale-ai')).toMatchObject({ ok: false, error: { code: 'revision-conflict' } });
  await expect(editor).toContainText('newer');
  const second = await draftSnapshot(page);
  expect(second.revision).toBeGreaterThan(first.revision);
  await page.locator('iframe').evaluate((iframe: HTMLIFrameElement, revision) => {
    iframe.contentWindow!.postMessage({ protocol: 'webexplorer', version: 1, type: 'update-file', requestId: 'ai',
      fileRequestId: 'edited-file', baseRevision: revision, file: new File(['# AI revision'], 'draft.md', { type: 'text/markdown' }) }, 'http://localhost:5173');
  }, second.revision);
  const accepted = await waitMessage(page, 'update-file-result', 'ai');
  expect(accepted).toMatchObject({ ok: true, dirty: false, fileRequestId: 'edited-file' });
  expect(accepted.revision).toBeGreaterThan(second.revision);
  await expect(page.frameLocator('iframe').locator('markdown-viewer')).toContainText('AI revision', { timeout: 15000 });
  const updated = await draftSnapshot(page);
  expect(updated).toMatchObject({ dirty: false, revision: accepted.revision });
  expect(Buffer.from(updated.bytes).toString()).toBe('# AI revision');
  await enterEditing(session);
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await editor.fill('# After AI');
  const third = await draftSnapshot(page);
  expect(third.revision).toBeGreaterThan(updated.revision);
  expect(await page.evaluate(() => (window as EmbedWindow).embedMessages.filter(message => message.type === 'save-request'))).toEqual([]);
  expect(await page.evaluate(() => (window as EmbedWindow).embedMessages.filter(message => message.type === 'file-changed')
    .map(message => message.revision))).toContain(third.revision);
});

test('snapshots retain invalid text and pending cells without changing the saved baseline', async ({ page }) => {
  await startEditingEmbed(page, { tree: ['source'], csv: ['cells'], excel: ['cells'] });
  await openEmbeddedFile(page, 'draft.json', Buffer.from('{"value":1}'));
  const source = page.frameLocator('iframe').locator('source-editor');
  await enterEditing(source);
  await source.getByRole('textbox', { name: 'Source editor', exact: true }).fill('{unfinished');
  expect(Buffer.from((await draftSnapshot(page)).bytes).toString()).toBe('{unfinished');
  await source.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(source.getByText('No unsaved changes', { exact: true })).toBeVisible();
  await openEmbeddedFile(page, 'cells.csv', Buffer.from('name,value\nfirst,old\n'), 'csv');
  const table = page.frameLocator('iframe').locator('table-editor');
  await enterEditing(table);
  const cell = table.getByRole('textbox', { name: 'B2', exact: true });
  await cell.fill('pending without blur');
  const pending = await draftSnapshot(page, 'csv');
  expect(Buffer.from(pending.bytes).toString()).toBe('name,value\nfirst,pending without blur\n');
  await expect(cell).toBeFocused();
  await expect(cell).toHaveValue('pending without blur');
  await expect(table.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await table.getByRole('button', { name: 'Save As', exact: true }).click();
  const saved = await savedPayload(page);
  expect(saved.bytes).toEqual(pending.bytes);
  await acknowledge(page, saved);
  await expect(table.getByText('No unsaved changes', { exact: true })).toBeVisible();
  await sendMessage(page, { type: 'configure', requestId: 'snapshot-read-only', editing: { enabled: false } });
  expect(await waitMessage(page, 'configure-result', 'snapshot-read-only')).toMatchObject({ ok: true });
  await expect(table).toHaveCount(0);
  const readonly = await draftSnapshot(page, 'csv');
  expect(readonly.bytes).toEqual(saved.bytes);
  await sendMessage(page, { type: 'configure', requestId: 'snapshot-edit-again', editing: { enabled: true } });
  expect(await waitMessage(page, 'configure-result', 'snapshot-edit-again')).toMatchObject({ ok: true });
  await enterEditing(table);
  await expect(cell).toHaveValue('pending without blur');
  await cell.fill('after re-enabling');
  const resumed = await draftSnapshot(page, 'csv');
  expect(Buffer.from(resumed.bytes).toString()).toBe('name,value\nfirst,after re-enabling\n');
  expect(resumed.revision).toBeGreaterThan(readonly.revision);
});

test('invalid numeric snapshots fail without committing or losing the pending cell', async ({ page }) => {
  await startEditingEmbed(page, { excel: ['cells'] });
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['value'], [2]]), 'Main');
  await openEmbeddedFile(page, 'number.xlsx', Buffer.from(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })));
  const session = page.frameLocator('iframe').locator('table-editor');
  await enterEditing(session);
  const cell = session.getByRole('textbox', { name: 'A2', exact: true });
  await cell.fill('NaN');
  await sendMessage(page, { type: 'get-file', requestId: 'invalid-number', fileRequestId: 'edited-file' });
  expect(await waitMessage(page, 'get-file-result', 'invalid-number')).toMatchObject({ ok: false, error: { code: 'snapshot-failed' } });
  await expect(cell).toHaveValue('NaN');
  await expect(cell).toBeFocused();
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await cell.fill('3');
  const snapshot = await draftSnapshot(page);
  expect(XLSX.read(Buffer.from(snapshot.bytes), { type: 'buffer' }).Sheets.Main.A2.v).toBe(3);
  await expect(cell).toBeFocused();
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

test('asynchronous snapshots reject concurrent mutations instead of returning stale revisions', async ({ page }) => {
  await startEditingEmbed(page, { image: ['rotate'] });
  await openEmbeddedFile(page, 'test.png', await readFile(new URL('./fixtures/test.png', import.meta.url)));
  const session = page.frameLocator('iframe').locator('image-editor');
  await enterEditing(session);
  const rotate = session.getByRole('button', { name: 'Rotate right', exact: true });
  await rotate.click();
  await session.evaluate(() => {
    const native = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) {
      HTMLCanvasElement.prototype.toBlob = native;
      native.call(this, blob => {
        (window as typeof window & { releaseSnapshot?: () => void }).releaseSnapshot = () => callback(blob);
      }, type, quality);
    };
  });
  await sendMessage(page, { type: 'get-file', requestId: 'slow-snapshot', fileRequestId: 'edited-file' });
  await expect.poll(() => session.evaluate(() => !!(window as typeof window & { releaseSnapshot?: () => void }).releaseSnapshot)).toBe(true);
  await sendMessage(page, { type: 'update-file', requestId: 'concurrent-update', fileRequestId: 'edited-file',
    baseRevision: 0, data: new Uint8Array(), name: 'test.png' });
  expect(await waitMessage(page, 'update-file-result', 'concurrent-update')).toMatchObject({ ok: false, error: { code: 'editing-busy' } });
  await rotate.click();
  await session.evaluate(() => (window as typeof window & { releaseSnapshot?: () => void }).releaseSnapshot!());
  expect(await waitMessage(page, 'get-file-result', 'slow-snapshot')).toMatchObject({ ok: false, error: { code: 'revision-conflict' } });
  expect((await draftSnapshot(page)).dirty).toBe(true);
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
});

test('synchronization validates envelopes, rejects other file sessions and keeps read-only snapshots available', async ({ page }) => {
  const envelope = { protocol: 'webexplorer', version: 1, requestId: 'parse', fileRequestId: 'file' };
  for (const fileRequestId of ['', 5, null]) {
    expect(() => parseEmbedGetFileRequest({ ...envelope, type: 'get-file', fileRequestId })).toThrow();
  }
  for (const baseRevision of [-1, 0.5, '0', NaN, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => parseEmbedUpdateFileRequest({ ...envelope, type: 'update-file', baseRevision, data: new Uint8Array(), name: 'x.csv' })).toThrow();
  }
  await mountEmbed(page, new URLSearchParams({ embed: '1', parentOrigin }));
  await waitMessage(page, 'ready');
  await sendMessage(page, { type: 'get-file', requestId: 'empty', fileRequestId: 'missing' });
  expect(await waitMessage(page, 'get-file-result', 'empty')).toMatchObject({ ok: false, error: { code: 'no-file' } });
  await openEmbeddedFile(page, 'read.csv', Buffer.from('one,two\n1,2\n'));
  await expect(page.frameLocator('iframe').locator('csv-viewer, excel-viewer')).toBeVisible({ timeout: 15000 });
  const snapshot = await draftSnapshot(page);
  expect(Buffer.from(snapshot.bytes).toString()).toBe('one,two\n1,2\n');
  expect(snapshot).toMatchObject({ dirty: false, revision: 0 });
  await sendMessage(page, { type: 'get-file', requestId: 'wrong-file', fileRequestId: 'other' });
  expect(await waitMessage(page, 'get-file-result', 'wrong-file')).toMatchObject({ ok: false, error: { code: 'revision-conflict' } });
  await sendMessage(page, { type: 'update-file', requestId: 'missing-revision', fileRequestId: 'edited-file', data: new Uint8Array(), name: 'read.csv' });
  expect(await waitMessage(page, 'update-file-result', 'missing-revision')).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
  const frame = page.frames().find(frame => frame.url().startsWith(viewerOrigin))!;
  await frame.evaluate(({ parentOrigin }) => {
    for (const [source, origin] of [[window, parentOrigin], [window.parent, 'https://wrong.example']] as const) {
      window.dispatchEvent(new MessageEvent('message', { source, origin, data: {
        protocol: 'webexplorer', version: 1, type: 'update-file', requestId: 'spoofed-update',
        fileRequestId: 'edited-file', baseRevision: 0, data: new TextEncoder().encode('spoof'), name: 'read.csv',
      } }));
    }
  }, { parentOrigin });
  expect((await draftSnapshot(page)).bytes).toEqual(snapshot.bytes);
  expect(await page.evaluate(() => (window as EmbedWindow).embedMessages.filter(message => message.requestId === 'spoofed-update'))).toEqual([]);
});

test('embedded shared toolbar sticks to the iframe top with accessible compact actions', async ({ page }) => {
  await startEditingEmbed(page);
  await page.locator('iframe').evaluate(element => { element.style.width = '375px'; element.style.height = '500px'; });
  await openEmbeddedFile(page, 'long.md', Buffer.from('# Embedded document\n\n' + 'A paragraph.\n\n'.repeat(150)));
  const frame = page.frameLocator('iframe');
  const toolbar = frame.getByRole('toolbar', { name: 'File viewer', exact: true });
  await toolbar.getByRole('combobox', { name: 'View mode', exact: true }).selectOption('preview');
  await expect(frame.locator('markdown-viewer .markdown-container')).toContainText('Embedded document', { timeout: 15000 });
  await toolbar.evaluate(element => element.ownerDocument.defaultView!.scrollTo(0, 500));
  await expect.poll(() => toolbar.evaluate(element => element.ownerDocument.defaultView!.scrollY)).toBeGreaterThan(400);
  await expect.poll(() => toolbar.evaluate(element => element.getBoundingClientRect().top)).toBe(0);
  await expect(frame.locator('page-header')).toHaveCount(0);
  await openToolbarMenu(toolbar, 'Actions');
  await toolbar.getByRole('button', { name: 'Edit', exact: true }).click();
  await openToolbarMenu(toolbar, 'Actions');
  await expect(toolbar.getByRole('button', { name: 'Exit', exact: true })).toBeVisible();
  await expect.poll(() => toolbar.evaluate(element => element.getBoundingClientRect().top)).toBe(0);
});

test('embedded Flow side panes stick below the toolbar without a page-header offset', async ({ page }) => {
  await startEditingEmbed(page);
  await page.locator('iframe').evaluate(element => { element.style.height = '500px'; });
  await openEmbeddedFile(page, 'long.flow', Buffer.from(`flow 1;
entry Main;
workflow Main() {
${Array.from({ length: 30 }, (_, index) => `let value${index} = ${index};`).join('\n')}
yield null;
}`));
  const frame = page.frameLocator('iframe');
  const session = frame.locator('source-editor');
  await enterEditing(session);
  await expect(frame.locator('flow-editor svg')).toBeVisible({ timeout: 15000 });
  const toolbar = frame.getByRole('toolbar', { name: 'File viewer', exact: true });
  await toolbar.evaluate(element => element.ownerDocument.defaultView!.scrollTo(0, 400));
  await expect.poll(() => toolbar.evaluate(element => element.ownerDocument.defaultView!.scrollY)).toBeGreaterThan(300);
  for (const name of ['Node types', 'Node properties']) {
    const pane = frame.getByRole('complementary', { name, exact: true });
    await expectPanelSpacing(pane, toolbar);
  }
});

test('embedded PDF fills the iframe and resizes without a blank sidebar', async ({ page }) => {
  await mountEmbed(page, new URLSearchParams({ embed: '1', parentOrigin }));
  const iframe = page.locator('iframe');
  await iframe.evaluate(element => {
    element.style.width = '720px';
    element.style.height = '480px';
    element.style.border = '0';
  });
  await page.waitForFunction(() => (window as typeof window & {
    embedMessages?: Array<{ type?: string }>;
  }).embedMessages?.some(message => message.type === 'ready'));
  const bytes = await readFile(new URL('./fixtures/test.pdf', import.meta.url));
  await iframe.evaluate((element: HTMLIFrameElement, bytes) => {
    const data = new Uint8Array(bytes);
    element.contentWindow?.postMessage({
      protocol: 'webexplorer', version: 1, type: 'open-file', requestId: 'pdf-layout',
      data, name: 'test.pdf', mimeType: 'application/pdf',
    }, 'http://localhost:5173', [data.buffer]);
  }, [...bytes]);

  const frame = page.frameLocator('iframe');
  const pages = frame.locator('pdf-viewer pdf-pages');
  await expect(pages.locator('canvas').first()).toBeVisible({ timeout: 15000 });
  await expect(frame.locator('pdf-viewer .pdf-sidebar')).toBeHidden();
  await expect(pages).toHaveCSS('width', '720px');
  await expect.poll(async () => pages.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return Math.abs(bounds.bottom - window.innerHeight);
  })).toBeLessThanOrEqual(1);

  await iframe.evaluate(element => {
    element.style.width = '640px';
    element.style.height = '600px';
  });
  await expect(pages).toHaveCSS('width', '640px');
  await expect.poll(async () => pages.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return Math.abs(bounds.bottom - window.innerHeight);
  })).toBeLessThanOrEqual(1);
});

async function mountEmbed(page: Page, query: URLSearchParams) {
  await page.goto(parentOrigin);
  await page.evaluate(({ src, viewerOrigin }) => {
    (window as typeof window & { embedMessages: unknown[] }).embedMessages = [];
    window.addEventListener('message', event => {
      if (event.origin === viewerOrigin) {
        (window as typeof window & { embedMessages: unknown[] }).embedMessages.push(event.data);
      }
    });
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'width:1000px;height:760px;border:0';
    iframe.src = src;
    document.body.append(iframe);
  }, { src: `${viewerOrigin}/?${query}`, viewerOrigin });
}

async function startEditingEmbed(page: Page, viewers?: Record<string, string[]>) {
  await mountEmbed(page, new URLSearchParams({ embed: '1', parentOrigin, lang: 'en-US' }));
  await waitMessage(page, 'ready');
  await sendMessage(page, { type: 'configure', requestId: 'enable', editing: { enabled: true, ...(viewers ? { viewers } : {}) } });
  expect((await waitMessage(page, 'configure-result', 'enable')).ok).toBe(true);
}

async function sendMessage(page: Page, message: Record<string, unknown>) {
  await page.locator('iframe').evaluate((iframe: HTMLIFrameElement, message) => {
    iframe.contentWindow!.postMessage({ protocol: 'webexplorer', version: 1, ...message }, 'http://localhost:5173');
  }, message);
}

async function waitMessage(page: Page, type: string, requestId?: string) {
  await expect.poll(() => page.evaluate(({ type, requestId }) => (window as EmbedWindow).embedMessages
    .some(message => message.type === type && (!requestId || message.requestId === requestId)), { type, requestId }),
  { timeout: 15000 }).toBe(true);
  return page.evaluate(({ type, requestId }) => (window as EmbedWindow).embedMessages
    .filter(message => message.type === type && (!requestId || message.requestId === requestId)).at(-1)!, { type, requestId });
}

async function openEmbeddedFile(page: Page, name: string, bytes: Buffer, requestId = 'edited-file') {
  await page.locator('iframe').evaluate((iframe: HTMLIFrameElement, { name, bytes, requestId }) => {
    iframe.contentWindow!.postMessage({ protocol: 'webexplorer', version: 1, type: 'open-file', requestId,
      file: new File([new Uint8Array(bytes)], name) }, 'http://localhost:5173');
  }, { name, bytes: [...bytes], requestId });
  expect((await waitMessage(page, 'open-file-result', requestId)).ok).toBe(true);
}

async function savedPayload(page: Page, count = 1) {
  await expect.poll(() => page.evaluate(() => (window as EmbedWindow).embedMessages
    .filter(message => message.type === 'save-request').length), { timeout: 15000 }).toBe(count);
  return page.evaluate(async () => {
    const message = (window as EmbedWindow).embedMessages.filter(message => message.type === 'save-request').at(-1)!;
    const file = message.file!;
    return { requestId: message.requestId!, fileRequestId: message.fileRequestId!, viewer: message.viewer, revision: message.revision,
      isFile: file instanceof File, name: file.name, type: file.type, bytes: [...new Uint8Array(await file.arrayBuffer())] };
  });
}

async function acknowledge(page: Page, save: { requestId: string; fileRequestId: string }, ok = true) {
  await sendMessage(page, { type: 'save-result', requestId: save.requestId, fileRequestId: save.fileRequestId, ok,
    ...(!ok ? { error: { message: 'Host write failed' } } : {}) });
}

test('editing configuration and save acknowledgments validate atomically', () => {
  const configure = (values: Record<string, unknown>) => parseEmbedConfigureRequest({
    protocol: 'webexplorer', version: 1, type: 'configure', requestId: 'config', ...values,
  });
  expect(configure({ styles: {} })).toEqual({ requestId: 'config', styles: {} });
  expect(configure({ editing: { enabled: true, viewers: { image: ['crop'], flow: ['flow-visual'] } } }).editing)
    .toEqual({ enabled: true, viewers: { image: ['crop'], flow: ['flow-visual'] } });
  for (const editing of [{}, [], { enabled: 'true' }, { enabled: true, unknown: true },
    { enabled: true, viewers: [] }, { enabled: true, viewers: { missing: [] } },
    { enabled: true, viewers: { image: ['source', 'source'] } }, { enabled: true, viewers: { pdf: ['source'] } },
    { enabled: true, viewers: { flow: 'source' } }]) expect(() => configure({ editing })).toThrow();
  expect(() => configure({})).toThrow();
  expect(() => configure({ styles: { text: '#ffffff' }, editing: { enabled: true, viewers: { image: ['wrong'] } } })).toThrow();
  const save = { protocol: 'webexplorer', version: 1, type: 'save-result', requestId: 'save', fileRequestId: 'file', ok: true };
  expect(parseEmbedSaveResult(save)).toMatchObject({ requestId: 'save', fileRequestId: 'file', ok: true });
  for (const change of [{ fileRequestId: '' }, { ok: 'true' }, { ok: false }, { ok: false, error: { message: '' } },
    { ok: false, error: { message: 'x'.repeat(1001) } }]) expect(() => parseEmbedSaveResult({ ...save, ...change })).toThrow();
});

for (const name of ['test.json', 'test.png', 'test.csv', 'test.wav', 'test.pdf', 'test.flow']) {
  test(`embedded ${name} is read-only until explicitly enabled`, async ({ page }) => {
    await mountEmbed(page, new URLSearchParams({ embed: '1', parentOrigin }));
    const ready = await waitMessage(page, 'ready');
    expect(ready).toMatchObject({ capabilities: { editing: { defaultEnabled: false }, saving: { mode: 'host', timeoutMs: 60000 } } });
    await openEmbeddedFile(page, name, await readFile(new URL(`./fixtures/${name}`, import.meta.url)));
    await waitMessage(page, 'editing-capabilities');
    const frame = page.frameLocator('iframe');
    await expect(frame.getByRole('button', { name: 'Edit', exact: true, includeHidden: true })).toHaveCount(0);
    expect(await page.evaluate(() => (window as EmbedWindow).embedMessages.filter(message => message.type === 'editing-capabilities').at(-1)!.enabled)).toEqual([]);
  });
}

test('source saving waits for a matching host acknowledgment and retains failed drafts', async ({ page }) => {
  const downloads: string[] = [];
  page.on('download', download => downloads.push(download.suggestedFilename()));
  await startEditingEmbed(page, { markdown: ['source'] });
  await openEmbeddedFile(page, 'draft.md', Buffer.from('# Original'));
  const session = page.frameLocator('iframe').locator('source-editor');
  await enterEditing(session);
  const editor = session.getByRole('textbox', { name: 'Source editor', exact: true });
  await editor.focus();
  await editor.press('ControlOrMeta+a');
  await page.keyboard.insertText('# Edited 文');
  await sendMessage(page, { type: 'configure', requestId: 'dirty-policy', editing: { enabled: false } });
  expect(await waitMessage(page, 'configure-result', 'dirty-policy')).toMatchObject({ ok: false, error: { code: 'editing-busy' } });
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  const save = await savedPayload(page);
  expect(save).toMatchObject({ fileRequestId: 'edited-file', viewer: 'markdown', isFile: true, name: 'draft.md' });
  await sendMessage(page, { type: 'get-file', requestId: 'saving-snapshot', fileRequestId: 'edited-file' });
  expect(await waitMessage(page, 'get-file-result', 'saving-snapshot')).toMatchObject({ ok: false, error: { code: 'editing-busy' } });
  await sendMessage(page, { type: 'update-file', requestId: 'saving-update', fileRequestId: 'edited-file',
    baseRevision: save.revision, data: new Uint8Array(), name: 'draft.md' });
  expect(await waitMessage(page, 'update-file-result', 'saving-update')).toMatchObject({ ok: false, error: { code: 'editing-busy' } });
  expect(Buffer.from(save.bytes).toString()).toBe('# Edited 文');
  await expect(session.getByRole('button', { name: 'Save As', exact: true })).toBeDisabled();
  await sendMessage(page, { type: 'configure', requestId: 'busy', styles: { text: '#123456' }, editing: { enabled: false } });
  expect(await waitMessage(page, 'configure-result', 'busy')).toMatchObject({ ok: false, error: { code: 'editing-busy' } });
  await openEmbeddedFileAttempt(page, 'replacement.md', 'pending-replacement');
  expect(await waitMessage(page, 'open-file-result', 'pending-replacement')).toMatchObject({ ok: false, error: { code: 'editing-busy' } });
  await acknowledge(page, { ...save, requestId: 'unknown-save' });
  await acknowledge(page, { ...save, fileRequestId: 'wrong-file' });
  await expect(session.getByText('Unsaved changes', { exact: true })).toBeVisible();
  await acknowledge(page, save, false);
  await expect(session.getByRole('alert')).toHaveText('Host write failed');
  await expect(editor).toContainText('# Edited 文');
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await session.getByRole('button', { name: 'Exit', exact: true }).click();
  const dialog = session.getByRole('dialog', { name: 'Unsaved changes', exact: true });
  await dialog.getByRole('button', { name: 'Save As', exact: true }).click();
  const retry = await savedPayload(page, 2);
  expect(retry.requestId).not.toBe(save.requestId);
  await acknowledge(page, save);
  await expect(dialog).toBeVisible();
  await acknowledge(page, retry);
  await expect(dialog).toBeHidden();
  await expect(session.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await expect(session.getByText('No unsaved changes', { exact: true })).toBeVisible();
  expect(await session.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe('# Original');
  await sendMessage(page, { type: 'configure', requestId: 'read-only', editing: { enabled: false } });
  expect(await waitMessage(page, 'configure-result', 'read-only')).toMatchObject({ ok: true, editing: { enabled: false } });
  await expect(page.frameLocator('iframe').locator('source-editor')).toHaveCount(0);
  await expect(page.frameLocator('iframe').locator('markdown-viewer')).toContainText('Edited 文');
  expect(downloads).toEqual([]);
});

async function openEmbeddedFileAttempt(page: Page, name: string, requestId: string) {
  await sendMessage(page, { type: 'open-file', requestId, name, data: new Uint8Array() });
}

test('source save timeout and spoofed acknowledgments do not clear dirty state', async ({ page }) => {
  await startEditingEmbed(page, { markdown: ['source'] });
  await openEmbeddedFile(page, 'timeout.md', Buffer.from('# Original'));
  const session = page.frameLocator('iframe').locator('source-editor');
  await enterEditing(session);
  const editor = session.getByRole('textbox', { name: 'Source editor', exact: true });
  await editor.press('End');
  await page.keyboard.insertText(' changed');
  await page.clock.install();
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  const save = await savedPayload(page);
  const frame = page.frames().find(frame => frame.url().startsWith(viewerOrigin))!;
  await frame.evaluate(({ requestId, fileRequestId, parentOrigin }) => {
    window.dispatchEvent(new MessageEvent('message', { source: window, origin: parentOrigin,
      data: { protocol: 'webexplorer', version: 1, type: 'save-result', requestId, fileRequestId, ok: true } }));
    window.dispatchEvent(new MessageEvent('message', { source: window.parent, origin: 'https://wrong.example',
      data: { protocol: 'webexplorer', version: 1, type: 'save-result', requestId, fileRequestId, ok: true } }));
  }, { ...save, parentOrigin });
  await sendMessage(page, { type: 'save-result', requestId: save.requestId, fileRequestId: save.fileRequestId, ok: 'true' });
  expect(await waitMessage(page, 'save-result-rejected', save.requestId)).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
  await expect(session.getByRole('button', { name: 'Save As', exact: true })).toBeDisabled();
  await page.clock.runFor(60001);
  await expect(session.getByRole('alert')).toContainText('within 60 seconds');
  await expect(session.getByRole('button', { name: 'Save As', exact: true })).toBeEnabled();
  await acknowledge(page, save);
  await expect(session.getByText('Unsaved changes', { exact: true })).toBeVisible();
  await expect(editor).toContainText('changed');
});

test('structured-only permissions prevent source mode while saving JSON, notebook, and visual Flow edits', async ({ page }) => {
  await startEditingEmbed(page, { tree: ['json'], notebook: ['notebook'], flow: ['flow-visual'] });
  const cases = [
    { name: 'fields.json', source: '{"name":"old"}', viewer: 'json-editor', edit: async () => {
      const session = page.frameLocator('iframe').locator('source-editor');
      const pointer = session.getByRole('textbox', { name: 'JSON Pointer', exact: true });
      await pointer.fill('/name'); await pointer.press('Tab');
      await session.getByRole('textbox', { name: 'Field value', exact: true }).fill('new');
      await session.getByRole('button', { name: 'Apply field', exact: true }).click();
    }, expected: '"name":"new"' },
    { name: 'cells.ipynb', source: '{"nbformat":4,"nbformat_minor":5,"metadata":{},"cells":[{"cell_type":"raw","metadata":{},"source":"old"}]}',
      viewer: 'notebook-editor', edit: async () => {
        await page.frameLocator('iframe').getByRole('textbox', { name: 'Cell source', exact: true }).fill('new');
      }, expected: '"source":"new"' },
    { name: 'empty.flow', source: 'flow 1;\nentry Main;\nworkflow Main() { yield null; }', viewer: 'flow-editor',
      edit: async () => {
        const editor = page.frameLocator('iframe').locator('flow-editor');
        await editor.getByRole('combobox', { name: 'New step type', exact: true }).selectOption('let');
        await editor.getByRole('button', { name: 'Add step', exact: true }).click();
      }, expected: 'let value1' },
  ];
  for (const [index, item] of cases.entries()) {
    await openEmbeddedFile(page, item.name, Buffer.from(item.source), `structured-${index}`);
    const session = page.frameLocator('iframe').locator('source-editor');
    await enterEditing(session);
    await expect(session.locator(item.viewer)).toBeVisible({ timeout: 15000 });
    await expect(session.getByRole('textbox', { name: 'Source editor', exact: true })).toBeHidden();
    const modes = session.getByRole('combobox', { name: 'Editing mode', exact: true });
    await expect(modes.locator('option[value="source"]')).toHaveCount(0);
    await item.edit();
    expect(Buffer.from((await draftSnapshot(page, `structured-${index}`)).bytes).toString()).toContain(item.expected);
    await session.getByRole('button', { name: 'Save As', exact: true }).click();
    const save = await savedPayload(page, index + 1);
    expect(Buffer.from(save.bytes).toString()).toContain(item.expected);
    await acknowledge(page, save);
    await expect(session.getByText('No unsaved changes', { exact: true })).toBeVisible();
  }
});

test('Flow source-only embed permissions override the visual default', async ({ page }) => {
  await startEditingEmbed(page, { flow: ['source'] });
  await openEmbeddedFile(page, 'source-only.flow', Buffer.from('flow 1;\nentry Main;\nworkflow Main() { yield null; }'));
  const session = page.frameLocator('iframe').locator('source-editor');
  await enterEditing(session);
  await expect(session.getByRole('textbox', { name: 'Source editor', exact: true })).toBeVisible();
  const modes = session.getByRole('combobox', { name: 'Editing mode', exact: true });
  await expect(modes).toHaveValue('source');
  await expect(modes.locator('option[value="flow"]')).toHaveCount(0);
  await expect(session.locator('flow-editor')).toHaveCount(0);
});

test('image permissions expose only allowed transforms and save edited pixels through the host', async ({ page }) => {
  await startEditingEmbed(page, { image: ['resize'] });
  const original = await readFile(new URL('./fixtures/test.png', import.meta.url));
  await openEmbeddedFile(page, 'test.png', original);
  const session = page.frameLocator('iframe').locator('image-editor');
  await enterEditing(session);
  await expect(session.getByRole('button', { name: 'Resize', exact: true })).toBeEnabled({ timeout: 15000 });
  for (const name of ['Crop', 'Rotate left', 'Rotate right', 'Flip horizontally', 'Flip vertically']) {
    await expect(session.getByRole('button', { name, exact: true, includeHidden: true })).toHaveCount(0);
  }
  await session.getByRole('button', { name: 'Resize', exact: true }).click();
  await session.getByRole('spinbutton', { name: 'Width', exact: true }).fill('3');
  await session.getByRole('spinbutton', { name: 'Height', exact: true }).fill('4');
  await session.getByRole('button', { name: 'Apply resize', exact: true }).click();
  const snapshot = await draftSnapshot(page);
  expect(snapshot.dirty).toBe(true);
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  const save = await savedPayload(page);
  expect(save.bytes).toEqual(snapshot.bytes);
  expect(save.type).toBe('image/png');
  expect(await page.evaluate(async bytes => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
    const size = [bitmap.width, bitmap.height]; bitmap.close(); return size;
  }, save.bytes)).toEqual([3, 4]);
  await acknowledge(page, save, false);
  await expect(session.getByRole('alert')).toHaveText('Host write failed');
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  await acknowledge(page, await savedPayload(page, 2));
  await expect(session.getByText('No unsaved changes', { exact: true })).toBeVisible();
  expect(await session.evaluate(async element => [...new Uint8Array(await (element as HTMLElement & { file: File }).file.arrayBuffer())])).toEqual([...original]);
});

test('CSV cells and WAV trim route complete edited files to the host', async ({ page }) => {
  await startEditingEmbed(page, { csv: ['cells'], excel: ['cells'], audio: ['trim'] });
  await openEmbeddedFile(page, 'cells.csv', Buffer.from('name,value\nfirst,old\n'));
  const table = page.frameLocator('iframe').locator('table-editor');
  await enterEditing(table);
  await table.getByRole('textbox', { name: 'B2', exact: true }).fill('new');
  await table.getByRole('button', { name: 'Save As', exact: true }).click();
  const csv = await savedPayload(page);
  expect(Buffer.from(csv.bytes).toString()).toBe('name,value\nfirst,new\n');
  await acknowledge(page, csv);
  await expect(table.getByText('No unsaved changes', { exact: true })).toBeVisible();
  const original = await readFile(new URL('./fixtures/test.wav', import.meta.url));
  await openEmbeddedFile(page, 'test.wav', original, 'wav-file');
  const audio = page.frameLocator('iframe').locator('audio-editor');
  await enterEditing(audio);
  await audio.getByRole('spinbutton', { name: 'Start frame', exact: true }).fill('1');
  await audio.getByRole('spinbutton', { name: 'End frame (exclusive)', exact: true }).fill('8');
  await audio.getByRole('button', { name: 'Apply trim', exact: true }).click();
  const snapshot = await draftSnapshot(page, 'wav-file');
  await audio.getByRole('button', { name: 'Save As', exact: true }).click();
  const wav = await savedPayload(page, 2);
  expect(wav.bytes).toEqual(snapshot.bytes);
  expect(Buffer.from(wav.bytes).subarray(0, 4).toString()).toBe('RIFF');
  expect(wav.bytes.length).toBeLessThan(original.length);
  await acknowledge(page, wav, false);
  await expect(audio.getByRole('alert')).toHaveText('Host write failed');
  await audio.getByRole('button', { name: 'Save As', exact: true }).click();
  await acknowledge(page, await savedPayload(page, 3));
  await expect(audio.getByText('No unsaved changes', { exact: true })).toBeVisible();
  expect(await audio.evaluate(async element => [...new Uint8Array(await (element as HTMLElement & { file: File }).file.arrayBuffer())])).toEqual([...original]);
});

test('native PDF tools obey permissions and failed host commits retain annotations and undo', async ({ page }) => {
  const downloads: string[] = [];
  page.on('download', download => downloads.push(download.suggestedFilename()));
  await startEditingEmbed(page, { pdf: ['annotation'] });
  const original = await readFile(new URL('./fixtures/test.pdf', import.meta.url));
  await openEmbeddedFile(page, 'test.pdf', original);
  const pdf = page.frameLocator('iframe').locator('pdf-viewer');
  const toolbar = pdf.locator('pdf-toolbar');
  await expect(pdf.locator('pdf-pages canvas').first()).toBeVisible({ timeout: 15000 });
  await openToolbarMenu(toolbar, 'Actions');
  await toolbar.getByRole('button', { name: 'Edit', exact: true }).click();
  for (const name of ['Fill Form', 'Extract', 'Add Stamp']) await expect(toolbar.getByRole('button', { name, exact: true })).toBeHidden();
  const panel = pdf.locator('pdf-editor');
  await panel.getByRole('button', { name: 'Pencil', exact: true }).click();
  const canvas = (await pdf.locator('pdf-pages canvas').first().boundingBox())!;
  const x = canvas.x + canvas.width / 4, y = canvas.y + canvas.height / 4;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + 40, y + 30, { steps: 5 }); await page.mouse.up();
  await expect(panel.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  const pdfSnapshot = await draftSnapshot(page);
  expect(pdfSnapshot.dirty).toBe(true);
  expect(Buffer.from(pdfSnapshot.bytes).subarray(0, 4).toString()).toBe('%PDF');
  expect(Buffer.from(pdfSnapshot.bytes)).not.toEqual(original);
  await expect(panel.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await toolbar.getByRole('button', { name: 'Exit', exact: true }).click();
  const warning = toolbar.getByRole('dialog');
  await warning.getByRole('button', { name: 'Commit', exact: true }).click();
  const save = await savedPayload(page);
  expect(Buffer.from(save.bytes).subarray(0, 4).toString()).toBe('%PDF');
  expect(Buffer.from(save.bytes)).not.toEqual(original);
  await expect(warning.getByRole('button', { name: 'Commit', exact: true })).toBeDisabled();
  await acknowledge(page, save, false);
  await expect(warning.getByRole('alert')).toHaveText('Host write failed');
  await expect(warning).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
  await toolbar.getByRole('button', { name: 'Commit', exact: true }).click();
  await acknowledge(page, await savedPayload(page, 2));
  await expect(pdf.locator('pdf-editor')).toBeHidden();
  await expect(toolbar.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await sendMessage(page, { type: 'configure', requestId: 'pdf-forms', editing: { enabled: true, viewers: { pdf: ['form'] } } });
  expect((await waitMessage(page, 'configure-result', 'pdf-forms')).ok).toBe(true);
  await toolbar.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(toolbar.getByRole('button', { name: 'Fill Form', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const annotation = toolbar.getByRole('button', { name: 'Annotation', exact: true, includeHidden: true });
  await expect(annotation).toBeHidden();
  await annotation.evaluate(element => (element as HTMLButtonElement).click());
  await expect(toolbar.getByRole('button', { name: 'Fill Form', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await pdf.evaluate(async element => [...new Uint8Array(await (element as HTMLElement & { file: File }).file.arrayBuffer())])).toEqual([...original]);
  const committedSnapshot = await draftSnapshot(page);
  await sendMessage(page, { type: 'update-file', requestId: 'pdf-ai-reload', fileRequestId: 'edited-file',
    baseRevision: committedSnapshot.revision, data: new Uint8Array(committedSnapshot.bytes),
    name: 'ai.pdf', mimeType: 'application/pdf' });
  expect(await waitMessage(page, 'update-file-result', 'pdf-ai-reload')).toMatchObject({ ok: true, dirty: false });
  await expect(pdf.locator('pdf-pages canvas').first()).toBeVisible({ timeout: 15000 });
  expect(await pdf.evaluate(async element => [...new Uint8Array(await (element as HTMLElement & { file: File }).file.arrayBuffer())])).toEqual(committedSnapshot.bytes);
  expect(downloads).toEqual([]);
});

test('byte edits and WAT compilation use host acknowledgment without modifying original files', async ({ page }) => {
  await startEditingEmbed(page, { hex: ['bytes'], binary: ['bytes'], wasm: ['source'] });
  const originalBytes = Buffer.from([0xef, 0xbb, 0xbf, 0xff, 0x80, 0]);
  await openEmbeddedFile(page, 'bytes.bin', originalBytes);
  const table = page.frameLocator('iframe').locator('table-editor');
  await enterEditing(table);
  await table.getByRole('textbox', { name: 'Byte 0x00000000', exact: true }).fill('AB');
  expect((await draftSnapshot(page)).bytes).toEqual([0xab, ...originalBytes.subarray(1)]);
  await table.getByRole('button', { name: 'Save As', exact: true }).click();
  const bytes = await savedPayload(page);
  expect(bytes.bytes).toEqual([0xab, ...originalBytes.subarray(1)]);
  await acknowledge(page, bytes);
  await expect(table.getByText('No unsaved changes', { exact: true })).toBeVisible();
  expect(await table.evaluate(async element => [...new Uint8Array(await (element as HTMLElement & { file: File }).file.arrayBuffer())])).toEqual([...originalBytes]);
  const originalWasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  await openEmbeddedFile(page, 'module.wasm', originalWasm, 'wasm-file');
  const session = page.frameLocator('iframe').locator('source-editor');
  await enterEditing(session);
  const editor = session.getByRole('textbox', { name: 'Source editor', exact: true });
  await editor.press('ControlOrMeta+a');
  await page.keyboard.insertText('(module (func (export "answer") (result i32) i32.const 7))');
  const wasmSnapshot = await draftSnapshot(page, 'wasm-file');
  expect(WebAssembly.validate(new Uint8Array(wasmSnapshot.bytes))).toBe(true);
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  const wasm = await savedPayload(page, 2);
  expect(wasm.bytes).toEqual(wasmSnapshot.bytes);
  const binary = new Uint8Array(wasm.bytes);
  expect(WebAssembly.validate(binary)).toBe(true);
  expect(WebAssembly.Module.exports(new WebAssembly.Module(binary))).toEqual([{ name: 'answer', kind: 'function' }]);
  await acknowledge(page, wasm, false);
  await expect(session.getByRole('alert')).toHaveText('Host write failed');
  await expect(editor).toContainText('i32.const 7');
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  await acknowledge(page, await savedPayload(page, 3));
  await expect(session.getByText('No unsaved changes', { exact: true })).toBeVisible();
  expect(await session.evaluate(async element => [...new Uint8Array(await (element as HTMLElement & { file: File }).file.arrayBuffer())])).toEqual([...originalWasm]);
});

test('embedded clipboard children cannot bypass read-only or container editing permissions', async ({ page }) => {
  await mountEmbed(page, new URLSearchParams({ embed: '1', parentOrigin }));
  await waitMessage(page, 'ready');
  const source = JSON.stringify({ formats: [{ type: 'application/json', label: 'JSON', data: '{"child":true}', viewer: 'json' }], images: [] });
  await openEmbeddedFile(page, 'nested.clipboard', Buffer.from(source));
  const frame = page.frameLocator('iframe');
  const child = frame.locator('clipboard-viewer file-viewer');
  await expect(child.locator('tree-viewer')).toContainText('child');
  await expect(frame.getByRole('button', { name: 'Edit', exact: true, includeHidden: true })).toHaveCount(0);
  await sendMessage(page, { type: 'configure', requestId: 'container-only', editing: { enabled: true, viewers: { clipboard: ['source'], tree: ['source', 'json'] } } });
  expect((await waitMessage(page, 'configure-result', 'container-only')).ok).toBe(true);
  await expect(frame.locator('file-viewer > source-editor').first().getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await expect(child.locator('source-editor')).toHaveCount(0);
  await expect(child.getByRole('button', { name: 'Edit', exact: true, includeHidden: true })).toHaveCount(0);
});

test('PDF read-mode copies and extraction use host saving without local downloads', async ({ page }) => {
  const downloads: string[] = [];
  page.on('download', download => downloads.push(download.suggestedFilename()));
  await startEditingEmbed(page, { pdf: ['extract'] });
  await openEmbeddedFile(page, 'test.pdf', await readFile(new URL('./fixtures/test.pdf', import.meta.url)));
  const pdf = page.frameLocator('iframe').locator('pdf-viewer');
  const toolbar = pdf.locator('pdf-toolbar');
  await expect(pdf.locator('pdf-pages canvas').first()).toBeVisible({ timeout: 15000 });
  await toolbar.getByRole('button', { name: 'Save As', exact: true }).click();
  const copy = await savedPayload(page);
  expect(Buffer.from(copy.bytes).subarray(0, 4).toString()).toBe('%PDF');
  await acknowledge(page, copy);
  await expect(toolbar.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
  await toolbar.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(toolbar.getByRole('button', { name: 'Annotation', exact: true })).toBeHidden();
  const panel = pdf.locator('pdf-editor');
  await panel.getByRole('checkbox').first().check();
  await panel.getByRole('button', { name: 'Extract Pages', exact: true }).click();
  const extracted = await savedPayload(page, 2);
  expect(extracted.name).toBe('test-extracted.pdf');
  expect(Buffer.from(extracted.bytes).subarray(0, 4).toString()).toBe('%PDF');
  await acknowledge(page, extracted);
  await expect(panel.getByRole('button', { name: 'Extract Text', exact: true })).toBeEnabled();
  await panel.getByRole('button', { name: 'Extract Text', exact: true }).click();
  const text = await savedPayload(page, 3);
  expect(text.name).toBe('test-extracted.txt');
  expect(text.bytes.length).toBeGreaterThan(0);
  await acknowledge(page, text);
  await expect(panel).toBeVisible();
  expect(downloads).toEqual([]);
});

test('links to the official specification and runs its file replacement example', async ({ page }) => {
  await page.goto(viewerOrigin);
  await page.getByRole('link', { name: 'Integration specification' }).click();
  await expect(page).toHaveURL(`${viewerOrigin}/embed.html`);
  await expect(page.getByRole('heading', { name: 'Iframe integration specification', exact: true })).toBeVisible();
  const example = await page.locator('#quick-start-code').innerText();
  const synchronization = await page.locator('#sync-example-code').innerText();

  await page.goto(parentOrigin);
  await page.setContent(example.replace('https://www.webexplorer.app/', `${viewerOrigin}/`) + `<script>${synchronization}</script>`);
  const input = page.getByLabel('Choose a file');
  await expect(input).toBeEnabled();
  const frame = page.frameLocator('iframe');
  await input.setInputFiles({
    name: 'first.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"first":true}'),
  });
  await expect(page.getByRole('status')).toHaveText('Accepted file: first.json');
  await expect(frame.locator('tree-viewer')).toContainText('first');

  await input.setInputFiles({
    name: 'replacement.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"replacement":true}'),
  });
  await expect(page.getByRole('status')).toHaveText('Accepted file: replacement.json');
  await expect(frame.locator('tree-viewer')).toContainText('replacement');
  await expect(frame.locator('tree-viewer')).not.toContainText('first');
  const session = frame.locator('source-editor');
  await enterEditing(session, 'source');
  const editor = session.getByRole('textbox', { name: 'Source editor', exact: true });
  await editor.press('ControlOrMeta+a');
  await page.keyboard.insertText('{"replacement":"saved"}');
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Saved edited file: replacement.json');
  expect(await page.evaluate(() => new Promise<string>((resolve, reject) => {
    const request = indexedDB.open('webexplorer-edits', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction('files').objectStore('files').getAll();
      read.onerror = () => { db.close(); reject(read.error); };
      read.onsuccess = async () => { db.close(); resolve(await (read.result[0] as File).text()); };
    };
  }))).toBe('{"replacement":"saved"}');
  await expect(session.getByText('No unsaved changes', { exact: true })).toBeVisible();
  expect(await page.evaluate(async () => {
    const host = window as typeof window & {
      editWithAI: (edit: (file: File) => Promise<File>) => Promise<{ ok: boolean }>;
    };
    let input = '';
    const result = await host.editWithAI(async file => {
      input = await file.text();
      return new File(['{"replacement":"AI edited"}'], file.name, { type: file.type });
    });
    return { input, ok: result.ok };
  })).toEqual({ input: '{"replacement":"saved"}', ok: true });
  await expect(frame.locator('tree-viewer')).toContainText('AI edited', { timeout: 15000 });
});

test('opens transferred file data from the configured iframe parent', async ({ page }) => {
  await mountEmbed(page, new URLSearchParams({ embed: '1', parentOrigin }));

  const frame = page.locator('iframe');
  await page.waitForFunction(() => (window as typeof window & { embedMessages?: Array<{ type?: string }> }).embedMessages?.some(message => message.type === 'ready'));
  await frame.evaluate((element: HTMLIFrameElement) => {
    const data = new TextEncoder().encode('{"embedded":true}');
    element.contentWindow?.postMessage({
      protocol: 'webexplorer', version: 1, type: 'open-file', requestId: 'json-1',
      data, name: 'embedded.json', mimeType: 'application/json',
    }, 'http://localhost:5173', [data.buffer]);
  });

  const embeddedViewer = page.frameLocator('iframe').locator('app-root').locator('viewer-page').locator('file-viewer');
  await expect(embeddedViewer.locator('tree-viewer')).toBeVisible();
  await expect(page.frameLocator('iframe').locator('page-header')).toHaveCount(0);
  await page.waitForFunction(() => (window as typeof window & { embedMessages?: Array<{ type?: string; ok?: boolean }> }).embedMessages?.some(message => message.type === 'open-file-result' && message.ok));
});

test('ignores a parent that does not match the configured origin', async ({ page }) => {
  await mountEmbed(page, new URLSearchParams({ embed: '1', parentOrigin: viewerOrigin }));
  const frame = page.locator('iframe');
  await expect(page.frameLocator('iframe').getByText('Waiting for a file from the host...')).toBeVisible();
  await frame.evaluate((element: HTMLIFrameElement) => {
    element.contentWindow?.postMessage({
      protocol: 'webexplorer', version: 1, type: 'open-file', requestId: 'wrong-origin',
      data: new TextEncoder().encode('{}'), name: 'ignored.json', mimeType: 'application/json',
    }, 'http://localhost:5173');
  });
  await expect(page.frameLocator('iframe').locator('viewer-page')).toHaveCount(0);
});

test('applies basic URL options and semantic styles from postMessage', async ({ page }) => {
  const query = new URLSearchParams({
    embed: '1',
    parentOrigin,
    lang: 'de-DE',
    theme: 'dark',
    accent: '#e0522d',
  });
  await mountEmbed(page, query);

  await expect(page.frameLocator('iframe').getByText('Waiting for a file from the host...')).toBeVisible();
  await page.waitForFunction(() => (window as typeof window & { embedMessages?: Array<{ type?: string }> }).embedMessages?.some(message => message.type === 'ready'));
  await page.locator('iframe').evaluate((element: HTMLIFrameElement) => {
    element.contentWindow?.postMessage({
      protocol: 'webexplorer',
      version: 1,
      type: 'configure',
      requestId: 'styles-1',
      styles: {
        background: '#101820',
        backgroundAlt: '#17232d',
        surface: '#20313f',
        surfaceHover: '#294252',
        border: '#486477',
        borderStrong: '#6b899e',
        text: '#f2f6f8',
        textSecondary: '#b8c6ce',
        codeBackground: '#0b1217',
        codeText: '#d8e2e8',
      },
    }, 'http://localhost:5173');
  });
  await page.waitForFunction(() => (window as typeof window & { embedMessages?: Array<{ type?: string; requestId?: string; ok?: boolean }> }).embedMessages?.some(message => message.type === 'configure-result' && message.requestId === 'styles-1' && message.ok));
  const viewerFrame = page.frames().find(frame => frame.url().startsWith(viewerOrigin));
  expect(viewerFrame).toBeDefined();
  const appearance = await viewerFrame!.evaluate(async () => {
    const spinner = document.createElement('loading-spinner') as HTMLElement & { updateComplete: Promise<unknown> };
    document.body.append(spinner);
    await spinner.updateComplete;
    const spinnerColor = getComputedStyle(spinner.shadowRoot!.querySelector('.spinner')!).borderTopColor;
    spinner.remove();
    return {
      language: document.documentElement.lang,
      dark: document.body.classList.contains('dark-mode'),
      colorScheme: document.documentElement.style.colorScheme,
      spinnerColor,
      styles: Object.fromEntries([
      '--accent', '--background', '--background-alt', '--surface', '--surface-hover',
      '--border', '--border-strong', '--text', '--text-secondary', '--code-background', '--code-text',
      ].map(name => [name, getComputedStyle(document.body).getPropertyValue(name).trim()])),
    };
  });
  expect(appearance).toEqual({
    language: 'de-DE',
    dark: true,
    colorScheme: 'dark',
    spinnerColor: 'rgb(224, 82, 45)',
    styles: {
      '--accent': '#e0522d',
      '--background': '#101820',
      '--background-alt': '#17232d',
      '--surface': '#20313f',
      '--surface-hover': '#294252',
      '--border': '#486477',
      '--border-strong': '#6b899e',
      '--text': '#f2f6f8',
      '--text-secondary': '#b8c6ce',
      '--code-background': '#0b1217',
      '--code-text': '#d8e2e8',
    },
  });
});

test('rejects unsupported postMessage styles', async ({ page }) => {
  await mountEmbed(page, new URLSearchParams({ embed: '1', parentOrigin }));
  await page.waitForFunction(() => (window as typeof window & { embedMessages?: Array<{ type?: string }> }).embedMessages?.some(message => message.type === 'ready'));
  await page.locator('iframe').evaluate((element: HTMLIFrameElement) => {
    element.contentWindow?.postMessage({
      protocol: 'webexplorer', version: 1, type: 'configure', requestId: 'styles-invalid',
      styles: { backgroundImage: 'url(https://example.com/tracker)' },
    }, 'http://localhost:5173');
  });
  await page.waitForFunction(() => (window as typeof window & { embedMessages?: Array<{ type?: string; requestId?: string; ok?: boolean }> }).embedMessages?.some(message => message.type === 'configure-result' && message.requestId === 'styles-invalid' && message.ok === false));
});