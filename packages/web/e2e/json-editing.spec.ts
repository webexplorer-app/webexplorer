import { commitEditing, saveReadModeWithKeyboard, enterEditing, leaveEditing } from './editing-helpers';
import { test, expect, type Page, type Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function open(page: Page, source: string, name = 'source.json') {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({ name, mimeType: '', buffer: Buffer.from(source) });
  const session = page.locator('file-viewer > source-editor').first();
  await expect(session.getByRole('button', { name: 'Edit', exact: true, includeHidden: true })).toBeAttached({ timeout: 15000 });
  await enterEditing(session, 'json');
  await expect(session.locator('json-editor')).toBeVisible({ timeout: 15000 });
  return session;
}

async function pointer(session: Locator, path: string) {
  const input = session.getByRole('textbox', { name: 'JSON Pointer', exact: true });
  await input.fill(path);
  await input.press('Tab');
}

async function field(session: Locator, value: string) {
  await session.getByRole('textbox', { name: 'Field value', exact: true }).fill(value);
  await session.getByRole('button', { name: 'Apply field', exact: true }).click();
}

async function download(page: Page, session: Locator) {
  await enterEditing(session);
  await commitEditing(session);
  const result = page.waitForEvent('download');
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  const file = await result;
  expect(file.suggestedFilename()).toBe(await session.evaluate(element => (element as HTMLElement & { file: File }).file.name));
  await enterEditing(session, 'json');
  return (await readFile((await file.path())!)).toString();
}

test('typed edits patch only the selected scalar and preserve exact raw numeric tokens, BOM and CRLF', async ({ page }) => {
  const original = '\uFEFF{\r\n "large":9007199254740993, "precise":1.234567890123456789, "name":"original", "unknown":{"keep":[null,true]}\r\n}';
  const session = await open(page, original);
  await pointer(session, '/name');
  await field(session, 'new "quoted"\ntext');
  expect(await download(page, session)).toBe(original.replace('"original"', '"new \\"quoted\\"\\ntext"'));
  expect(await session.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(original.slice(1));
  await pointer(session, '/large');
  await field(session, '9007199254740995');
  const result = await download(page, session);
  expect(result).toContain('"large":9007199254740995');
  expect(result).toContain('"precise":1.234567890123456789');
});

test('JSON Pointer escapes handle slash, tilde, empty, numeric and escaped property keys', async ({ page }) => {
  const original = String.raw`{"a/b":{"~key":["x",{"":"y"}]},"0":"zero","\u0065scaped":"value","__proto__":{"safe":true}}`;
  const session = await open(page, original);
  await pointer(session, '/a~1b/~0key/1/');
  await field(session, 'empty key');
  await pointer(session, '/0');
  await field(session, 'numeric key');
  await pointer(session, '/escaped');
  await field(session, 'unicode key');
  const result = await download(page, session);
  expect(result).toBe(original.replace('"y"', '"empty key"').replace('"zero"', '"numeric key"').replace('"value"', '"unicode key"'));
  expect(await page.evaluate(() => Object.hasOwn(Object.prototype, 'safe'))).toBe(false);
});

test('scalar conversion supports exact numbers, booleans and null without rebuilding objects', async ({ page }) => {
  const session = await open(page, '{"value":"old","other":[true,null,1]}');
  const type = session.getByRole('combobox', { name: 'Field type', exact: true });
  await type.selectOption('number');
  await field(session, '-0.1234567890123456789e+20');
  expect(await download(page, session)).toBe('{"value":-0.1234567890123456789e+20,"other":[true,null,1]}');
  await type.selectOption('boolean');
  await field(session, 'false');
  expect(await download(page, session)).toBe('{"value":false,"other":[true,null,1]}');
  await type.selectOption('null');
  await session.getByRole('button', { name: 'Apply field', exact: true }).click();
  await expect(session.getByRole('textbox', { name: 'Field value', exact: true })).toBeDisabled();
  expect(await download(page, session)).toBe('{"value":null,"other":[true,null,1]}');
  await type.selectOption('string');
  await field(session, '');
  expect(await download(page, session)).toBe('{"value":"","other":[true,null,1]}');
});

test('invalid typed values report errors while leaving source and history unchanged', async ({ page }) => {
  const session = await open(page, '{"value":1}');
  for (const value of ['', '01', '+1', 'NaN', 'Infinity', '1.', '.5', '0x10', '[1]']) {
    await field(session, value);
    await expect(session.getByRole('alert')).toContainText('valid JSON number');
    await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
    await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  }
  await session.getByRole('combobox', { name: 'Field type', exact: true }).selectOption('boolean');
  await field(session, 'False');
  await expect(session.getByRole('alert')).toContainText('true/false');
  await field(session, 'true');
  expect(await download(page, session)).toBe('{"value":true}');
});

test('unapplied parameters and semantically unchanged string tokens do not create edits', async ({ page }) => {
  const original = String.raw`{"value":"\u0061"}`;
  const session = await open(page, original);
  await field(session, 'a');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await session.getByRole('textbox', { name: 'Field value', exact: true }).fill('unapplied');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await leaveEditing(session);
  expect(await session.locator('tree-viewer').evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(original);
});

test('JSON fields and source share history, discard, navigation, keyboard Save As and reconnect', async ({ page }) => {
  const session = await open(page, '{"value":"old"}');
  await field(session, 'new');
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(session.getByRole('textbox', { name: 'Field value', exact: true })).toHaveValue('new');
  await enterEditing(session, 'source');
  await expect(session.getByRole('textbox', { name: 'Source editor', exact: true })).toContainText('new');
  await session.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await session.getByRole('button', { name: 'Redo', exact: true }).click();
  await enterEditing(session, 'json');
  const result = page.waitForEvent('download');
  await session.getByRole('textbox', { name: 'Field value', exact: true }).press('ControlOrMeta+s');
  await saveReadModeWithKeyboard(session);
  expect((await readFile((await (await result).path())!)).toString()).toBe('{"value":"new"}');
  await enterEditing(session, 'json');
  await field(session, 'later');
  await session.evaluate(element => { const parent = element.parentNode!; element.remove(); parent.appendChild(element); });
  await expect(session.getByRole('textbox', { name: 'Field value', exact: true })).toHaveValue('later');
  page.once('dialog', dialog => dialog.accept());
  await session.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(session.getByRole('textbox', { name: 'Field value', exact: true })).toHaveValue('new');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});

test('NAODOC field edits preserve resources and provenance and use existing format validation', async ({ page }) => {
  const source = JSON.parse((await readFile(new URL('./fixtures/test.naodoc', import.meta.url), 'utf8')).replace(/^\uFEFF/, ''));
  source.Extra = { preserve: true };
  source.Resources = [{ Id: 'preserved', Kind: { Case: 'Binary', Fields: [] }, MediaType: 'application/octet-stream',
    LocalPath: null, Uri: 'https://example.invalid/resource.bin', Sha256: null, PixelWidth: null, PixelHeight: null,
    DurationMs: null, Metadata: { producer: 'original' }, RawProducerPayload: 'untouched' }];
  source.Sources = { 'body/0': { Case: 'PackagePath', Fields: [{ Part: 'original', Path: 'body/0', Page: null }] } };
  let externalRequests = 0;
  page.on('request', request => { if (request.url().includes('example.invalid')) externalRequests++; });
  const original = JSON.stringify(source, null, 2);
  const session = await open(page, original, 'source.naodoc');
  await pointer(session, '/Metadata/Title');
  await session.getByRole('combobox', { name: 'Field type', exact: true }).selectOption('string');
  await field(session, 'Field edited document');
  source.Metadata.Title = 'Field edited document';
  const result = await download(page, session);
  expect(result).toBe(original.replace('"Title": null', '"Title": "Field edited document"'));
  expect(JSON.parse(result)).toEqual(source);
  await leaveEditing(session);
  await expect(session.locator('naodoc-viewer').getByRole('heading', { name: 'Field edited document', exact: true })).toBeVisible();
  await enterEditing(session, 'json');
  await pointer(session, '/Metadata/Title');
  await session.getByRole('combobox', { name: 'Field type', exact: true }).selectOption('boolean');
  await field(session, 'false');
  let downloads = 0;
  page.on('download', () => downloads++);
  await session.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(session.getByRole('alert')).toBeVisible();
  expect(downloads).toBe(0);
  await session.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(session.getByRole('textbox', { name: 'Field value', exact: true })).toHaveValue('Field edited document');
  expect(externalRequests).toBe(0);
});

test('primitive roots are editable and empty containers expose no writable scalar fields', async ({ page }) => {
  let session = await open(page, '42');
  await field(session, '9007199254740993');
  expect(await download(page, session)).toBe('9007199254740993');
  await pointer(session, '');
  await expect(session.getByRole('alert')).toHaveCount(0);
  session = await open(page, '{"empty":{},"list":[]}');
  await expect(session.getByRole('button', { name: 'Apply field', exact: true })).toBeDisabled();
  await expect(session.getByRole('textbox', { name: 'Field value', exact: true })).toHaveCount(0);
});

test('invalid field numbers and pointers report errors without changing the selection', async ({ page }) => {
  const session = await open(page, '{"a":1,"b":"two"}');
  for (const value of ['', '0', '3', '1.5']) {
    const input = session.getByRole('spinbutton', { name: 'Field number', exact: true });
    await input.fill(value);
    await input.press('Tab');
    await expect(session.getByRole('alert')).toContainText('existing scalar field');
    await expect(input).toHaveValue('1');
  }
  for (const path of ['/missing', 'a', '/']) {
    await pointer(session, path);
    await expect(session.getByRole('alert')).toContainText('existing scalar field');
    await expect(session.getByRole('textbox', { name: 'JSON Pointer', exact: true })).toHaveValue('/a');
  }
  const input = session.getByRole('spinbutton', { name: 'Field number', exact: true });
  await input.fill('2');
  await input.press('Tab');
  await expect(session.getByRole('textbox', { name: 'Field value', exact: true })).toHaveValue('two');
});

for (const [source, error] of [
  ['{"x":1,"x":2}', 'Duplicate JSON keys'],
  ['{"x":', 'JSON'],
  ['{"x":' + '['.repeat(65) + '1' + ']'.repeat(65) + '}', 'depth 64'],
  ['{"Schema":"nao-doc/1","Metadata":{"Title":null,"Authors":[],"Language":null,"Created":null,"Modified":null,"Properties":{}},"Resources":[],"Sources":{},"DefaultPage":null,"Body":{"Case":"Fluid","Fields":[[]]},"Unknown":[' + Array(99_984).fill('1').join(',') + ']}', '100,000 values'],
] as const) {
  test(`field mode refuses ambiguous/invalid/complex JSON: ${error}`, async ({ page }) => {
    const session = await open(page, source, error === '100,000 values' ? 'source.naodoc' : 'source.json');
    await expect(session.getByRole('alert')).toContainText(error);
    await expect(session.getByRole('button', { name: 'Apply field', exact: true })).toBeDisabled();
    await enterEditing(session, 'source');
    await expect(session.getByRole('textbox', { name: 'Source editor', exact: true })).toBeVisible();
  });
}

test('field limits accept exact depth/value boundaries and refuse oversized replacements', async ({ page }) => {
  for (const source of [
    '{"x":' + '['.repeat(63) + '1' + ']'.repeat(63) + '}',
    '{"Schema":"nao-doc/1","Metadata":{"Title":null,"Authors":[],"Language":null,"Created":null,"Modified":null,"Properties":{}},"Resources":[],"Sources":{},"DefaultPage":null,"Body":{"Case":"Fluid","Fields":[[]]},"Unknown":["old",' + Array(99_982).fill('1').join(',') + ']}',
  ]) {
    const large = source.startsWith('{"Schema"');
    const session = await open(page, source, large ? 'source.naodoc' : 'source.json');
    if (large) {
      await pointer(session, '/Unknown/0');
      await field(session, 'new');
    } else await field(session, '2');
    const result = await download(page, session);
    expect(result).toBe(large ? source.replace('"old"', '"new"') : source.replace('1', '2'));
  }
  const session = await open(page, '{"x":"old"}');
  await field(session, 'x'.repeat(5 * 1024 * 1024));
  await expect(session.getByRole('alert')).toContainText('limited to 5 MB');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await field(session, 'new');
  expect(await download(page, session)).toBe('{"x":"new"}');
});

test('invalid JSON can be repaired through source mode and then edited as fields', async ({ page }) => {
  const session = await open(page, '{"value":');
  await expect(session.getByRole('alert')).toBeVisible();
  await enterEditing(session, 'source');
  const source = session.getByRole('textbox', { name: 'Source editor', exact: true });
  await source.fill('{"value":"repaired"}');
  await enterEditing(session, 'json');
  await expect(session.getByRole('textbox', { name: 'Field value', exact: true })).toHaveValue('repaired');
  await field(session, 'edited');
  expect(await download(page, session)).toBe('{"value":"edited"}');
});

test('JSON field controls fit narrow layouts and keyboard undo/redo preserves selection', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 });
  const session = await open(page, '{"a":1,"b":"original"}');
  await pointer(session, '/b');
  await field(session, 'changed');
  const input = session.getByRole('textbox', { name: 'Field value', exact: true });
  await input.press('ControlOrMeta+z');
  await expect(input).toHaveValue('original');
  await input.press('ControlOrMeta+Shift+z');
  await expect(input).toHaveValue('changed');
  expect(await session.locator('json-editor').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await session.getByRole('toolbar', { name: 'File viewer', exact: true }).first().evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test('file replacement resets JSON field mode and does not expose it for XML', async ({ page }) => {
  const session = await open(page, '{"a":"old","b":"two"}');
  await pointer(session, '/b');
  await page.locator('file-viewer').first().evaluate(element => {
    (element as HTMLElement & { file: File }).file = new File(['{"replacement":"new"}'], 'new.json');
  });
  await enterEditing(session, 'json');
  await expect(session.getByRole('textbox', { name: 'Field value', exact: true })).toHaveValue('new');
  await field(session, 'saved');
  expect(await download(page, session)).toBe('{"replacement":"saved"}');
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({ name: 'source.xml', mimeType: '', buffer: Buffer.from('<root>text</root>') });
  await expect(page.locator('file-viewer > source-editor').getByRole('button', { name: 'Edit', exact: true })).toBeVisible({ timeout: 15000 });
  await enterEditing(page.locator('file-viewer > source-editor'));
  await expect(page.locator('file-viewer > source-editor').getByRole('combobox', { name: 'Editing mode', exact: true })).toHaveCount(0);
});

test('oversized original JSON is refused without creating an editable partial field list', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  const source = '{"value":"' + 'x'.repeat(5 * 1024 * 1024) + '"}';
  await page.locator('file-picker input[type="file"]').setInputFiles({ name: 'source.json', mimeType: '', buffer: Buffer.from(source) });
  const session = page.locator('file-viewer > source-editor').first();
  await expect(session.getByRole('button', { name: 'Edit', exact: true })).toBeVisible({ timeout: 15000 });
  await enterEditing(session, 'json');
  await expect(session.getByRole('alert')).toContainText('limited to 5 MB');
  await expect(session.locator('json-editor')).toHaveCount(0);
  await expect(session.getByRole('button', { name: 'Save As', exact: true })).toHaveCount(0);
});

test('an exact 5 MiB JSON field export is accepted without truncating the replacement', async ({ page }) => {
  const session = await open(page, '{"x":"old"}');
  const value = 'x'.repeat(5 * 1024 * 1024 - Buffer.byteLength('{"x":""}'));
  await field(session, value);
  const result = await download(page, session);
  expect(Buffer.byteLength(result)).toBe(5 * 1024 * 1024);
  expect(result).toBe(`{"x":"${value}"}`);
});
