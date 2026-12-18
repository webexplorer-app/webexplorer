import { commitEditing, saveReadModeWithKeyboard, enterEditing, leaveEditing } from './editing-helpers';
import { test, expect, type Page, type Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function open(page: Page, source: string) {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({ name: 'source.ipynb', mimeType: '', buffer: Buffer.from(source) });
  const session = page.locator('file-viewer > source-editor').first();
  await expect(session.getByRole('button', { name: 'Edit', exact: true })).toBeVisible({ timeout: 15000 });
  await enterEditing(session, 'notebook');
  await expect(session.locator('notebook-editor')).toBeVisible({ timeout: 15000 });
  return session;
}

async function select(session: Locator, number: string) {
  const input = session.getByRole('spinbutton', { name: 'Cell number', exact: true });
  await input.fill(number);
  await input.press('Tab');
}

async function download(page: Page, session: Locator) {
  await enterEditing(session);
  await commitEditing(session);
  const result = page.waitForEvent('download');
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  const file = await result;
  expect(file.suggestedFilename()).toBe('source.ipynb');
  await enterEditing(session, 'notebook');
  return (await readFile((await file.path())!)).toString();
}

function notebook() {
  return { nbformat: 4, nbformat_minor: 5, metadata: { kernelspec: { display_name: 'Python' }, unknown: [1, 2] }, producer: { preserve: true },
    cells: [
      { cell_type: 'code', id: 'stable-code', metadata: { tags: ['keep'] }, source: ['print("original")\n', 'second\n'],
        execution_count: 7, outputs: [{ output_type: 'stream', name: 'stdout', text: ['original output\n'] }], unknown: { keep: true } },
      { cell_type: 'markdown', id: 'stable-markdown', metadata: {}, source: '# Original', attachments: { image: { 'image/png': 'preserved' } } },
      { cell_type: 'raw', source: '', metadata: { raw_mimetype: 'text/plain' } },
    ],
  };
}

test('structured edits patch only the chosen source token, preserving raw numbers, formatting, BOM and CRLF', async ({ page }) => {
  const original = '\uFEFF' + JSON.stringify(notebook(), null, 2).replace(/\n/g, '\r\n').replace('"producer": {', '"large": 9007199254740993,\r\n  "producer": {');
  const session = await open(page, original);
  await expect(session.getByRole('textbox', { name: 'Cell source', exact: true })).toHaveValue('print("original")\nsecond\n');
  await session.getByRole('textbox', { name: 'Cell source', exact: true }).fill('print("updated")\nnext\n');
  const result = await download(page, session);
  const from = original.indexOf('[\r\n        "print');
  const to = original.indexOf(']', from) + 1;
  expect(result).toBe(original.slice(0, from) + '["print(\\"updated\\")\\n","next\\n"]' + original.slice(to));
  const expected = notebook();
  expected.cells[0].source = ['print("updated")\n', 'next\n'];
  expect(JSON.parse(result.replace(/^\uFEFF/, ''))).toMatchObject(expected);
  expect(await session.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(original.slice(1));
});

test('markdown and raw sources retain string form, empty text and literal HTML without executing code', async ({ page }) => {
  const original = JSON.stringify(notebook());
  const session = await open(page, original);
  await select(session, '2');
  await session.getByRole('textbox', { name: 'Cell source', exact: true }).fill('<script>window.notebookExecuted=true</script>');
  await select(session, '3');
  await session.getByRole('textbox', { name: 'Cell source', exact: true }).fill('raw\r\ntext\n');
  const parsed = JSON.parse(await download(page, session));
  expect(parsed.cells[1]).toEqual({ ...notebook().cells[1], source: '<script>window.notebookExecuted=true</script>' });
  expect(parsed.cells[2]).toEqual({ ...notebook().cells[2], source: 'raw\ntext\n' });
  await leaveEditing(session);
  await expect(session.locator('notebook-viewer .markdown')).toContainText('<script>');
  expect(await page.evaluate(() => (window as Window & { notebookExecuted?: boolean }).notebookExecuted)).toBeUndefined();
  await enterEditing(session, 'notebook');
  await select(session, '2');
  await session.getByRole('textbox', { name: 'Cell source', exact: true }).fill('');
  const cleared = JSON.parse(await download(page, session));
  expect(cleared.cells[1].source).toBe('');
  expect(cleared.cells[1].attachments).toEqual(notebook().cells[1].attachments);
});

test('cell selection reaches notebooks beyond the 500-cell preview without truncating downloads', async ({ page }) => {
  const cells = Array.from({ length: 503 }, (_, index) => ({ cell_type: 'code', source: [`cell ${index}\n`], metadata: {}, outputs: [], execution_count: null }));
  const original = JSON.stringify({ nbformat: 4, cells, unknown: 'preserved' });
  const session = await open(page, original);
  await select(session, '503');
  await session.getByRole('textbox', { name: 'Cell source', exact: true }).fill('final\n');
  const parsed = JSON.parse(await download(page, session));
  expect(parsed.cells).toHaveLength(503);
  expect(parsed.cells.slice(0, 502)).toEqual(cells.slice(0, 502));
  expect(parsed.cells[502].source).toEqual(['final\n']);
  expect(parsed.unknown).toBe('preserved');
});

test('source and cell editing share one dirty draft, history, saved baseline and reconnect protection', async ({ page }) => {
  const original = JSON.stringify(notebook());
  const session = await open(page, original);
  const cell = session.getByRole('textbox', { name: 'Cell source', exact: true });
  await cell.fill('changed\n');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeEnabled();
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(cell).toHaveValue('changed\n');
  await enterEditing(session, 'source');
  await expect(session.getByRole('textbox', { name: 'Source editor', exact: true })).toContainText('changed\\n');
  await session.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await session.getByRole('button', { name: 'Redo', exact: true }).click();
  await enterEditing(session, 'notebook');
  await expect(cell).toHaveValue('changed\n');
  await download(page, session);
  await cell.fill('later');
  await session.evaluate(element => { const parent = element.parentNode!; element.remove(); parent.appendChild(element); });
  await expect(cell).toHaveValue('later');
  page.once('dialog', dialog => dialog.accept());
  await session.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(cell).toHaveValue('changed\n');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});

test('cell keyboard Save As and undo/redo operate on the shared source history', async ({ page }) => {
  const session = await open(page, JSON.stringify(notebook()));
  const cell = session.getByRole('textbox', { name: 'Cell source', exact: true });
  await cell.fill('changed');
  await cell.press('ControlOrMeta+z');
  await expect(cell).toHaveValue('print("original")\nsecond\n');
  await cell.press('ControlOrMeta+Shift+z');
  await expect(cell).toHaveValue('changed');
  const result = page.waitForEvent('download');
  await cell.press('ControlOrMeta+s');
  await saveReadModeWithKeyboard(session);
  expect(JSON.parse((await readFile((await (await result).path())!)).toString()).cells[0].source).toEqual(['changed']);
});

for (const [source, error] of [
  ['{"nbformat":3,"cells":[]}', 'nbformat 4'],
  ['{"nbformat":4,"cells":[{"cell_type":"code","source":[1]}]}', 'string or string-array'],
  ['{"nbformat":4,"cells":[],"cells":[]}', 'Duplicate JSON keys'],
  ['{"nbformat":4,"cells":[{"cell_type":"code","source":"a","source":"b"}]}', 'Duplicate JSON keys'],
  ['{"nbformat":4,"cells":[', 'JSON'],
] as const) {
  test(`invalid structured notebooks remain available for source repair: ${source}`, async ({ page }) => {
    const session = await open(page, source);
    await expect(session.getByRole('alert')).toContainText(error);
    await expect(session.getByRole('textbox', { name: 'Cell source', exact: true })).toHaveCount(0);
    await enterEditing(session, 'source');
    const editor = session.getByRole('textbox', { name: 'Source editor', exact: true });
    await editor.focus();
    await editor.press('ControlOrMeta+a');
    await page.keyboard.insertText(JSON.stringify(notebook()));
    await enterEditing(session, 'notebook');
    await expect(session.getByRole('textbox', { name: 'Cell source', exact: true })).toBeEnabled();
  });
}

test('empty notebooks and unknown cell types do not expose misleading edit controls', async ({ page }) => {
  let session = await open(page, '{"nbformat":4,"cells":[]}');
  await expect(session.getByRole('spinbutton', { name: 'Cell number', exact: true })).toBeDisabled();
  await expect(session.getByRole('textbox', { name: 'Cell source', exact: true })).toHaveCount(0);
  session = await open(page, '{"nbformat":4,"cells":[{"cell_type":"extension","source":"keep","unknown":true}]}');
  await expect(session.getByRole('textbox', { name: 'Cell source', exact: true })).toBeDisabled();
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});

test('invalid cell indices report errors and leave the current selection unchanged', async ({ page }) => {
  const session = await open(page, JSON.stringify(notebook()));
  for (const number of ['', '0', '-1', '4', '1.5']) {
    await select(session, number);
    await expect(session.getByRole('alert')).toContainText('existing cell number');
    await expect(session.getByRole('spinbutton', { name: 'Cell number', exact: true })).toHaveValue('1');
    await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  }
  await select(session, '2');
  await expect(session.getByRole('alert')).toHaveCount(0);
  await expect(session.getByRole('textbox', { name: 'Cell source', exact: true })).toHaveValue('# Original');
});

test('cell edits refuse oversized drafts without losing the original source', async ({ page }) => {
  const session = await open(page, JSON.stringify(notebook()));
  const cell = session.getByRole('textbox', { name: 'Cell source', exact: true });
  await cell.fill('x'.repeat(5 * 1024 * 1024));
  await expect(session.getByRole('alert')).toContainText('limited to 5 MB');
  await expect(cell).toHaveValue('print("original")\nsecond\n');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await cell.fill('valid');
  expect(JSON.parse(await download(page, session)).cells[0].source).toEqual(['valid']);
});

test('JSON complexity limits refuse cell mode without limiting source editing', async ({ page }) => {
  for (const unknown of [
    '['.repeat(65) + '0' + ']'.repeat(65),
    '[' + Array.from({ length: 100_001 }, () => '0').join(',') + ']',
  ]) {
    const session = await open(page, `{"nbformat":4,"cells":[],"unknown":${unknown}}`);
    await expect(session.getByRole('alert')).toContainText('JSON depth 64 and 100,000 values');
    await enterEditing(session, 'source');
    await expect(session.getByRole('textbox', { name: 'Source editor', exact: true })).toBeVisible();
  }
});

test('source token scanning handles escaped keys, nested producer data and repeated edits without changing other tokens', async ({ page }) => {
  const original = String.raw`{
  "nbformat": 4,
  "producer": {"source": ["keep"], "quote": "escaped \" braces { } [ ]"},
  "cells": [
    {"cell_type":"code", "\u0073ource":[], "metadata":{"source":"nested"}, "outputs":[]},
    {"cell_type":"raw", "source":["a","b"], "opaque":1.234567890123456789}
  ]}`;
  const session = await open(page, original);
  const cell = session.getByRole('textbox', { name: 'Cell source', exact: true });
  await cell.fill('first\n\n');
  await cell.fill('second\nlast');
  await select(session, '2');
  await cell.fill('ab');
  await cell.fill('raw "escaped"\\value');
  expect(await download(page, session)).toBe(original
    .replace(String.raw`"\u0073ource":[]`, String.raw`"\u0073ource":["second\n","last"]`)
    .replace('["a","b"]', String.raw`["raw \"escaped\"\\value"]`));
});

test('cell mode accepts the exact JSON depth and value boundaries', async ({ page }) => {
  for (const unknown of [
    '['.repeat(63) + '0' + ']'.repeat(63),
    '[' + Array.from({ length: 99_993 }, () => '0').join(',') + ']',
  ]) {
    // Root, nbformat, cells array, cell, cell_type, source and unknown array add seven values.
    const original = `{"nbformat":4,"cells":[{"cell_type":"raw","source":"a"}],"unknown":${unknown}}`;
    const session = await open(page, original);
    await session.getByRole('textbox', { name: 'Cell source', exact: true }).fill('b');
    expect(await download(page, session)).toBe(original.replace('"source":"a"', '"source":"b"'));
  }
});
