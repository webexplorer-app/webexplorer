import { commitEditing, saveReadModeWithKeyboard, enterEditing, leaveEditing } from './editing-helpers';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function openSource(page: Page, name: string, source: string | Buffer, mimeType = 'text/plain') {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({
    name, mimeType, buffer: typeof source === 'string' ? Buffer.from(source) : source,
  });
  const session = page.locator('file-viewer > source-editor').first();
  await expect(session.getByRole('toolbar', { name: 'File viewer', exact: true }).first()
    .getByRole('button', { name: 'Edit', exact: true, includeHidden: true })).toBeAttached({ timeout: 15000 });
  return session;
}

async function edit(session: Locator) {
  await enterEditing(session, 'source');
  const editor = session.getByRole('textbox', { name: 'Source editor', exact: true });
  await expect(editor).toBeVisible();
  return editor;
}

async function replaceSource(page: Page, editor: Locator, source: string) {
  await editor.focus();
  await editor.press('ControlOrMeta+a');
  await page.keyboard.insertText(source);
}

async function downloadSource(page: Page, session: Locator) {
  await enterEditing(session);
  await commitEditing(session);
  const download = page.waitForEvent('download');
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  const result = await download;
  const path = await result.path();
  expect(path).not.toBeNull();
  await enterEditing(session, 'source');
  return { name: result.suggestedFilename(), bytes: await readFile(path!) };
}

const formats = [
  ['source.js', 'const answer={value:1};', 'const answer={value:2};', 'code-viewer'],
  ['source.json', '{"value":1}', '{"value":2,"unknown":{"preserved":true}}', 'tree-viewer'],
  ['source.xml', '<root value="1"/>', '<root value="2"><!--preserved--></root>', 'tree-viewer'],
  ['source.md', '# Original', '# Updated', 'markdown-viewer'],
  ['source.mermaid', 'graph TD; A-->B;', 'graph TD; A-->C;', 'mermaid-viewer'],
  ['source.dot', 'digraph { A -> B }', 'digraph { A -> C }', 'graphviz-viewer'],
  ['source.puml', '@startuml\nA -> B\n@enduml', '@startuml\nA -> C\n@enduml', 'plantuml-viewer'],
  ['source.vg.json', '{"$schema":"https://vega.github.io/schema/vega/v5.json","marks":[]}', '{"$schema":"https://vega.github.io/schema/vega/v5.json","marks":[],"description":"Updated"}', 'vega-viewer'],
  ['source.geojson', '{"type":"FeatureCollection","features":[]}', '{"type":"FeatureCollection","features":[],"name":"Updated"}', 'geojson-viewer'],
  ['source.drawio', '<mxGraphModel><root/></mxGraphModel>', '<mxGraphModel><root/><UserData>Updated</UserData></mxGraphModel>', 'drawio-viewer'],
  ['source.excalidraw', '{"type":"excalidraw","elements":[]}', '{"type":"excalidraw","elements":[],"unknown":"Updated"}', 'excalidraw-viewer'],
  ['source.tmj', '{"type":"map","width":1,"height":1,"tilewidth":16,"tileheight":16,"layers":[],"tilesets":[]}', '{"type":"map","width":1,"height":1,"tilewidth":16,"tileheight":16,"layers":[],"tilesets":[],"properties":[{"name":"note","type":"string","value":"Updated"}]}', 'tiledmap-viewer'],
  ['source.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>', '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>', 'image-viewer'],
  ['source.ini', '[main]\nvalue=original', '[main]\nvalue=updated\nunknown=preserved', 'config-viewer'],
  ['source.srt', '1\n00:00:00,000 --> 00:00:01,000\nOriginal', '1\n00:00:00,000 --> 00:00:01,000\nUpdated', 'subtitle-viewer'],
  ['source.ics', 'BEGIN:VCALENDAR\nVERSION:2.0\nEND:VCALENDAR', 'BEGIN:VCALENDAR\nVERSION:2.0\nX-UNKNOWN:preserved\nEND:VCALENDAR', 'ical-viewer'],
  ['source.log', '2026-01-01 INFO Original', '2026-01-01 INFO Updated', 'log-viewer'],
  ['source.diff', '--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new', '--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+updated', 'diff-viewer'],
  ['source.url', '[InternetShortcut]\nURL=https://example.com', '[InternetShortcut]\nURL=https://example.org\nUnknown=preserved', 'url-viewer'],
  ['source.clipboard', '{"formats":[],"images":[]}', '{"formats":[],"images":[],"unknown":"preserved"}', 'clipboard-viewer'],
  ['source.ipynb', '{"nbformat":4,"nbformat_minor":5,"metadata":{},"cells":[]}', '{"nbformat":4,"nbformat_minor":5,"metadata":{"unknown":"preserved"},"cells":[]}', 'notebook-viewer'],
  ['source.rtf', '{\\rtf1\\ansi Original}', '{\\rtf1\\ansi Updated}', 'rtf-viewer'],
  ['source.eml', 'From: a@example.com\nTo: b@example.com\nSubject: Original\n\nBody', 'From: a@example.com\nTo: b@example.com\nSubject: Updated\n\nBody', 'email-viewer'],
  ['source.mbox', 'From a@example.com Mon Jan 01 00:00:00 2024\nSubject: Original\n\nBody\n', 'From a@example.com Mon Jan 01 00:00:00 2024\nSubject: Updated\n\nBody\n', 'mbox-viewer'],
  ['source.obj', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n', 'v 0 0 0\nv 2 0 0\nv 0 1 0\nf 1 2 3\n', 'three-viewer'],
  ['source.mtl', 'newmtl original\nKd 1 0 0', 'newmtl original\nKd 0 1 0', 'three-viewer'],
  ['source.gltf', '{"asset":{"version":"2.0"},"scenes":[{}],"scene":0}', '{"asset":{"version":"2.0"},"scenes":[{}],"scene":0,"extras":{"unknown":"preserved"}}', 'three-viewer'],
] as const;

for (const name of ['source.ipynb', 'source.clipboard', 'source.gltf']) {
  test(`refuses invalid edited JSON in ${name}`, async ({ page }) => {
    const original = formats.find(format => format[0] === name)![1];
    const session = await openSource(page, name, original);
    const editor = await edit(session);
    await replaceSource(page, editor, '{invalid');
    await session.getByRole('button', { name: 'Commit', exact: true }).click();
    await expect(session.getByRole('alert')).toBeVisible();
    await expect(editor).toBeVisible();
    expect(await session.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(original);
  });
}

test('nested clipboard draft previews do not replace the parent document', async ({ page }) => {
  const original = JSON.stringify({ formats: [{ type: 'text/plain', data: 'Original' }], images: [] });
  const outer = await openSource(page, 'source.clipboard', original);
  const inner = outer.locator('clipboard-viewer file-viewer > source-editor');
  await expect(inner.getByRole('toolbar')).toHaveCount(1);
  await expect(outer.getByRole('toolbar')).toHaveCount(2);
  const editor = await edit(inner);
  await expect(outer.getByRole('toolbar').first().getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
  await replaceSource(page, editor, 'Updated');
  await leaveEditing(inner);
  expect(await outer.locator('clipboard-viewer').evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(original);
  expect(await inner.locator('code-viewer').evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe('Updated');
});

for (const [name, original, draft, viewer] of formats) {
  test(`edits and downloads ${name} without rewriting its original`, async ({ page }) => {
    if (viewer === 'plantuml-viewer') await page.route('https://www.plantuml.com/**', route => route.fulfill({
      contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>',
    }));
    const session = await openSource(page, name, original);
    const editor = await edit(session);
    await expect(editor.locator('.cm-line')).toHaveText(original.split('\n'));
    await replaceSource(page, editor, draft);
    await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeEnabled();
    const downloaded = await downloadSource(page, session);
    expect(downloaded.name).toBe(name);
    expect(downloaded.bytes.toString()).toBe(draft);
    expect(await session.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(original);
    await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
    await expect(session.getByRole('status')).toContainText('original file is unchanged');
    await leaveEditing(session);
    await expect(session.locator(viewer)).toBeVisible({ timeout: 15000 });
    expect(await session.locator(viewer).evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(draft);
  });
}

test('edits NAODOC while preserving resources, provenance, raw content and unknown fields', async ({ page }) => {
  const source = JSON.parse((await readFile(new URL('./fixtures/test.naodoc', import.meta.url), 'utf8')).replace(/^\uFEFF/, ''));
  source.Extra = { preserve: true };
  source.Metadata.Properties.note = 'original';
  source.Sources = { 'body/0': { Case: 'PackagePath', Fields: [{ Part: 'original', Path: 'body/0', Page: null }] } };
  const original = JSON.stringify(source);
  const session = await openSource(page, 'source.naodoc', original);
  const editor = await edit(session);
  source.Metadata.Title = 'Edited document';
  source.Body.Fields[0].push({ Case: 'BlockRaw', Fields: ['html', '<script>not executable</script>'] });
  const draft = JSON.stringify(source);
  await replaceSource(page, editor, draft);
  expect(JSON.parse((await downloadSource(page, session)).bytes.toString())).toEqual(source);
  await leaveEditing(session);
  await expect(session.locator('naodoc-viewer').getByRole('heading', { name: 'Edited document', exact: true })).toBeVisible();
  await expect(session.locator('naodoc-viewer .raw pre')).toHaveText('<script>not executable</script>');
  await expect(session.locator('naodoc-viewer script')).toHaveCount(0);
  expect(await session.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(original);
});

test('retains undo history across preview and discards to the last downloaded baseline', async ({ page }) => {
  const session = await openSource(page, 'source.json', '{"value":"original"}');
  const editor = await edit(session);
  await replaceSource(page, editor, '{"value":"draft"}');
  await leaveEditing(session);
  await expect(session.locator('tree-viewer .value.string')).toHaveText('draft');
  await edit(session);
  await session.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(editor).toHaveText('{"value":"original"}');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeEnabled();
  await session.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(editor).toHaveText('{"value":"draft"}');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await replaceSource(page, editor, '{"value":"unsaved"}');
  page.once('dialog', dialog => dialog.dismiss());
  await session.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(editor).toHaveText('{"value":"unsaved"}');
  page.once('dialog', dialog => dialog.accept());
  await session.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(editor).toHaveText('{"value":"draft"}');
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

for (const [name, original, invalid, message] of [
  ['source.json', '{"valid":true}', '{"broken":', 'JSON'],
  ['source.xml', '<root/>', '<root>', 'Invalid XML'],
  ['source.naodoc', null, '{"Schema":"unsupported"}', 'Unsupported NAODOC schema'],
] as const) {
  test(`blocks invalid ${name} preview and download without losing the draft`, async ({ page }) => {
    const valid = original ?? await readFile(new URL('./fixtures/test.naodoc', import.meta.url), 'utf8');
    const session = await openSource(page, name, valid);
    const editor = await edit(session);
    await replaceSource(page, editor, invalid);
    const downloads: string[] = [];
    page.on('download', download => downloads.push(download.suggestedFilename()));
    await session.getByRole('button', { name: 'Commit', exact: true }).click();
    await expect(session.getByRole('alert')).toContainText(message);
    await session.getByRole('button', { name: 'Exit', exact: true }).click();
    const warning = session.getByRole('dialog', { name: 'Unsaved changes', exact: true });
    await warning.getByRole('button', { name: 'Commit', exact: true }).click();
    await expect(warning.getByRole('alert')).toContainText(message);
    await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(editor).toBeVisible();
    await expect(editor).toHaveText(invalid);
    expect(downloads).toEqual([]);
    await replaceSource(page, editor, valid);
    await expect(session.getByRole('alert')).toHaveCount(0);
  });
}

for (const separator of ['\n', '\r\n', '\r']) {
  test(`preserves Unicode, BOM and ${JSON.stringify(separator)} line endings in downloaded bytes`, async ({ page }) => {
    const original = `\uFEFF// café 世界${separator}const value=1;${separator}`;
    const draft = original.replace('value=1', 'value=2');
    const session = await openSource(page, 'unicode.js', Buffer.from(original));
    const editor = await edit(session);
    await replaceSource(page, editor, draft);
    expect((await downloadSource(page, session)).bytes).toEqual(Buffer.from(draft));
  });
}

for (const [name, content, error] of [
  ['large.json', Buffer.alloc(5 * 1024 * 1024 + 1, 32), 'limited to 5 MB'],
  ['mixed.js', Buffer.from('one\r\ntwo\n'), 'Mixed line endings'],
  ['invalid.js', Buffer.from([0xff, 0xfe, 0x61]), 'encoded data'],
] as const) {
  test(`refuses unsafe source editing for ${name}`, async ({ page }) => {
    const session = await openSource(page, name, content);
    await enterEditing(session, 'source');
    await expect(session.getByRole('alert')).toContainText(error);
    await expect(session.getByRole('textbox', { name: 'Source editor' })).toHaveCount(0);
    await expect(session.getByRole('button', { name: 'Save As', exact: true })).toHaveCount(0);
    await leaveEditing(session);
    await expect(session.locator(name.endsWith('.json') ? 'tree-viewer' : 'code-viewer')).toBeVisible();
  });
}

test('protects app Back and browser history while dirty, and removes protection after Save As', async ({ page }) => {
  const session = await openSource(page, 'source.md', '# Original');
  const editor = await edit(session);
  await replaceSource(page, editor, '# Draft');
  expect(await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  })).toBe(true);
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(editor).toHaveText('# Draft');
  page.once('dialog', dialog => dialog.dismiss());
  await page.goBack();
  await expect(page).toHaveURL(/\/viewer$/);
  await expect(editor).toHaveText('# Draft');
  await downloadSource(page, session);
  expect(await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  })).toBe(false);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Choose File', exact: true })).toBeVisible();
});

test('does not offer source editing for PDFs', async ({ page }) => {
  await page.goto('/');
  await page.locator('file-picker input[type="file"]').setInputFiles(new URL('./fixtures/test.pdf', import.meta.url).pathname);
  await expect(page.locator('pdf-viewer')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('source-editor')).toHaveCount(0);
});

test('confirms discarding when an embedded host replaces a dirty file', async ({ page }) => {
  await page.goto('http://localhost:5174');
  await page.evaluate(() => {
    const messages: Array<{ type: string; requestId?: string; ok?: boolean }> = [];
    Object.assign(window, { editingMessages: messages });
    window.addEventListener('message', event => {
      if (event.origin === 'http://localhost:5173') messages.push(event.data);
    });

    const iframe = document.createElement('iframe');
    iframe.style.width = '900px';
    iframe.style.height = '700px';
    iframe.src = 'http://localhost:5173/?embed=1&parentOrigin=http://localhost:5174';
    document.body.append(iframe);
  });
  await page.waitForFunction(() => (window as typeof window & {
    editingMessages: Array<{ type: string }>;
  }).editingMessages.some(message => message.type === 'ready'));
  await page.locator('iframe').evaluate((element: HTMLIFrameElement) => element.contentWindow!.postMessage({
    protocol: 'webexplorer', version: 1, type: 'configure', requestId: 'enable-editing',
    editing: { enabled: true },
  }, 'http://localhost:5173'));
  await expect.poll(() => page.evaluate(() => (window as typeof window & {
    editingMessages: Array<{ requestId?: string; ok?: boolean }>;
  }).editingMessages.find(message => message.requestId === 'enable-editing')?.ok)).toBe(true);
  const sendFile = async (requestId: string, text: string) => page.locator('iframe').evaluate((element: HTMLIFrameElement, { requestId, text }) => {
    element.contentWindow!.postMessage({
      protocol: 'webexplorer', version: 1, type: 'open-file', requestId,
      data: new TextEncoder().encode(text), name: `${requestId}.json`, mimeType: 'application/json',
    }, 'http://localhost:5173');
  }, { requestId, text });
  await sendFile('first', '{"value":"original"}');
  const session = page.frameLocator('iframe').locator('source-editor').first();
  await expect(session.getByRole('button', { name: 'Edit', exact: true })).toBeVisible({ timeout: 15000 });
  const editor = await edit(session);
  await replaceSource(page, editor, '{"value":"dirty"}');
  page.once('dialog', dialog => dialog.dismiss());
  await sendFile('cancelled', '{"value":"replacement"}');
  await expect.poll(() => page.evaluate(() => (window as typeof window & {
    editingMessages: Array<{ requestId?: string; ok?: boolean }>;
  }).editingMessages.find(message => message.requestId === 'cancelled')?.ok)).toBe(false);
  await expect(editor).toHaveText('{"value":"dirty"}');
  page.once('dialog', dialog => dialog.accept());
  await sendFile('accepted', '{"value":"replacement"}');
  await expect.poll(() => page.evaluate(() => (window as typeof window & {
    editingMessages: Array<{ requestId?: string; ok?: boolean }>;
  }).editingMessages.find(message => message.requestId === 'accepted')?.ok)).toBe(true);
  await expect(session.locator('tree-viewer .value.string')).toHaveText('replacement');
  await expect(session.getByRole('textbox', { name: 'Source editor', exact: true })).toHaveCount(0);
});

test('restores the draft and undo history after the editing session reconnects', async ({ page }) => {
  const session = await openSource(page, 'source.json', '{"value":"original"}');
  const editor = await edit(session);
  await replaceSource(page, editor, '{"value":"draft"}');
  await session.evaluate(element => {
    const parent = element.parentNode!;
    const next = element.nextSibling;
    element.remove();
    parent.insertBefore(element, next);
  });
  await expect(editor).toHaveText('{"value":"draft"}');
  await session.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(editor).toHaveText('{"value":"original"}');
  await session.getByRole('button', { name: 'Redo', exact: true }).click();
  expect((await downloadSource(page, session)).bytes.toString()).toBe('{"value":"draft"}');
});

test('does not send a PlantUML draft while typing until explicitly committing to read mode', async ({ page }) => {
  const requests: string[] = [];
  await page.route('https://www.plantuml.com/**', route => {
    requests.push(route.request().url());
    return route.fulfill({
      contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>',
    });
  });
  const session = await openSource(page, 'source.puml', '@startuml\nOriginal -> Other\n@enduml');
  await expect.poll(() => requests.length).toBe(1);
  const editor = await edit(session);
  await replaceSource(page, editor, '@startuml\nDraft -> Other\n@enduml');
  expect(requests).toHaveLength(1);
  await commitEditing(session);
  await expect.poll(() => requests.length).toBe(2);
});

test('supports keyboard Save As and keeps editing controls within a narrow viewport', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const session = await openSource(page, 'source.md', '# Original');
  const editor = await edit(session);
  await replaceSource(page, editor, '# Updated');
  const pending = page.waitForEvent('download');
  await editor.press('ControlOrMeta+s');
  await saveReadModeWithKeyboard(session);
  const download = await pending;
  expect(await readFile((await download.path())!, 'utf8')).toBe('# Updated');
  for (const button of await session.getByRole('toolbar').first().getByRole('button').all()) {
    const bounds = await button.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
