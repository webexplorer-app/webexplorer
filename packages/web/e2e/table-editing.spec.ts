import { commitEditing, saveReadModeWithKeyboard, enterEditing, expectPanelBoundary, expectPanelSpacing, fileToolbar, leaveEditing } from './editing-helpers';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as XLSX from 'xlsx';
import initSqlJs from 'sql.js';

const sqlModule = initSqlJs({ locateFile: () => createRequire(import.meta.url).resolve('sql.js/dist/sql-wasm.wasm') });

async function database(source: string) {
  const SQL = await sqlModule;
  const db = new SQL.Database();
  try { db.run(source); return Buffer.from(db.export()); }
  finally { db.close(); }
}

test('SQLite table navigation sticks below its outer toolbar and scrolls independently', async ({ page }) => {
  const bytes = await database(
    'CREATE TABLE a_items(value INTEGER); INSERT INTO a_items VALUES '
    + Array.from({ length: 100 }, (_, index) => `(${index})`).join(',') + ';'
    + Array.from({ length: 40 }, (_, index) => `CREATE TABLE z_extra${index}(value INTEGER);`).join('\n'),
  );
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({ name: 'long.db', mimeType: '', buffer: bytes });
  const viewer = page.locator('sqlite-viewer');
  await expect(viewer.locator('tbody tr')).toHaveCount(100, { timeout: 15000 });
  await page.evaluate(() => window.scrollTo(0, 500));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(400);
  const navigation = viewer.locator('.table-list');
  await expectPanelBoundary(navigation, false);
  const toolbar = fileToolbar(page);
  await expectPanelSpacing(navigation, toolbar);
  const scrollY = await page.evaluate(() => window.scrollY);
  await navigation.hover();
  await page.mouse.wheel(0, 200);
  await expect.poll(() => navigation.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
});

async function query(bytes: Buffer, sql: string) {
  const SQL = await sqlModule;
  const db = new SQL.Database(bytes);
  try { return db.exec(sql)[0]?.values ?? []; }
  finally { db.close(); }
}

async function openTable(page: Page, name: string, bytes: string | Buffer, mimeType = '') {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({
    name, mimeType, buffer: typeof bytes === 'string' ? Buffer.from(bytes) : bytes,
  });
  const session = page.locator('file-viewer > table-editor').first();
  await expect(session.getByRole('button', { name: 'Edit', exact: true })).toBeVisible({ timeout: 15000 });
  await enterEditing(session);
  await expect(session.getByRole('button', { name: 'Exit', exact: true })).toBeEnabled({ timeout: 15000 });
  return session;
}

async function changeCell(session: Locator, name: string, text: string) {
  const input = session.getByRole('textbox', { name, exact: true });
  await expect(input).toBeEnabled({ timeout: 15000 });
  await input.fill(text);
  await input.press('Tab');
}

async function download(page: Page, session: Locator) {
  await enterEditing(session);
  await commitEditing(session);
  const result = page.waitForEvent('download');
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  const file = await result;
  expect(file.suggestedFilename()).toBe(await session.evaluate(element => (element as HTMLElement & { file: File }).file.name));
  await enterEditing(session);
  return readFile((await file.path())!);
}

async function originalBytes(session: Locator) {
  const base64 = await session.evaluate(element => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => typeof reader.result === 'string'
      ? resolve(reader.result.slice(reader.result.indexOf(',') + 1)) : reject(new Error('Expected a data URL'));
    reader.readAsDataURL((element as HTMLElement & { file: File }).file);
  }));
  return Buffer.from(base64, 'base64');
}

test('CSV cell patches preserve BOM, comments, quoting, mixed endings and unseen rows', async ({ page }) => {
  const original = '\uFEFF# producer comment\r\nname,value\n"alpha","old"\r\n"multi\nline","keep ""quotes"""\n'
    + Array.from({ length: 1001 }, (_, index) => `${index},unchanged`).join('\r\n') + '\r\n';
  const session = await openTable(page, 'source.csv', original);
  await expect(session.getByRole('row')).toHaveCount(1001);
  await changeCell(session, 'B2', 'new,"quoted"\nline');
  const bytes = await download(page, session);
  expect(bytes.toString()).toBe(original.replace('"alpha","old"', '"alpha","new,""quoted""\nline"'));
  expect(await originalBytes(session)).toEqual(Buffer.from(original));
  await leaveEditing(session);
  const viewer = session.locator('excel-viewer, csv-viewer');
  expect(await viewer.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(bytes.toString().replace(/^\uFEFF/, ''));
});

test('CSV quoted empties, commas and comment-like values remain valid data', async ({ page }) => {
  const session = await openTable(page, 'source.csv', 'header\none\n"two"\n');
  await changeCell(session, 'A2', '');
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await changeCell(session, 'A3', '#not a comment, "text"');
  expect((await download(page, session)).toString()).toBe('header\n""\n"#not a comment, ""text"""\n');
});

test('CSV cell patches retain inline comments and literal quoted comment characters', async ({ page }) => {
  const original = 'name,value\nalpha,old# inline comment\r\n"has#hash","quoted"# preserved\n';
  const session = await openTable(page, 'comments.csv', original);
  await expect(session.getByRole('textbox', { name: 'B2', exact: true })).toHaveValue('old');
  await changeCell(session, 'B2', 'new');
  await expect(session.getByRole('textbox', { name: 'A3', exact: true })).toHaveValue('has#hash');
  await changeCell(session, 'B3', 'updated');
  expect((await download(page, session)).toString()).toBe('name,value\nalpha,new# inline comment\r\n"has#hash","updated"# preserved\n');
});

test('cell history, save baseline, discard and keyboard download are shared across preview switches', async ({ page }) => {
  const session = await openTable(page, 'source.csv', 'name,value\nalpha,old\n');
  await changeCell(session, 'B2', 'new');
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await session.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(session.getByRole('textbox', { name: 'B2', exact: true })).toHaveValue('old');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await session.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(session.getByRole('textbox', { name: 'B2', exact: true })).toHaveValue('new');
  const result = page.waitForEvent('download');
  await session.getByRole('textbox', { name: 'B2', exact: true }).press('ControlOrMeta+s');
  await saveReadModeWithKeyboard(session);
  expect((await readFile((await (await result).path())!)).toString()).toContain('alpha,new');
  await enterEditing(session);
  await changeCell(session, 'B2', 'later');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeEnabled();
  page.once('dialog', dialog => dialog.dismiss());
  await session.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(session.getByRole('textbox', { name: 'B2', exact: true })).toHaveValue('later');
  page.once('dialog', dialog => dialog.accept());
  await session.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(session.getByRole('textbox', { name: 'B2', exact: true })).toHaveValue('new');
  await leaveEditing(session);
  await enterEditing(session);
  await expect(session.getByRole('textbox', { name: 'B2', exact: true })).toHaveValue('new');
});

for (const [name, bytes, error] of [
  ['bad.csv', 'a,b\n"unterminated,b', 'Invalid comma-separated CSV'],
  ['bad.csv', Buffer.from([0xff, 0xfe]), 'encoded data'],
  ['large.csv', 'x'.repeat(5 * 1024 * 1024 + 1), 'limited to 5 MB'],
  ['wide.csv', Array.from({ length: 201 }, () => 'x').join(','), '200 displayed columns'],
  ['large-cells.csv', 'x,y\n'.repeat(50_001), '100,000 CSV cells'],
] as const) {
  test(`refuses unsupported cell input: ${error}`, async ({ page }) => {
    const session = await openTable(page, name, bytes);
    await expect(session.getByRole('alert')).toContainText(error);
    await expect(session.getByRole('button', { name: 'Save As', exact: true })).toHaveCount(0);
    expect(await originalBytes(session)).toEqual(typeof bytes === 'string' ? Buffer.from(bytes) : bytes);
  });
}

test('CSV accepts exactly the byte and cell limits without truncation', async ({ page }) => {
  const original = 'a,b\n' + 'x'.repeat(5 * 1024 * 1024 - 6) + ',y';
  const session = await openTable(page, 'limit.csv', original);
  await changeCell(session, 'B2', 'z');
  expect((await download(page, session)).toString()).toBe(original.slice(0, -1) + 'z');
});

test('CSV accepts exactly 100,000 cells and preserves all unseen rows', async ({ page }) => {
  const original = 'x,y\n'.repeat(50_000);
  const session = await openTable(page, 'cells.csv', original);
  await leaveEditing(session);
  const preview = session.locator('excel-viewer');
  await expect(preview.locator('tbody tr')).toHaveCount(1000);
  const rows = session.getByRole('combobox', { name: 'rows', exact: true });
  await rows.selectOption('49');
  await expect(preview.locator('tbody tr').last().locator('td')).toHaveText(['50000', 'x', 'y']);
  await expect(preview.locator('tbody tr')).toHaveCount(1000);
  await enterEditing(session);
  await changeCell(session, 'B1', 'z');
  expect((await download(page, session)).toString()).toBe('x,z\n' + original.slice(4));
});

test('spreadsheet preview pagination shows a partial last page and resets when switching sheets', async ({ page }) => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(
    Array.from({ length: 1001 }, (_, index) => [`value-${index + 1}`]),
  ), 'Large');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['small sheet']]), 'Small');
  const session = await openTable(page, 'pages.xlsx', Buffer.from(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })));
  await leaveEditing(session);
  const preview = session.locator('excel-viewer');
  const rows = session.getByRole('combobox', { name: 'rows', exact: true });
  await rows.selectOption('1');
  await expect(preview.locator('tbody tr')).toHaveCount(1);
  await expect(preview.locator('tbody td')).toHaveText(['1001', 'value-1001']);
  await preview.getByRole('button', { name: 'Small', exact: true }).click();
  await expect(rows).toHaveCount(0);
  await expect(preview.locator('tbody td')).toHaveText(['1', 'small sheet']);
  await preview.getByRole('button', { name: 'Large', exact: true }).click();
  await expect(rows).toHaveValue('0');
  await expect(preview.locator('tbody tr')).toHaveCount(1000);
  await expect(preview.locator('tbody tr').first().locator('td')).toHaveText(['1', 'value-1']);
});

test('cell navigation refuses to discard dirty edits and reconnect retains history', async ({ page }) => {
  const session = await openTable(page, 'source.csv', 'a,b\nold,keep\n');
  await changeCell(session, 'A2', 'new');
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(session.getByRole('textbox', { name: 'A2', exact: true })).toHaveValue('new');
  await session.evaluate(element => { const parent = element.parentNode!; element.remove(); parent.appendChild(element); });
  await expect(session.getByRole('textbox', { name: 'A2', exact: true })).toHaveValue('new');
  await session.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(session.getByRole('textbox', { name: 'A2', exact: true })).toHaveValue('old');
});

test('focused uncommitted cells are protected and keyboard Save As commits them', async ({ page }) => {
  const session = await openTable(page, 'source.csv', 'a,b\nold,keep\n');
  const input = session.getByRole('textbox', { name: 'A2', exact: true });
  await input.fill('focused\nedit');
  const cancelled = await session.evaluate(element => {
    const discard = window.confirm;
    window.confirm = () => false;
    try { return !document.dispatchEvent(new Event('editing-leave-request', { cancelable: true })); }
    finally { window.confirm = discard; }
  });
  expect(cancelled).toBe(true);
  const result = page.waitForEvent('download');
  await input.press('ControlOrMeta+s');
  await saveReadModeWithKeyboard(session);
  expect((await readFile((await (await result).path())!)).toString()).toBe('a,b\n"focused\nedit",keep\n');
  await enterEditing(session);
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});

test('a delayed cell load cannot overwrite a replacement file', async ({ page }) => {
  const session = await openTable(page, 'original.csv', 'a,b\noriginal,keep\n');
  await expect(session.getByRole('textbox', { name: 'A2', exact: true })).toBeVisible();
  await session.evaluate(element => {
    const target = element as HTMLElement & { file: File };
    const read = target.file.arrayBuffer.bind(target.file);
    target.file.arrayBuffer = () => new Promise(resolve => {
      document.addEventListener('finish-table-read', () => { void read().then(resolve); }, { once: true });
    });
    const parent = target.parentNode!;
    target.remove();
    parent.appendChild(target);
  });
  await page.locator('file-viewer').first().evaluate(element => {
    (element as HTMLElement & { file: File }).file = new File(['a,b\nreplacement,keep\n'], 'replacement.csv');
  });
  await enterEditing(session);
  await expect(session.getByRole('textbox', { name: 'A2', exact: true })).toHaveValue('replacement');
  await session.evaluate(() => document.dispatchEvent(new Event('finish-table-read')));
  await expect(session.getByRole('textbox', { name: 'A2', exact: true })).toHaveValue('replacement');
  await changeCell(session, 'A2', 'updated');
  expect((await download(page, session)).toString()).toBe('a,b\nupdated,keep\n');
});

test('CSV export limits reject growing edits without losing the original state', async ({ page }) => {
  const original = 'a,b\n' + 'x'.repeat(5 * 1024 * 1024 - 6) + ',y';
  const session = await openTable(page, 'limit.csv', original);
  await changeCell(session, 'B2', 'too large');
  await expect(session.getByRole('alert')).toContainText('limited to 5 MB', { timeout: 15000 });
  await expect(session.getByRole('textbox', { name: 'B2', exact: true })).toHaveValue('y');
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await changeCell(session, 'B2', 'z');
  expect((await download(page, session)).toString()).toBe(original.slice(0, -1) + 'z');
});

function workbook() {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['name', 'value', 'formula'], ['alpha', 2, 0]]);
  sheet.C2 = { t: 'n', f: 'B2*2', v: 4 };
  sheet.B2.z = '0.00';
  sheet.A1005 = { t: 's', v: 'unseen' };
  sheet['!ref'] = 'A1:C1005';
  sheet['!merges'] = [{ s: { r: 2, c: 0 }, e: { r: 2, c: 1 } }];
  XLSX.utils.book_append_sheet(book, sheet, 'Main');
  const other = XLSX.utils.aoa_to_sheet([['untouched', 7]]);
  XLSX.utils.book_append_sheet(book, other, 'Other');
  return book;
}

test('XLSX edits typed cells while retaining other sheets, formulas, formats and unseen cells', async ({ page }) => {
  const original = Buffer.from(XLSX.write(workbook(), { type: 'buffer', bookType: 'xlsx' }));
  const session = await openTable(page, 'source.xlsx', original);
  await expect(session.getByText('Formulas are not recalculated here.', { exact: false })).toBeVisible();
  await changeCell(session, 'B2', '3');
  const bytes = await download(page, session);
  const book = XLSX.read(bytes, { type: 'buffer', cellStyles: true, cellNF: true });
  expect(book.SheetNames).toEqual(['Main', 'Other']);
  expect(book.Sheets.Main.B2).toMatchObject({ t: 'n', v: 3, z: '0.00' });
  expect(book.Sheets.Main.C2).toMatchObject({ f: 'B2*2' });
  expect(book.Sheets.Main.A1005.v).toBe('unseen');
  expect(book.Sheets.Other.A1.v).toBe('untouched');
  expect(book.Sheets.Main['!merges']).toEqual(workbook().Sheets.Main['!merges']);
  expect(await originalBytes(session)).toEqual(original);
  await session.getByRole('combobox', { name: 'Table or sheet', exact: true }).selectOption('Other');
  await changeCell(session, 'A1', 'updated');
  const updated = XLSX.read(await download(page, session), { type: 'buffer' });
  expect(updated.Sheets.Main.B2.v).toBe(3);
  expect(updated.Sheets.Other.A1.v).toBe('updated');
});

test('XLSX rejects invalid numbers and array or merged cells remain read-only', async ({ page }) => {
  const book = workbook();
  delete book.Sheets.Main.A1005;
  book.Sheets.Main['!ref'] = 'A1:C3';
  book.Sheets.Main.C2.F = 'C2:C3';
  const session = await openTable(page, 'source.xlsx', Buffer.from(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })));
  await expect(session.getByRole('textbox', { name: 'A3', exact: true })).toBeDisabled();
  await expect(session.getByRole('textbox', { name: 'C2', exact: true })).toBeDisabled();
  await expect(session.getByRole('textbox', { name: 'C3', exact: true })).toBeDisabled();
  await changeCell(session, 'B2', 'NaN');
  await expect(session.getByRole('alert')).toContainText('finite number');
  await expect(session.getByRole('textbox', { name: 'B2', exact: true })).toHaveValue('2');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await changeCell(session, 'B2', '5');
  expect(XLSX.read(await download(page, session), { type: 'buffer' }).Sheets.Main.B2.v).toBe(5);
});

test('XLSX exports edited formula source, booleans and empty cells', async ({ page }) => {
  const book = workbook();
  book.Sheets.Main.A2 = { t: 'b', v: true };
  const session = await openTable(page, 'types.xlsx', Buffer.from(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })));
  await changeCell(session, 'C2', '=B2*3');
  await expect(session.getByRole('textbox', { name: 'C2', exact: true })).toHaveValue('B2*3');
  await changeCell(session, 'A2', 'false');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeEnabled();
  await session.getByRole('combobox', { name: 'B2 type', exact: true }).selectOption('null');
  await expect(session.getByRole('textbox', { name: 'B2', exact: true })).toBeDisabled();
  const updated = XLSX.read(await download(page, session), { type: 'buffer', sheetStubs: true });
  expect(updated.Sheets.Main.C2.f).toBe('B2*3');
  expect(updated.Sheets.Main.A2).toMatchObject({ t: 'b', v: false });
  expect(updated.Sheets.Main.B2?.v ?? null).toBeNull();
});

test('SQLite uses bound values and preserves all tables, BLOBs, generated values, triggers and unseen rows', async ({ page }) => {
  const original = await database(`
    CREATE TABLE "odd""table" (id INTEGER PRIMARY KEY, value TEXT, payload BLOB, doubled TEXT GENERATED ALWAYS AS (value || value) STORED);
    WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<1005)
    INSERT INTO "odd""table"(id,value,payload) SELECT x,'old',X'0001FF' FROM n;
    CREATE TABLE audit (message TEXT);
    CREATE TRIGGER edits AFTER UPDATE ON "odd""table" BEGIN INSERT INTO audit VALUES (new.value); END;
  `);
  const session = await openTable(page, 'source.sqlite', original);
  await session.getByRole('combobox', { name: 'Table or sheet', exact: true }).selectOption('odd"table');
  await expect(session.getByRole('textbox', { name: 'id1', exact: true })).toBeDisabled();
  await expect(session.getByRole('textbox', { name: 'payload1', exact: true })).toBeDisabled();
  await expect(session.getByRole('textbox', { name: 'doubled1', exact: true })).toBeDisabled();
  const draft = `quoted'; DROP TABLE audit; --`;
  await changeCell(session, 'value1', draft);
  const bytes = await download(page, session);
  expect(await query(bytes, 'SELECT value,doubled,hex(payload) FROM "odd""table" WHERE id=1')).toEqual([[draft, draft + draft, '0001FF']]);
  expect(await query(bytes, 'SELECT COUNT(*) FROM "odd""table"')).toEqual([[1005]]);
  expect(await query(bytes, 'SELECT value FROM "odd""table" WHERE id=1005')).toEqual([['old']]);
  expect(await query(bytes, 'SELECT message FROM audit')).toEqual([[draft]]);
  expect(await originalBytes(session)).toEqual(original);
  await session.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(session.getByRole('textbox', { name: 'value1', exact: true })).toHaveValue('old');
  await session.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(session.getByRole('textbox', { name: 'value1', exact: true })).toHaveValue(draft);
});

test('SQLite constraints roll back without changing history and composite primary keys target one row', async ({ page }) => {
  const original = await database(`
    CREATE TABLE items (a TEXT, b INTEGER, value INTEGER CHECK(value>0), PRIMARY KEY(a,b)) WITHOUT ROWID;
    INSERT INTO items VALUES ('a',1,2),('a',2,3);
    CREATE TABLE parent(id INTEGER PRIMARY KEY); INSERT INTO parent VALUES(1);
    CREATE TABLE child(id INTEGER PRIMARY KEY, parent INTEGER REFERENCES parent(id)); INSERT INTO child VALUES(1,1);
  `);
  const session = await openTable(page, 'source.db', original);
  await session.getByRole('combobox', { name: 'Table or sheet', exact: true }).selectOption('items');
  await changeCell(session, 'value1', '-1');
  await expect(session.getByRole('alert')).toContainText('CHECK constraint failed');
  await expect(session.getByRole('textbox', { name: 'value1', exact: true })).toHaveValue('2');
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await changeCell(session, 'value1', '9');
  expect(await query(await download(page, session), 'SELECT a,b,value FROM items ORDER BY b')).toEqual([['a', 1, 9], ['a', 2, 3]]);
  await session.getByRole('combobox', { name: 'Table or sheet', exact: true }).selectOption('child');
  await changeCell(session, 'parent1', '99');
  await expect(session.getByRole('alert')).toContainText('FOREIGN KEY constraint failed');
  await expect(session.getByRole('textbox', { name: 'parent1', exact: true })).toHaveValue('1');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});

test('SQLite missing or nullable keys remain read-only, and explicit NULL exports correctly', async ({ page }) => {
  const original = await database(`
    CREATE TABLE a_no_key(value TEXT); INSERT INTO a_no_key VALUES('old');
    CREATE TABLE b_nullable(id TEXT PRIMARY KEY,value TEXT); INSERT INTO b_nullable VALUES(NULL,'old');
    CREATE TABLE c_safe(id INTEGER PRIMARY KEY,value TEXT); INSERT INTO c_safe VALUES(1,'old');
    CREATE TABLE d_unsafe(id INTEGER PRIMARY KEY,value TEXT); INSERT INTO d_unsafe VALUES(9007199254740993,'old');
  `);
  const session = await openTable(page, 'source.db', original);
  await expect(session.getByRole('textbox', { name: 'value1', exact: true })).toBeDisabled();
  await session.getByRole('combobox', { name: 'Table or sheet', exact: true }).selectOption('b_nullable');
  await expect(session.getByRole('textbox', { name: 'value1', exact: true })).toBeDisabled();
  await session.getByRole('combobox', { name: 'Table or sheet', exact: true }).selectOption('d_unsafe');
  await expect(session.getByRole('textbox', { name: 'value1', exact: true })).toBeDisabled();
  await session.getByRole('combobox', { name: 'Table or sheet', exact: true }).selectOption('c_safe');
  await session.getByRole('combobox', { name: 'value1 type', exact: true }).selectOption('null');
  expect(await query(await download(page, session), 'SELECT value FROM c_safe')).toEqual([[null]]);
});

test('legacy and macro Excel formats keep read-only viewers without misleading edit controls', async ({ page }) => {
  for (const extension of ['xls', 'xlsm']) {
    const bytes = Buffer.from(XLSX.write(workbook(), { type: 'buffer', bookType: extension === 'xls' ? 'biff8' : 'xlsm' }));
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.locator('file-picker input[type="file"]').setInputFiles({ name: `source.${extension}`, mimeType: '', buffer: bytes });
    await expect(page.locator('excel-viewer')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('table-editor, source-editor')).toHaveCount(0);
  }
});

function byteName(offset: number) {
  return `Byte 0x${offset.toString(16).toUpperCase().padStart(8, '0')}`;
}

async function jumpToByte(session: Locator, offset: string) {
  const input = session.getByRole('textbox', { name: 'Byte offset', exact: true });
  await input.fill(offset);
  await input.press('Tab');
}

test('byte editing preserves non-UTF8 data, BOM and every unmodified byte', async ({ page }) => {
  const original = Buffer.from([0xef, 0xbb, 0xbf, 0xff, 0x80, 0x00, 0x0d, 0x0a]);
  const session = await openTable(page, 'source.bin', original, 'application/octet-stream');
  await expect(session.getByText('Raw byte edits can invalidate the file format.', { exact: false })).toBeVisible();
  await changeCell(session, byteName(0), 'AB');
  const bytes = await download(page, session);
  const expected = Buffer.from(original);
  expected[0] = 0xab;
  expect(bytes).toEqual(expected);
  expect(await originalBytes(session)).toEqual(original);
  await leaveEditing(session);
  expect(await session.locator('hex-viewer').evaluate(element => (element as HTMLElement & { file: File }).file.type)).toBe('application/octet-stream');
  await expect(session.locator('hex-viewer .hex-row .byte').first()).toHaveText('AB');
  await enterEditing(session);
  await expect(session.getByRole('textbox', { name: byteName(0), exact: true })).toHaveValue('AB');
});

test('byte paging edits the final partial row without extending or truncating the file', async ({ page }) => {
  const original = Buffer.alloc(4097, 0x41);
  const session = await openTable(page, 'pages.dat', original);
  await expect(session.getByRole('row')).toHaveCount(257);
  await expect(session.getByRole('button', { name: 'Previous rows', exact: true })).toBeDisabled();
  await expect(session.getByRole('textbox', { name: byteName(4096), exact: true })).toHaveCount(0);
  await session.getByRole('button', { name: 'Next rows', exact: true }).click();
  await expect(session.getByRole('textbox', { name: byteName(4096), exact: true })).toHaveValue('41');
  await expect(session.locator('.grid textarea')).toHaveCount(1);
  await expect(session.getByRole('button', { name: 'Next rows', exact: true })).toBeDisabled();
  await changeCell(session, byteName(4096), 'FF');
  await session.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(session.getByRole('textbox', { name: byteName(4096), exact: true })).toHaveValue('41');
  await session.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(session.getByRole('textbox', { name: byteName(4096), exact: true })).toHaveValue('FF');
  await session.getByRole('button', { name: 'Previous rows', exact: true }).click();
  await changeCell(session, byteName(0), '00');
  const bytes = await download(page, session);
  const expected = Buffer.from(original);
  expected[0] = 0;
  expected[4096] = 0xff;
  expect(bytes).toEqual(expected);
});

test('byte offset jumps reach data beyond the hex preview limit and focus the exact requested byte', async ({ page }) => {
  const original = Buffer.alloc(1024 * 1024 + 19, 0x41);
  const session = await openTable(page, 'large.bin', original);
  const offset = 1024 * 1024 + 17;
  await jumpToByte(session, `0x${offset.toString(16)}`);
  await expect(session.getByRole('textbox', { name: byteName(offset), exact: true })).toBeFocused();
  await changeCell(session, byteName(offset), 'FF');
  await jumpToByte(session, String(original.length - 1));
  await expect(session.getByRole('textbox', { name: byteName(original.length - 1), exact: true })).toBeFocused();
  await changeCell(session, byteName(original.length - 1), '00');
  const bytes = await download(page, session);
  const expected = Buffer.from(original);
  expected[offset] = 0xff;
  expected[expected.length - 1] = 0;
  expect(bytes).toEqual(expected);
  expect(await originalBytes(session)).toEqual(original);
});

test('invalid bytes leave the draft and history unchanged, and case-only changes are not edits', async ({ page }) => {
  const session = await openTable(page, 'invalid.bin', Buffer.from([0xff]));
  for (const text of ['', 'F', 'FFF', '0xFF', 'GG', '-1', '1.5', 'FF\n00', ' FF ']) {
    await changeCell(session, byteName(0), text);
    await expect(session.getByRole('alert')).toContainText('exactly two hexadecimal digits');
    await expect(session.getByRole('textbox', { name: byteName(0), exact: true })).toHaveValue('FF');
    await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
    await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  }
  await changeCell(session, byteName(0), 'ff');
  await expect(session.getByRole('textbox', { name: byteName(0), exact: true })).toHaveValue('FF');
  await expect(session.getByRole('alert')).toHaveCount(0);
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await changeCell(session, byteName(0), '00');
  expect(await download(page, session)).toEqual(Buffer.from([0]));
});

test('invalid byte offsets report errors without moving the grid or creating edits', async ({ page }) => {
  const session = await openTable(page, 'offsets.bin', Buffer.alloc(17, 0x41));
  for (const offset of ['', '-1', '17', '0x11', 'Infinity', '1.5', 'nope', '9007199254740993']) {
    await jumpToByte(session, offset);
    await expect(session.getByRole('alert')).toContainText('offset within the file');
    await expect(session.getByRole('textbox', { name: byteName(0), exact: true })).toHaveValue('41');
    await expect(session.getByRole('textbox', { name: 'Byte offset', exact: true })).toHaveValue('0x0');
    await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  }
  await jumpToByte(session, '0x10');
  await expect(session.getByRole('textbox', { name: byteName(16), exact: true })).toBeFocused();
  await expect(session.getByRole('alert')).toHaveCount(0);
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});

test('byte navigation, discard and reconnect preserve the saved baseline on other pages', async ({ page }) => {
  const session = await openTable(page, 'history.bin', Buffer.alloc(4097, 0x41));
  await session.getByRole('button', { name: 'Next rows', exact: true }).click();
  await changeCell(session, byteName(4096), 'FF');
  await download(page, session);
  await changeCell(session, byteName(4096), '00');
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(session.getByRole('textbox', { name: byteName(4096), exact: true })).toHaveValue('00');
  await session.evaluate(element => { const parent = element.parentNode!; element.remove(); parent.appendChild(element); });
  await expect(session.getByRole('textbox', { name: byteName(4096), exact: true })).toHaveValue('00');
  page.once('dialog', dialog => dialog.accept());
  await session.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(session.getByRole('textbox', { name: byteName(4096), exact: true })).toHaveValue('FF');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});

test('keyboard Save As commits a focused byte without losing surrounding bytes', async ({ page }) => {
  const session = await openTable(page, 'shortcut.bin', Buffer.from([0, 1, 2]));
  const input = session.getByRole('textbox', { name: byteName(1), exact: true });
  await input.fill('FF');
  const result = page.waitForEvent('download');
  await input.press('ControlOrMeta+s');
  await saveReadModeWithKeyboard(session);
  expect(await readFile((await (await result).path())!)).toEqual(Buffer.from([0, 0xff, 2]));
  await enterEditing(session);
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});

test('byte editing accepts exactly 5 MiB and preserves all bytes in the download', async ({ page }) => {
  const original = Buffer.alloc(5 * 1024 * 1024, 0x41);
  const session = await openTable(page, 'limit.bin', original);
  await jumpToByte(session, String(original.length - 1));
  await changeCell(session, byteName(original.length - 1), 'FF');
  const expected = Buffer.from(original);
  expected[expected.length - 1] = 0xff;
  expect(await download(page, session)).toEqual(expected);
  expect(await originalBytes(session)).toEqual(original);
});

test('oversized byte input is refused rather than truncated', async ({ page }) => {
  const original = Buffer.alloc(5 * 1024 * 1024 + 1, 0x41);
  const session = await openTable(page, 'oversize.bin', original);
  await expect(session.getByRole('alert')).toContainText('limited to 5 MB');
  await expect(session.getByRole('button', { name: 'Save As', exact: true })).toHaveCount(0);
  expect(await originalBytes(session)).toEqual(original);
});

test('empty byte files expose no writable bytes or misleading navigation', async ({ page }) => {
  const session = await openTable(page, 'empty.bin', Buffer.alloc(0));
  await expect(session.locator('.grid textarea')).toHaveCount(0);
  await expect(session.getByRole('button', { name: 'Previous rows', exact: true })).toBeDisabled();
  await expect(session.getByRole('button', { name: 'Next rows', exact: true })).toBeDisabled();
  await expect(session.getByRole('textbox', { name: 'Byte offset', exact: true })).toBeDisabled();
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});

test('the legacy non-lazy binary viewer shares byte editing without exporting its truncated preview', async ({ page }) => {
  const original = Buffer.alloc(1030, 0x41);
  await openTable(page, 'legacy.bin', original);
  await page.locator('file-viewer').first().evaluate(element => element.dispatchEvent(new CustomEvent('viewer-selected', {
    detail: { viewerId: 'binary', viewer: 'binary-viewer', lazyLoad: false }, bubbles: true, composed: true,
  })));
  const session = page.locator('file-viewer > table-editor').first();
  await enterEditing(session);
  await changeCell(session, byteName(1029), 'FF');
  const expected = Buffer.from(original);
  expected[1029] = 0xff;
  expect(await download(page, session)).toEqual(expected);
  await leaveEditing(session);
  await expect(session.locator('binary-viewer .binary-viewer div')).toHaveCount(1024);
  expect(await originalBytes(session)).toEqual(original);
});
