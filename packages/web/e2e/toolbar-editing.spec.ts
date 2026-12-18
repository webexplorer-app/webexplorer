import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { enterEditing, expectFlushToolbar, fileToolbar, leaveEditing, openToolbarMenu } from './editing-helpers';

for (const width of [1280, 375]) {
  test(`shared toolbar stays below the resizing header while scrolling at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.locator('file-picker input[type="file"]').setInputFiles({
      name: 'long.md', mimeType: '', buffer: Buffer.from('# Long document\n\n' + 'A paragraph.\n\n'.repeat(150)),
    });
    const toolbar = fileToolbar(page);
    await toolbar.getByRole('combobox', { name: 'View mode', exact: true }).selectOption('preview');
    await expect(page.locator('markdown-viewer .markdown-container')).toContainText('Long document', { timeout: 15000 });
    await page.evaluate(() => window.scrollTo(0, 500));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(400);
    await expectFlushToolbar(page, toolbar);
    await page.locator('viewer-page page-header').evaluate(element => {
      (element as HTMLElement).style.paddingBlock = '20px';
    });
    await expect.poll(async () => {
      const bounds = await toolbar.boundingBox();
      const header = await page.locator('viewer-page page-header').boundingBox();
      return Math.abs(bounds!.y - header!.y - header!.height);
    }).toBeLessThan(1);
    await page.setViewportSize({ width: width === 1280 ? 375 : 1280, height: 720 });
    await expectFlushToolbar(page, toolbar);
    await openToolbarMenu(toolbar, 'Actions');
    const edit = toolbar.getByRole('button', { name: 'Edit', exact: true });
    await expect(edit).toBeVisible();
    const menuBounds = await edit.boundingBox();
    expect(menuBounds!.y).toBeGreaterThanOrEqual((await toolbar.boundingBox())!.y);
    await edit.click();
    await openToolbarMenu(toolbar, 'Actions');
    await expect(toolbar.getByRole('button', { name: 'Exit', exact: true })).toBeVisible();
    await expectFlushToolbar(page, toolbar);
  });
}

test('Markdown preview panel fits a short viewport and scrolls independently', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 400 });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({
    name: 'long.md', mimeType: '', buffer: Buffer.from('# Long preview\n\n' + 'A paragraph.\n\n'.repeat(150)),
  });
  const toolbar = fileToolbar(page);
  await toolbar.getByRole('button', { name: 'Preview panel', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Preview', exact: true });
  await expect(panel).toBeVisible();
  await expect.poll(() => panel.evaluate(element => element.getBoundingClientRect().bottom)).toBeLessThanOrEqual(401);
  await panel.hover();
  await page.mouse.wheel(0, 200);
  await expect.poll(() => panel.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await panel.evaluate(element => { element.scrollTop = 0; });
  await panel.getByRole('button', { name: 'Close panel', exact: true }).click();
  await expect(panel).toHaveCount(0);
});

test('Plan visual editor toolbar remains usable over the panning canvas', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({
    name: 'long.plan', mimeType: '', buffer: Buffer.from(`# Plan

${Array.from({ length: 30 }, (_, index) => `${index + 1}. Review item ${index}`).join('\n')}`),
  });
  const session = page.locator('file-viewer > source-editor').first();
  await enterEditing(session);
  await expect(page.locator('plan-editor .diagram svg')).toBeVisible({ timeout: 15000 });
  const viewport = page.locator('plan-editor .x6-graph-svg-viewport');
  const before = await viewport.getAttribute('transform');
  await page.locator('plan-editor .canvas').focus();
  await page.keyboard.press('ArrowDown');
  await expect(viewport).not.toHaveAttribute('transform', before!);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  const toolbar = fileToolbar(page);
  await expectFlushToolbar(page, toolbar);
  await toolbar.getByRole('button', { name: 'Exit', exact: true }).click();
  await expect(toolbar.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
});

for (const [name, tag, contents] of [
  ['source.md', 'source-editor', '# Original'],
  ['source.json', 'source-editor', '{"value":"original"}'],
  ['source.csv', 'table-editor', 'name,value\noriginal,keep\n'],
  ['source.bin', 'table-editor', Buffer.from([0, 1, 2])],
  ['test.png', 'image-editor', null],
  ['test.wav', 'audio-editor', null],
] as const) {
  test(`${name} uses PDF-style actions; Cancel retains history and Discard returns to read mode`, async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    const bytes = contents === null ? await readFile(new URL(`./fixtures/${name}`, import.meta.url)) : Buffer.from(contents);
    await page.locator('file-picker input[type="file"]').setInputFiles({ name, mimeType: '', buffer: bytes });
    const session = page.locator(`file-viewer > ${tag}`).first();
    const toolbar = session.getByRole('toolbar', { name: 'File viewer', exact: true }).first();
    await expect(toolbar.getByRole('button', { name: 'Edit', exact: true })).toBeVisible({ timeout: 15000 });
    await expectFlushToolbar(page, toolbar);
    await expect(toolbar.getByRole('group', { name: 'Edit', exact: true })).toHaveCount(0);
    await expect(toolbar.getByRole('group', { name: 'Actions', exact: true }).getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
    await expect(session.getByRole('toolbar')).toHaveCount(1);
    await expect(toolbar.getByRole('combobox', { name: 'Editing mode', exact: true })).toHaveCount(0);
    await enterEditing(session, 'source');
    await expect(toolbar.getByRole('button', { name: 'Exit', exact: true })).toBeEnabled({ timeout: 15000 });
    await expectFlushToolbar(page, toolbar);
    await expect(toolbar.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    await expect(toolbar.getByRole('button', { name: 'Preview', exact: true })).toHaveCount(0);
    await expect(toolbar.getByRole('group', { name: 'Actions', exact: true }).getByRole('button', { name: 'Exit', exact: true })).toBeVisible();
    await expect(toolbar.getByRole('group', { name: 'Edit', exact: true }).getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
    await expect(toolbar.getByRole('group', { name: 'Actions', exact: true }).getByRole('button', { name: 'Commit', exact: true })).toBeEnabled();
    await expect(toolbar.getByRole('button', { name: 'Save As', exact: true })).toHaveCount(0);
    if (tag === 'source-editor') {
      await session.getByRole('textbox', { name: 'Source editor', exact: true }).fill(name.endsWith('.json') ? '{invalid' : '# Edited');
    } else if (tag === 'table-editor') {
      const input = session.getByRole('textbox', { name: name.endsWith('.bin') ? 'Byte 0x00000000' : 'A2', exact: true });
      await input.fill(name.endsWith('.bin') ? 'FF' : 'edited');
      await input.press('Tab');
    } else if (tag === 'image-editor') {
      await session.getByRole('button', { name: 'Rotate right', exact: true }).click();
    } else {
      await session.getByRole('spinbutton', { name: 'Start frame', exact: true }).fill('1');
      await session.getByRole('button', { name: 'Apply trim', exact: true }).click();
    }
    await expect(toolbar.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
    await toolbar.getByRole('button', { name: 'Exit', exact: true }).click();
    const warning = session.getByRole('dialog', { name: 'Unsaved changes', exact: true });
    await expect(warning).toBeVisible();
    await expect(warning.getByRole('button', { name: 'Commit', exact: true })).toBeFocused();
    await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(warning).toBeHidden();
    await expect(toolbar.getByRole('button', { name: 'Exit', exact: true })).toBeFocused();
    page.once('dialog', dialog => dialog.dismiss());
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(toolbar).toBeVisible();
    await expect(toolbar.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
    await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(toolbar.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
    await toolbar.getByRole('button', { name: 'Redo', exact: true }).click();
    await toolbar.getByRole('button', { name: 'Exit', exact: true }).click();
    await warning.getByRole('button', { name: 'Discard changes', exact: true }).click();
    await expect(warning).toBeHidden();
    await expect(toolbar.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
    await expect(session.locator(tag === 'source-editor' ? '.editor' : tag === 'table-editor' ? '.grid' : tag === 'image-editor' ? '.canvas' : '.controls')).toBeHidden();
    await enterEditing(session);
    await expect(toolbar.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
    await leaveEditing(session);
    await page.setViewportSize({ width: 375, height: 812 });
    await expectFlushToolbar(page, toolbar);
    expect(await toolbar.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  });
}

test('HTML Preview/Text dropdown renders inline and preserves read-only source', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  const original = '<h1>Preview content</h1><script>parent.htmlEscaped=true</script>';
  await page.locator('file-picker input[type="file"]').setInputFiles({ name: 'source.html', mimeType: '', buffer: Buffer.from(original) });
  const viewer = page.locator('code-viewer');
  const mode = fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true });
  await expect(mode).toHaveValue('source', { timeout: 15000 });
  await mode.selectOption('preview');
  await expect(fileToolbar(page).getByRole('group', { name: 'Tools', exact: true })).toHaveCount(0);
  await expect(viewer.locator('.editor-container')).toBeHidden();
  await expect(viewer.frameLocator('iframe').getByRole('heading', { name: 'Preview content', exact: true })).toBeVisible();
  await expect(viewer.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts');
  expect(await page.evaluate(() => (window as Window & { htmlEscaped?: boolean }).htmlEscaped)).toBeUndefined();
  await mode.selectOption('source');
  await expect(fileToolbar(page).getByRole('group', { name: 'Tools', exact: true })).toBeVisible();
  await expect(viewer.locator('iframe')).toHaveCount(0);
  await expect(viewer.locator('.cm-content')).toHaveAttribute('contenteditable', 'false');
  expect(await viewer.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(original);
});

test('JSON editing modes use one dropdown and Commit on Exit retains the mode, draft and history', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({ name: 'source.json', mimeType: '', buffer: Buffer.from('{"value":"original"}') });
  const session = page.locator('file-viewer > source-editor').first();
  const toolbar = session.getByRole('toolbar').first();
  await expect(toolbar.getByRole('button', { name: 'Edit', exact: true })).toBeVisible({ timeout: 15000 });
  await enterEditing(session, 'json');
  const modes = toolbar.getByRole('combobox', { name: 'Editing mode', exact: true });
  await expect(modes).toHaveValue('json');
  await expect(modes.locator('option')).toHaveText(['Edit source', 'Edit JSON fields']);
  await session.getByRole('textbox', { name: 'Field value', exact: true }).fill('edited');
  await session.getByRole('button', { name: 'Apply field', exact: true }).click();
  const downloads: string[] = [];
  page.on('download', file => downloads.push(file.suggestedFilename()));
  await leaveEditing(session);
  expect(downloads).toEqual([]);
  const downloaded = page.waitForEvent('download');
  await toolbar.getByRole('button', { name: 'Save As', exact: true }).click();
  expect(await readFile((await (await downloaded).path())!, 'utf8')).toBe('{"value":"edited"}');
  await expect(modes).toHaveCount(0);
  await enterEditing(session);
  await expect(modes).toHaveValue('json');
  await expect(session.getByRole('textbox', { name: 'Field value', exact: true })).toHaveValue('edited');
  await modes.selectOption('source');
  await expect(session.getByRole('textbox', { name: 'Source editor', exact: true })).toContainText('"edited"');
});

test('NAODOC read, nested JSON, editing, and reconnect share one toolbar with live controls', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({
    name: 'test.naodoc', mimeType: '', buffer: await readFile(new URL('./fixtures/test.naodoc', import.meta.url)),
  });
  const file = page.locator('file-viewer').first();
  const session = file.locator('source-editor').first();
  const toolbar = fileToolbar(page);
  const modes = toolbar.getByRole('combobox', { name: 'View mode', exact: true });
  await expect(modes).toBeVisible({ timeout: 15000 });
  await expect(file.getByRole('toolbar')).toHaveCount(1);
  for (let index = 0; index < 3; index++) {
    await modes.selectOption('source');
    await expect(toolbar.getByRole('button', { name: 'Expand All', exact: true })).toHaveCount(1);
    await expect(toolbar).toContainText('142 nodes');
    await expect(toolbar).toContainText('NAODOC');
    await expect(file.getByRole('toolbar')).toHaveCount(1);
    await toolbar.getByRole('button', { name: 'Collapse All', exact: true }).click();
    await expect(file.locator('tree-viewer .children')).toHaveCount(0);
    await toolbar.getByRole('button', { name: 'Expand All', exact: true }).click();
    await expect(file.locator('tree-viewer .children')).not.toHaveCount(0);
    const search = toolbar.getByRole('textbox', { name: 'Search...', exact: true });
    await openToolbarMenu(toolbar, 'Tools');
    await search.fill('');
    await search.pressSequentially('Introduction');
    await expect(search).toBeFocused();
    await expect(file.locator('tree-viewer .node-row.highlight')).toContainText('Introduction');
    await modes.selectOption('preview');
    await expect(toolbar.getByRole('button', { name: 'Expand All', exact: true })).toHaveCount(0);
    await expect(toolbar.getByRole('textbox', { name: 'Search...', exact: true })).toHaveCount(0);
    await expect(file.getByRole('toolbar')).toHaveCount(1);
  }
  await modes.selectOption('source');
  await enterEditing(session, 'json');
  await expect(toolbar.getByRole('combobox', { name: 'View mode', exact: true })).toHaveCount(0);
  await expect(toolbar.getByRole('button', { name: 'Expand All', exact: true })).toHaveCount(0);
  await expect(toolbar.getByRole('textbox', { name: 'Search...', exact: true })).toHaveCount(0);
  await expect(file.getByRole('toolbar')).toHaveCount(1);
  await toolbar.getByRole('button', { name: 'Exit', exact: true }).click();
  await expect(modes).toHaveValue('source');
  await expect(toolbar.getByRole('button', { name: 'Expand All', exact: true })).toHaveCount(1);
  await session.evaluate(element => { const parent = element.parentNode!; element.remove(); parent.appendChild(element); });
  await expect(file.getByRole('toolbar')).toHaveCount(1);
  await expect(toolbar.getByRole('button', { name: 'Expand All', exact: true })).toHaveCount(1);
  await toolbar.getByRole('button', { name: 'Collapse All', exact: true }).click();
  await expect(file.locator('tree-viewer .children')).toHaveCount(0);
  expect(await toolbar.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test('Exit commits a focused pending CSV cell before read-mode Save As persists it', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({
    name: 'pending.csv', mimeType: '', buffer: Buffer.from('name,value\noriginal,keep\n'),
  });
  const session = page.locator('file-viewer > table-editor').first();
  await enterEditing(session);
  await session.getByRole('textbox', { name: 'A2', exact: true }).fill('pending');
  await leaveEditing(session);
  const downloaded = page.waitForEvent('download');
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  expect(await readFile((await (await downloaded).path())!, 'utf8')).toBe('name,value\npending,keep\n');
  await expect(session.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  expect(await session.locator('excel-viewer, csv-viewer').evaluate(element => (element as HTMLElement & { file: File }).file.text())).toContain('pending');
  expect(await session.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toContain('original');
});

test('invalid focused byte edits keep the Exit warning open until Cancel or Discard', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({
    name: 'invalid.bin', mimeType: '', buffer: Buffer.from([0, 1]),
  });
  const session = page.locator('file-viewer > table-editor').first();
  await enterEditing(session);
  await session.getByRole('textbox', { name: 'Byte 0x00000000', exact: true }).fill('GG');
  await fileToolbar(page).getByRole('button', { name: 'Exit', exact: true }).click();
  const warning = session.getByRole('dialog', { name: 'Unsaved changes', exact: true });
  await expect(warning.getByRole('alert')).toBeVisible();
  let downloads = 0;
  page.on('download', () => downloads++);
  await warning.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(warning).toBeVisible();
  await expect(warning.getByRole('alert')).toBeVisible();
  expect(downloads).toBe(0);
  await warning.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(warning).toBeHidden();
  await expect(fileToolbar(page).getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await expect(session.getByRole('alert')).toHaveCount(0);
  await expect(session.locator('hex-viewer .hex-row .byte').first()).toHaveText('00');
});

for (const dark of [false, true]) {
  test(`shared toolbar uses left/right placement and compact menus in ${dark ? 'dark' : 'light'} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.locator('file-picker input[type="file"]').setInputFiles({
      name: 'source.json', mimeType: '', buffer: Buffer.from('{"value":"original"}'),
    });
    const session = page.locator('file-viewer > source-editor').first();
    const toolbar = fileToolbar(page);
    const tools = toolbar.getByRole('button', { name: 'Tools', exact: true });
    const actions = toolbar.getByRole('button', { name: 'Actions', exact: true });
    await expect(toolbar.getByRole('button', { name: 'Edit', exact: true })).toBeVisible({ timeout: 15000 });
    const left = toolbar.locator('.ui-toolbar-left');
    const toolsSide = left.locator('.ui-toolbar-tools');
    await expect(toolbar.locator('.ui-toolbar-center')).toHaveCount(0);
    const right = toolbar.locator('.ui-toolbar-actions');
    const [toolbarBounds, leftBounds, rightBounds] = await Promise.all(
      [toolbar, left, right].map(element => element.boundingBox()),
    );
    expect(leftBounds!.x + leftBounds!.width).toBeLessThanOrEqual(rightBounds!.x);
    expect(leftBounds!.x - toolbarBounds!.x).toBeGreaterThanOrEqual(0);
    expect(leftBounds!.x - toolbarBounds!.x).toBeLessThanOrEqual(16);
    const rightGap = toolbarBounds!.x + toolbarBounds!.width - (rightBounds!.x + rightBounds!.width);
    expect(rightGap).toBeGreaterThanOrEqual(0);
    expect(rightGap).toBeLessThanOrEqual(16);
    const toolsBounds = (await toolsSide.boundingBox())!;
    const viewBounds = (await left.getByRole('group', { name: 'View', exact: true }).boundingBox())!;
    expect(viewBounds.x - (toolsBounds.x + toolsBounds.width)).toBeGreaterThanOrEqual(0);
    expect(viewBounds.x - (toolsBounds.x + toolsBounds.width)).toBeLessThanOrEqual(16);
    await expect(tools).toBeHidden();
    await expect(actions).toBeHidden();
    for (const width of [640, 375]) {
      await page.setViewportSize({ width, height: 812 });
      await expect(tools).toBeVisible();
      await expect(actions).toBeVisible();
      const items = toolsSide.locator('.ui-toolbar-menu-items');
      await expect(items).toBeHidden();
      await tools.click();
      await expect(tools).toHaveAttribute('aria-expanded', 'true');
      await expect(items).toHaveCSS('flex-direction', 'column');
      await expect(items).toHaveCSS('background-color', dark ? 'rgb(30, 30, 30)' : 'rgb(245, 245, 245)');
      const menuBounds = await items.boundingBox();
      const narrowBounds = (await toolbar.boundingBox())!;
      expect(menuBounds!.y).toBeGreaterThanOrEqual(narrowBounds.y + narrowBounds.height);
      expect(menuBounds!.x).toBeGreaterThanOrEqual(0);
      expect(menuBounds!.x + menuBounds!.width).toBeLessThanOrEqual(width);
      await page.keyboard.press('Escape');
      await expect(items).toBeHidden();
      await expect(tools).toBeFocused();
      await actions.click();
      await expect(right.locator('.ui-toolbar-menu-items')).toBeVisible();
      await tools.click();
      await expect(right.locator('.ui-toolbar-menu-items')).toBeHidden();
      await left.getByRole('button', { name: 'Collapse All', exact: true }).click();
      await expect(items).toBeHidden();
      expect(await toolbar.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    }
    await enterEditing(session, 'source');
    await expect(toolbar.getByRole('combobox', { name: 'View mode', exact: true })).toHaveCount(0);
    await expect(toolbar.getByRole('button', { name: 'Preview', exact: true })).toHaveCount(0);
    await session.getByRole('textbox', { name: 'Source editor', exact: true }).fill('{"value":"edited"}');
    await openToolbarMenu(toolbar, 'Actions');
    await toolbar.getByRole('button', { name: 'Exit', exact: true }).click();
    const warning = session.getByRole('dialog', { name: 'Unsaved changes', exact: true });
    await expect(warning).toHaveCSS('background-color', dark ? 'rgb(18, 18, 18)' : 'rgb(255, 255, 255)');
    await page.keyboard.press('Escape');
    await expect(warning).toBeHidden();
    await expect(actions).toBeFocused();
    await openToolbarMenu(toolbar, 'Tools');
    await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
    await leaveEditing(session);
    await openToolbarMenu(toolbar, 'Actions');
    await expect(toolbar.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 812 });
    await expect(actions).toBeHidden();
    await expect(toolbar.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  });
}
