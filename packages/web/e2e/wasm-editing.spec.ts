import { commitEditing, saveReadModeWithKeyboard, enterEditing, leaveEditing } from './editing-helpers';
import { test, expect, type Page, type Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import wabt from 'wabt';

const library = wabt();
const originalSource = '(module (func $answer (export "answer") (result i32) i32.const 42))';
const draft = '(module (func $answer (export "answer") (result i32) i32.const 99))';

async function binary(source = originalSource) {
  const module = (await library).parseWat('source.wat', source);
  try { module.resolveNames(); module.validate(); return Buffer.from(module.toBinary({ write_debug_names: true }).buffer); }
  finally { module.destroy(); }
}

async function source(bytes: Buffer) {
  const module = (await library).readWasm(bytes, { readDebugNames: true });
  try { module.validate(); return module.toText({ foldExprs: false, inlineExport: false }); }
  finally { module.destroy(); }
}

async function open(page: Page, bytes: Buffer) {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({ name: 'source.wasm', mimeType: 'application/wasm', buffer: bytes });
  const session = page.locator('file-viewer > source-editor').first();
  await expect(session.getByRole('button', { name: 'Edit', exact: true })).toBeVisible({ timeout: 15000 });
  await enterEditing(session, 'source');
  await expect(session.getByRole('button', { name: 'Exit', exact: true })).toBeEnabled({ timeout: 15000 });
  return session;
}

async function replace(page: Page, session: Locator, text: string) {
  const editor = session.getByRole('textbox', { name: 'Source editor', exact: true });
  await editor.focus();
  await editor.press('ControlOrMeta+a');
  await page.keyboard.insertText(text);
}

async function download(page: Page, session: Locator) {
  await enterEditing(session);
  await commitEditing(session);
  const result = page.waitForEvent('download');
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  const file = await result;
  expect(file.suggestedFilename()).toBe('source.wasm');
  await enterEditing(session, 'source');
  return readFile((await file.path())!);
}

test('WAT edits compile to a real validated module, preview the new source, and preserve original bytes', async ({ page }) => {
  const original = await binary();
  const session = await open(page, original);
  await expect(session.getByText('custom/debug sections may change or be lost.', { exact: false })).toBeVisible();
  await expect(session.getByRole('textbox')).toContainText('i32.const 42');
  await replace(page, session, draft);
  const bytes = await download(page, session);
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
  expect(WebAssembly.validate(bytes)).toBe(true);
  expect(await source(bytes)).toContain('i32.const 99');
  expect(await session.evaluate(async element => Array.from(new Uint8Array(await (element as HTMLElement & { file: File }).file.arrayBuffer())))).toEqual(Array.from(original));
  await leaveEditing(session);
  await expect(session.locator('wasm-viewer')).toContainText('i32.const 99', { timeout: 15000 });
  expect(await session.locator('wasm-viewer').evaluate(element => (element as HTMLElement & { file: File }).file.type)).toBe('application/wasm');
});

for (const invalid of ['(module (func', '(module (func (result i32) f32.const 1))', '(module (func call $missing))']) {
  test(`invalid WAT syntax/types/names cannot preview or download: ${invalid}`, async ({ page }) => {
    const session = await open(page, await binary());
    await replace(page, session, invalid);
    let downloads = 0;
    page.on('download', () => downloads++);
    await session.getByRole('button', { name: 'Commit', exact: true }).click();
    await expect(session.getByRole('alert')).toBeVisible();
    await expect(session.getByRole('textbox')).toContainText(invalid);
    await session.getByRole('button', { name: 'Exit', exact: true }).click();
    const warning = session.getByRole('dialog', { name: 'Unsaved changes', exact: true });
    await warning.getByRole('button', { name: 'Commit', exact: true }).click();
    await expect(warning.getByRole('alert')).toBeVisible();
    await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(session.getByRole('alert')).toBeVisible();
    await expect(session.getByRole('textbox')).toBeVisible();
    expect(downloads).toBe(0);
    await replace(page, session, draft);
    expect(await source(await download(page, session))).toContain('i32.const 99');
  });
}

test('WAT undo/redo, discard, preview switches and reconnect retain source history', async ({ page }) => {
  const session = await open(page, await binary());
  await replace(page, session, draft);
  await download(page, session);
  await replace(page, session, draft.replace('99', '100'));
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(session.getByRole('textbox')).toContainText('i32.const 100');
  await session.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(session.getByRole('textbox')).toContainText('i32.const 99');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await session.getByRole('button', { name: 'Redo', exact: true }).click();
  await session.evaluate(element => { const parent = element.parentNode!; element.remove(); parent.appendChild(element); });
  await expect(session.getByRole('textbox')).toContainText('i32.const 100');
  page.once('dialog', dialog => dialog.accept());
  await session.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(session.getByRole('textbox')).toContainText('i32.const 99');
  await leaveEditing(session);
  await expect(session.locator('wasm-viewer')).toContainText('i32.const 99');
  await enterEditing(session, 'source');
  await expect(session.getByRole('textbox')).toContainText('i32.const 99');
});

test('rebuilding WAT explicitly drops custom sections rather than implying lossless binary editing', async ({ page }) => {
  const custom = Buffer.from([0, 7, 4, 110, 111, 116, 101, 1, 2]);
  const original = Buffer.concat([await binary(), custom]);
  expect(WebAssembly.Module.customSections(new WebAssembly.Module(original), 'note')).toHaveLength(1);
  const session = await open(page, original);
  await replace(page, session, draft);
  const result = await download(page, session);
  expect(WebAssembly.Module.customSections(new WebAssembly.Module(result), 'note')).toHaveLength(0);
  expect(await session.evaluate(async element => Array.from(new Uint8Array(await (element as HTMLElement & { file: File }).file.arrayBuffer())))).toEqual(Array.from(original));
});

test('WAT keyboard Save As compiles without executing a trapping start function', async ({ page }) => {
  const session = await open(page, await binary());
  await replace(page, session, '(module (func $start unreachable) (start $start) (func (export "answer") (result i32) i32.const 7))');
  const result = page.waitForEvent('download');
  await session.getByRole('textbox').press('ControlOrMeta+s');
  await saveReadModeWithKeyboard(session);
  const bytes = await readFile((await (await result).path())!);
  expect(WebAssembly.validate(bytes)).toBe(true);
  expect(await source(bytes)).toContain('(start');
});

test('corrupt and oversized binaries report errors without creating editable or downloadable partial source', async ({ page }) => {
  for (const bytes of [Buffer.from([0, 97, 115, 109, 1]), Buffer.alloc(5 * 1024 * 1024 + 1)]) {
    const session = await open(page, bytes);
    await expect(session.getByRole('alert').first()).toBeVisible();
    await expect(session.getByRole('textbox')).toHaveCount(0);
    await expect(session.getByRole('button', { name: 'Save As', exact: true })).toHaveCount(0);
  }
});

test('oversized WAT drafts are refused before compilation and a valid draft recovers', async ({ page }) => {
  const session = await open(page, await binary());
  await replace(page, session, '(module)\n;;' + 'x'.repeat(5 * 1024 * 1024));
  await session.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(session.getByRole('alert')).toContainText('limited to 5 MB');
  await replace(page, session, draft);
  expect(await source(await download(page, session))).toContain('i32.const 99');
});

test('delayed binary reads cannot replace a newer WAT session', async ({ page }) => {
  const session = await open(page, await binary());
  const replacement = await binary(draft);
  await session.evaluate(element => {
    const target = element as HTMLElement & { file: File };
    const read = target.file.arrayBuffer.bind(target.file);
    const delayed = new File(['pending'], 'delayed.wasm', { type: 'application/wasm' });
    delayed.arrayBuffer = () => new Promise(resolve => {
      document.addEventListener('finish-wasm-read', () => { void read().then(resolve); }, { once: true });
    });
    target.file = delayed;
  });
  await enterEditing(session, 'source');
  await page.locator('file-viewer').first().evaluate((element, bytes) => {
    (element as HTMLElement & { file: File }).file = new File([new Uint8Array(bytes)], 'source.wasm', { type: 'application/wasm' });
  }, Array.from(replacement));
  await enterEditing(session, 'source');
  await expect(session.getByRole('textbox')).toContainText('i32.const 99');
  await session.evaluate(() => document.dispatchEvent(new Event('finish-wasm-read')));
  await expect(session.getByRole('textbox')).toContainText('i32.const 99');
  await replace(page, session, originalSource);
  expect(await source(await download(page, session))).toContain('i32.const 42');
});

test('compilation cannot download or reset a synchronously replaced session', async ({ page }) => {
  const session = await open(page, await binary());
  await replace(page, session, draft);
  let downloads = 0;
  page.on('download', () => downloads++);
  const replacement = await binary('(module)');
  await session.evaluate((element, bytes) => {
    const button = Array.from(element.shadowRoot!.querySelectorAll('button')).find(button => button.textContent?.includes('Commit'))!;
    button.click();
    const file = new File([new Uint8Array(bytes)], 'source.wasm', { type: 'application/wasm' });
    (element as HTMLElement & { file: File }).file = file;
    ((element.getRootNode() as ShadowRoot).host as HTMLElement & { file: File }).file = file;
  }, Array.from(replacement));
  await enterEditing(session, 'source');
  await expect(session.getByRole('textbox')).toContainText('(module');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  expect(downloads).toBe(0);
  await replace(page, session, draft);
  expect(await source(await download(page, session))).toContain('i32.const 99');
});
