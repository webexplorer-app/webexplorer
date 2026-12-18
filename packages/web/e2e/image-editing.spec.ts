import { commitEditing, saveReadModeWithKeyboard, enterEditing, expectFlushToolbar, expectPanelBoundary, leaveEditing, openToolbarMenu } from './editing-helpers';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { crc32 } from 'node:zlib';

const colors = [
  [255, 0, 0, 255], [0, 255, 0, 255],
  [0, 0, 255, 255], [255, 255, 0, 255],
  [0, 255, 255, 255], [0, 0, 0, 0],
];

async function fixture(page: Page, type = 'image/png', width = 2, height = 3) {
  await page.goto('/');
  const base64 = await page.evaluate(({ type, width, height, colors }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d')!;
    context.fillStyle = 'red';
    context.fillRect(0, 0, width, height);
    if (width === 2 && height === 3) {
      context.putImageData(new ImageData(new Uint8ClampedArray(colors.flat()), 2, 3), 0, 0);
    }
    const data = canvas.toDataURL(type, 0.9).split(',')[1];
    canvas.width = canvas.height = 0;
    return data;
  }, { type, width, height, colors });
  return Buffer.from(base64, 'base64');
}

async function openImage(page: Page, bytes: Buffer, name = 'source.png') {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({ name, mimeType: '', buffer: bytes });
  const session = page.locator('file-viewer > image-editor').first();
  await enterEditing(session);
  await expect(session.getByRole('button', { name: 'Exit', exact: true })).toBeEnabled({ timeout: 15000 });
  return session;
}

async function decoded(page: Page, bytes: Buffer, pixels = true) {
  return page.evaluate(async ({ base64, pixels }) => {
    const data = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([data]));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const result = { width: bitmap.width, height: bitmap.height,
      pixels: pixels ? Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data) : [] };
    bitmap.close();
    canvas.width = canvas.height = 0;
    return result;
  }, { base64: bytes.toString('base64'), pixels });
}

async function download(page: Page, session: Locator) {
  await enterEditing(session);
  const panels = session.getByRole('complementary');
  const panel = await panels.count() ? await panels.first().getAttribute('aria-label') : null;
  await commitEditing(session);
  const result = page.waitForEvent('download');
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  const file = await result;
  await enterEditing(session);
  if (panel === 'Resize' || panel === 'Crop') await openImageTool(session, panel);
  return { name: file.suggestedFilename(), bytes: await readFile((await file.path())!) };
}

async function canvasSize(session: Locator) {
  return session.locator('canvas').evaluate(canvas => ({ width: (canvas as HTMLCanvasElement).width, height: (canvas as HTMLCanvasElement).height }));
}

async function openImageTool(session: Locator, name: 'Resize' | 'Crop') {
  const toolbar = session.getByRole('toolbar').first();
  await openToolbarMenu(toolbar, 'Tools');
  await toolbar.getByRole('button', { name, exact: true }).click();
}

function controlStyle(control: Locator) {
  return control.evaluate(element => {
    const style = getComputedStyle(element);
    return {
      minHeight: style.minHeight, padding: style.padding, font: style.font,
      border: style.border, borderRadius: style.borderRadius,
      background: style.backgroundColor, color: style.color,
    };
  });
}

for (const dark of [false, true]) {
  test(`image Resize/Crop tools open exclusive side panels in ${dark ? 'dark' : 'light'} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    const session = await openImage(page, await fixture(page));
    const toolbar = session.getByRole('toolbar').first();
    const resizeButton = toolbar.getByRole('button', { name: 'Resize', exact: true, includeHidden: true });
    const cropButton = toolbar.getByRole('button', { name: 'Crop', exact: true, includeHidden: true });
    await expect(session.getByRole('complementary')).toHaveCount(0);
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 812 });
      const originalCanvas = await session.locator('canvas').boundingBox();
      const originalContent = await session.locator('.ui-viewer-content').boundingBox();
        await expectFlushToolbar(page, toolbar);
      await openImageTool(session, 'Resize');
      const resize = session.getByRole('complementary', { name: 'Resize', exact: true });
      await expect(resize).toBeVisible();
      await expectPanelBoundary(resize, dark);
      await page.mouse.move(0, 0);
      const exit = toolbar.getByRole('button', { name: 'Exit', exact: true, includeHidden: true });
      await expect(exit).toHaveCSS('background-color', dark ? 'rgb(18, 18, 18)' : 'rgb(255, 255, 255)');
      await expect(exit).toHaveCSS('border-color', dark ? 'rgb(51, 51, 51)' : 'rgb(221, 221, 221)');
      const expectedStyle = await controlStyle(exit);
      await expect.poll(() => controlStyle(resize.getByRole('button', { name: 'Apply resize', exact: true }))).toEqual(expectedStyle);
      await expect(resize.getByRole('spinbutton', { name: 'Width', exact: true })).toHaveCSS('min-height', '36px');
      await expect(resizeButton).toHaveAttribute('aria-pressed', 'true');
      await expect(cropButton).toHaveAttribute('aria-pressed', 'false');
      await resize.getByRole('spinbutton', { name: 'Width', exact: true }).fill('1');
      expect(await canvasSize(session)).toEqual({ width: 2, height: 3 });
      await resize.getByRole('button', { name: 'Close panel', exact: true }).click();
      await expect(session.getByRole('complementary')).toHaveCount(0);
      const focus = width === 375 ? toolbar.getByRole('button', { name: 'Tools', exact: true }) : resizeButton;
      await expect(focus).toBeFocused();
      await openImageTool(session, 'Resize');
      await expect(resize.getByRole('spinbutton', { name: 'Width', exact: true })).toHaveValue('1');
      await openImageTool(session, 'Crop');
      await expect(resize).toHaveCount(0);
      const crop = session.getByRole('complementary', { name: 'Crop', exact: true });
      await expect(crop).toBeVisible();
      const applyCrop = crop.getByRole('button', { name: 'Apply crop', exact: true });
      await expect.poll(() => controlStyle(applyCrop)).toEqual(expectedStyle);
      await applyCrop.hover();
      await expect(applyCrop).toHaveCSS('background-color', dark ? 'rgb(42, 42, 42)' : 'rgb(232, 232, 232)');
      await crop.getByRole('spinbutton', { name: 'Height', exact: true }).focus();
      await page.keyboard.press('Tab');
      await expect(applyCrop).toBeFocused();
      await expect(applyCrop).toHaveCSS('outline-style', 'solid');
      await expect(applyCrop).toHaveCSS('outline-width', '2px');
      await expect(session.getByRole('complementary')).toHaveCount(1);
      await expect(resizeButton).toHaveAttribute('aria-pressed', 'false');
      await expect(cropButton).toHaveAttribute('aria-pressed', 'true');
      const panelBounds = (await crop.boundingBox())!;
      const contentBounds = (await session.locator('.ui-viewer-content').boundingBox())!;
      expect(panelBounds.x).toBeGreaterThan(contentBounds.x);
      expect(panelBounds.x + panelBounds.width).toBeLessThan(contentBounds.x + contentBounds.width);
      expect(await session.locator('.ui-viewer-content').boundingBox()).toEqual(originalContent);
      expect(await session.locator('canvas').boundingBox()).toEqual(originalCanvas);
      expect(panelBounds.y - contentBounds.y).toBeCloseTo(8, 0);
      expect(panelBounds.y + panelBounds.height).toBeLessThanOrEqual(805);
      expect(contentBounds.width).toBeGreaterThan(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await crop.getByRole('spinbutton', { name: 'X', exact: true }).fill('0');
      await page.keyboard.press('Escape');
      await expect(session.getByRole('complementary')).toHaveCount(0);
      await expect(width === 375 ? focus : cropButton).toBeFocused();
      await openImageTool(session, 'Resize');
      await openImageTool(session, 'Resize');
      await expect(session.getByRole('complementary')).toHaveCount(0);
      await expect(focus).toBeFocused();
      await expect(toolbar.getByRole('button', { name: 'Undo', exact: true, includeHidden: true })).toBeDisabled();
      await expect(toolbar.getByRole('button', { name: 'Discard changes', exact: true, includeHidden: true })).toBeDisabled();
    }
    await openImageTool(session, 'Crop');
    const crop = session.getByRole('group', { name: 'Crop', exact: true });
    await crop.getByRole('spinbutton', { name: 'Width', exact: true }).fill('1');
    await crop.getByRole('spinbutton', { name: 'Height', exact: true }).fill('1');
    await crop.getByRole('button', { name: 'Apply crop', exact: true }).click();
    expect(await canvasSize(session)).toEqual({ width: 1, height: 1 });
    await openImageTool(session, 'Resize');
    const resize = session.getByRole('group', { name: 'Resize', exact: true });
    await resize.getByRole('spinbutton', { name: 'Width', exact: true }).fill('3');
    await resize.getByRole('spinbutton', { name: 'Height', exact: true }).fill('2');
    await resize.getByRole('button', { name: 'Apply resize', exact: true }).click();
    expect(await decoded(page, (await download(page, session)).bytes)).toEqual({
      width: 3, height: 2, pixels: Array(6).fill(colors[0]).flat(),
    });
    await leaveEditing(session);
    await enterEditing(session);
    await expect(session.getByRole('complementary')).toHaveCount(0);
  });
}

for (const [operation, order, width, height] of [
  ['Rotate right', [4, 2, 0, 5, 3, 1], 3, 2],
  ['Rotate left', [1, 3, 5, 0, 2, 4], 3, 2],
  ['Flip horizontally', [1, 0, 3, 2, 5, 4], 2, 3],
  ['Flip vertically', [4, 5, 2, 3, 0, 1], 2, 3],
] as const) {
  test(`${operation} exports exact transformed pixels, including transparency`, async ({ page }) => {
    const original = await fixture(page);
    const session = await openImage(page, original);
    await expect(session.getByText('Export creates a PNG copy.', { exact: false })).toHaveCount(0);
    await session.getByRole('button', { name: operation, exact: true }).click();
    const result = await download(page, session);
    expect(result.name).toBe('source.png');
    expect(await decoded(page, result.bytes)).toEqual({ width, height, pixels: order.flatMap(index => colors[index]) });
    expect(await session.evaluate(async element => {
      const file = (element as HTMLElement & { file: File }).file;
      return Array.from(new Uint8Array(await file.arrayBuffer()));
    })).toEqual(Array.from(original));
  });
}

test('crop then resize applies to the current transformed image and previews exported dimensions', async ({ page }) => {
  const session = await openImage(page, await fixture(page));
  await session.getByRole('button', { name: 'Rotate right', exact: true }).click();
  await openImageTool(session, 'Crop');
  const crop = session.getByRole('group', { name: 'Crop', exact: true });
  await crop.getByRole('spinbutton', { name: 'X', exact: true }).fill('2');
  await crop.getByRole('spinbutton', { name: 'Width', exact: true }).fill('1');
  await crop.getByRole('spinbutton', { name: 'Height', exact: true }).fill('1');
  await crop.getByRole('button', { name: 'Apply crop', exact: true }).click();
  expect(await canvasSize(session)).toEqual({ width: 1, height: 1 });
  await openImageTool(session, 'Resize');
  const resize = session.getByRole('group', { name: 'Resize', exact: true });
  await resize.getByRole('spinbutton', { name: 'Width', exact: true }).fill('3');
  await resize.getByRole('spinbutton', { name: 'Height', exact: true }).fill('2');
  await resize.getByRole('button', { name: 'Apply resize', exact: true }).click();
  expect(await decoded(page, (await download(page, session)).bytes)).toEqual({ width: 3, height: 2, pixels: Array(6).fill(colors[0]).flat() });
  await leaveEditing(session);
  await expect(session.getByRole('complementary')).toHaveCount(0);
  await expect.poll(() => session.locator('image-viewer img').evaluate(image => ({
    width: (image as HTMLImageElement).naturalWidth, height: (image as HTMLImageElement).naturalHeight,
  }))).toEqual({ width: 3, height: 2 });
  expect(await session.locator('image-viewer').evaluate(element => (element as HTMLElement & { file: File }).file.type)).toBe('image/png');
});

test('JPEG edits export an explicitly named PNG with the decoded original pixels', async ({ page }) => {
  const original = await fixture(page, 'image/jpeg');
  const initial = await decoded(page, original);
  const session = await openImage(page, original, 'photo.JPEG');
  await session.getByRole('button', { name: 'Flip vertically', exact: true }).click();
  const result = await download(page, session);
  expect(result.name).toBe('photo.png');
  expect(result.bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const row = initial.width * 4;
  expect(await decoded(page, result.bytes)).toEqual({ width: 2, height: 3, pixels: [
    ...initial.pixels.slice(row * 2), ...initial.pixels.slice(row, row * 2), ...initial.pixels.slice(0, row),
  ] });
  await session.getByRole('button', { name: 'Undo', exact: true }).click();
  const restored = await download(page, session);
  expect(restored.name).toBe('photo.png');
  expect(await decoded(page, restored.bytes)).toEqual(initial);
});

test('failed image reconnects keep the dirty draft and cannot download the original as a fallback', async ({ page }) => {
  const session = await openImage(page, await fixture(page));
  await session.getByRole('button', { name: 'Rotate right', exact: true }).click();
  await session.evaluate(element => {
    const decoder = window.createImageBitmap;
    window.createImageBitmap = () => Promise.reject(new Error('Image decoder unavailable'));
    document.addEventListener('restore-image-decoder', () => { window.createImageBitmap = decoder; }, { once: true });
    const parent = element.parentNode!;
    element.remove();
    parent.appendChild(element);
  });
  await expect(session.getByRole('alert')).toContainText('Image decoder unavailable');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await session.getByRole('button', { name: 'Exit', exact: true }).click();
  const warning = session.getByRole('dialog', { name: 'Unsaved changes', exact: true });
  await warning.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(warning.getByRole('alert')).toContainText('canvas is unavailable');
  await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
  await session.evaluate(() => document.dispatchEvent(new Event('restore-image-decoder')));
  await session.evaluate(element => { const parent = element.parentNode!; element.remove(); parent.appendChild(element); });
  await expect(session.getByRole('button', { name: 'Rotate right', exact: true })).toBeEnabled({ timeout: 15000 });
  expect(await decoded(page, (await download(page, session)).bytes)).toMatchObject({ width: 3, height: 2 });
});

test('image history, discard, navigation and reconnect retain the last downloaded baseline', async ({ page }) => {
  const session = await openImage(page, await fixture(page));
  await session.getByRole('button', { name: 'Rotate right', exact: true }).click();
  await download(page, session);
  await session.getByRole('button', { name: 'Rotate right', exact: true }).click();
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  expect(await canvasSize(session)).toEqual({ width: 2, height: 3 });
  await session.getByRole('button', { name: 'Undo', exact: true }).click();
  expect(await canvasSize(session)).toEqual({ width: 3, height: 2 });
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await session.getByRole('button', { name: 'Redo', exact: true }).click();
  await session.evaluate(element => { const parent = element.parentNode!; element.remove(); parent.appendChild(element); });
  await expect(session.locator('canvas')).toBeVisible();
  expect(await canvasSize(session)).toEqual({ width: 2, height: 3 });
  page.once('dialog', dialog => dialog.dismiss());
  await session.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeEnabled();
  page.once('dialog', dialog => dialog.accept());
  await session.getByRole('button', { name: 'Discard changes', exact: true }).click();
  expect(await canvasSize(session)).toEqual({ width: 3, height: 2 });
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await leaveEditing(session);
  await expect.poll(() => session.locator('image-viewer img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(3);
});

test('invalid resize/crop inputs report errors without changing pixels or creating history', async ({ page }) => {
  const session = await openImage(page, await fixture(page));
  await openImageTool(session, 'Resize');
  const resize = session.getByRole('group', { name: 'Resize', exact: true });
  await resize.getByRole('button', { name: 'Apply resize', exact: true }).click();
  await openImageTool(session, 'Crop');
  await session.getByRole('button', { name: 'Apply crop', exact: true }).click();
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await openImageTool(session, 'Resize');
  for (const value of ['', '0', '-1', '1.5', '8193']) {
    await resize.getByRole('spinbutton', { name: 'Width', exact: true }).fill(value);
    await resize.getByRole('button', { name: 'Apply resize', exact: true }).click();
    await expect(session.getByRole('alert')).toContainText('positive integer dimensions');
    expect(await canvasSize(session)).toEqual({ width: 2, height: 3 });
    await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  }
  await openImageTool(session, 'Crop');
  const crop = session.getByRole('group', { name: 'Crop', exact: true });
  await crop.getByRole('spinbutton', { name: 'X', exact: true }).fill('2');
  await crop.getByRole('button', { name: 'Apply crop', exact: true }).click();
  await expect(session.getByRole('alert')).toContainText('inside the current image');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});

test('image dimension and pixel limits accept the exact boundaries and reject growth', async ({ page }) => {
  const session = await openImage(page, await fixture(page, 'image/png', 1, 1));
  await openImageTool(session, 'Resize');
  const resize = session.getByRole('group', { name: 'Resize', exact: true });
  await resize.getByRole('spinbutton', { name: 'Width', exact: true }).fill('4096');
  await resize.getByRole('spinbutton', { name: 'Height', exact: true }).fill('4096');
  await resize.getByRole('button', { name: 'Apply resize', exact: true }).click();
  expect(await decoded(page, (await download(page, session)).bytes, false)).toMatchObject({ width: 4096, height: 4096 });
  await resize.getByRole('spinbutton', { name: 'Height', exact: true }).fill('4097');
  await resize.getByRole('button', { name: 'Apply resize', exact: true }).click();
  await expect(session.getByRole('alert')).toContainText('16,777,216 pixels');
  expect(await canvasSize(session)).toEqual({ width: 4096, height: 4096 });
  await resize.getByRole('spinbutton', { name: 'Width', exact: true }).fill('8192');
  await resize.getByRole('spinbutton', { name: 'Height', exact: true }).fill('1');
  await resize.getByRole('button', { name: 'Apply resize', exact: true }).click();
  expect(await decoded(page, (await download(page, session)).bytes, false)).toMatchObject({ width: 8192, height: 1 });
});

function chunk(type: string, data: Buffer) {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length, 0);
  result.write(type, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

test('image input limits accept exactly 5 MiB and refuse oversized originals', async ({ page }) => {
  const base = await fixture(page);
  for (const extra of [0, 1]) {
    const text = Buffer.alloc(5 * 1024 * 1024 + extra - base.length - 12, 120);
    text.write('note\0');
    const original = Buffer.concat([base.subarray(0, -12), chunk('tEXt', text), base.subarray(-12)]);
    expect(original.length).toBe(5 * 1024 * 1024 + extra);
    const session = await openImage(page, original);
    if (extra) {
      await expect(session.getByRole('alert')).toContainText('limited to 5 MB');
      await expect(session.getByRole('button', { name: 'Save As', exact: true })).toHaveCount(0);
    } else {
      await session.getByRole('button', { name: 'Rotate right', exact: true }).click();
      expect(await decoded(page, (await download(page, session)).bytes)).toMatchObject({ width: 3, height: 2 });
    }
    expect(await session.evaluate(element => (element as HTMLElement & { file: File }).file.size)).toBe(original.length);
  }
});

test('animated PNG is rejected without flattening it to a static export', async ({ page }) => {
  const base = await fixture(page);
  const control = Buffer.alloc(8);
  control.writeUInt32BE(2);
  const frame = (sequence: number) => {
    const data = Buffer.alloc(26);
    data.writeUInt32BE(sequence);
    data.writeUInt32BE(2, 4);
    data.writeUInt32BE(3, 8);
    data.writeUInt16BE(1, 20);
    data.writeUInt16BE(10, 22);
    return chunk('fcTL', data);
  };
  const chunks: Buffer[] = [];
  const compressed: Buffer[] = [];
  let inserted = false;
  for (let offset = 8; offset < base.length - 12;) {
    const length = base.readUInt32BE(offset);
    const type = base.toString('ascii', offset + 4, offset + 8);
    if (type === 'IDAT') {
      if (!inserted) { chunks.push(chunk('acTL', control), frame(0)); inserted = true; }
      compressed.push(base.subarray(offset + 8, offset + 8 + length));
    }
    chunks.push(base.subarray(offset, offset + length + 12));
    offset += length + 12;
  }
  const sequence = Buffer.alloc(4);
  sequence.writeUInt32BE(2);
  const original = Buffer.concat([base.subarray(0, 8), ...chunks, frame(1), chunk('fdAT', Buffer.concat([sequence, ...compressed])), base.subarray(-12)]);
  expect(await decoded(page, original, false)).toMatchObject({ width: 2, height: 3 });
  const session = await openImage(page, original);
  await expect(session.getByRole('alert')).toContainText('Animated or multi-picture');
  await expect(session.getByRole('button', { name: 'Save As', exact: true })).toHaveCount(0);
});

test('multi-picture JPEG is rejected instead of dropping its secondary image', async ({ page }) => {
  const jpeg = await fixture(page, 'image/jpeg');
  const tiff = Buffer.alloc(82);
  tiff.write('II');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(3, 8);
  tiff.writeUInt16LE(0xb000, 10);
  tiff.writeUInt16LE(7, 12);
  tiff.writeUInt32LE(4, 14);
  tiff.write('0100', 18);
  tiff.writeUInt16LE(0xb001, 22);
  tiff.writeUInt16LE(4, 24);
  tiff.writeUInt32LE(1, 26);
  tiff.writeUInt32LE(2, 30);
  tiff.writeUInt16LE(0xb002, 34);
  tiff.writeUInt16LE(7, 36);
  tiff.writeUInt32LE(32, 38);
  tiff.writeUInt32LE(50, 42);
  tiff.writeUInt32LE(0x20030000, 50);
  tiff.writeUInt32LE(jpeg.length + 90, 54);
  tiff.writeUInt32LE(jpeg.length, 70);
  tiff.writeUInt32LE(jpeg.length + 80, 74);
  const marker = Buffer.from([0xff, 0xe2, 0x00, 0x58, 0x4d, 0x50, 0x46, 0x00]);
  const original = Buffer.concat([jpeg.subarray(0, 2), marker, tiff, jpeg.subarray(2), jpeg]);
  expect(await decoded(page, original, false)).toMatchObject({ width: 2, height: 3 });
  const session = await openImage(page, original, 'multi.jpg');
  await expect(session.getByRole('alert')).toContainText('Animated or multi-picture');
  await expect(session.getByRole('button', { name: 'Save As', exact: true })).toHaveCount(0);
});

test('oversized PNG exports fail without clearing edits and resizing permits a valid download', async ({ page }) => {
  await page.goto('/');
  const fixture = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 2048;
    canvas.height = 1536;
    const context = canvas.getContext('2d')!;
    const image = context.createImageData(canvas.width, canvas.height);
    let seed = 1234;
    for (let index = 0; index < image.data.length; index += 4) {
      for (let channel = 0; channel < 3; channel++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
        image.data[index + channel] = seed >>> 24;
      }
      image.data[index + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    const jpeg = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(jpeg), character => character.charCodeAt(0))]));
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw new Error('Fixture PNG encoding failed');
    canvas.width = canvas.height = 0;
    return { jpeg, pngSize: png.size };
  });
  expect(fixture.pngSize).toBeGreaterThan(5 * 1024 * 1024);
  const original = Buffer.from(fixture.jpeg, 'base64');
  expect(original.length).toBeLessThan(5 * 1024 * 1024);
  const session = await openImage(page, original, 'noise.jpg');
  await session.getByRole('button', { name: 'Flip horizontally', exact: true }).click();
  await session.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(session.getByRole('alert')).toContainText('PNG exports are limited to 5 MB');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeEnabled();
  expect(await canvasSize(session)).toEqual({ width: 2048, height: 1536 });
  await openImageTool(session, 'Resize');
  const resize = session.getByRole('group', { name: 'Resize', exact: true });
  await resize.getByRole('spinbutton', { name: 'Width', exact: true }).fill('1');
  await resize.getByRole('spinbutton', { name: 'Height', exact: true }).fill('1');
  await resize.getByRole('button', { name: 'Apply resize', exact: true }).click();
  const result = await download(page, session);
  expect(result.name).toBe('noise.png');
  expect(await decoded(page, result.bytes)).toMatchObject({ width: 1, height: 1 });
});

test('corrupt and over-dimensioned originals fail explicitly instead of producing exports', async ({ page }) => {
  for (const original of [Buffer.from('not an image'), (await fixture(page)).subarray(0, 40), await fixture(page, 'image/png', 8193, 1)]) {
    const session = await openImage(page, original);
    await expect(session.getByRole('alert')).toBeVisible();
    await expect(session.getByRole('button', { name: 'Save As', exact: true })).toHaveCount(0);
  }
});

test('GIF and WebP remain read-only instead of being silently converted', async ({ page }) => {
  for (const [name, bytes] of [
    ['source.gif', Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')],
    ['source.webp', await fixture(page, 'image/webp')],
  ] as const) {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.locator('file-picker input[type="file"]').setInputFiles({ name, mimeType: '', buffer: bytes });
    await expect(page.locator('image-viewer img')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('image-editor, source-editor')).toHaveCount(0);
  }
});

test('image transform limits and bounded history remain usable through discard', async ({ page }) => {
  const session = await openImage(page, await fixture(page));
  for (let index = 0; index < 40; index++) await session.getByRole('button', { name: 'Rotate right', exact: true }).click();
  expect(await canvasSize(session)).toEqual({ width: 2, height: 3 });
  await session.getByRole('button', { name: 'Rotate right', exact: true }).click();
  await expect(session.getByRole('alert')).toContainText('40 transforms');
  for (let index = 0; index < 19; index++) await session.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeEnabled();
  page.once('dialog', dialog => dialog.accept());
  await session.getByRole('button', { name: 'Discard changes', exact: true }).click();
  expect(await canvasSize(session)).toEqual({ width: 2, height: 3 });
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});

test('a delayed image read cannot replace a newer file', async ({ page }) => {
  const original = await fixture(page);
  const replacement = await fixture(page, 'image/png', 1, 1);
  const session = await openImage(page, original);
  await session.evaluate(element => {
    const target = element as HTMLElement & { file: File };
    const read = target.file.arrayBuffer.bind(target.file);
    target.file.arrayBuffer = () => new Promise(resolve => {
      document.addEventListener('finish-image-read', () => { void read().then(resolve); }, { once: true });
    });
    const parent = target.parentNode!;
    target.remove();
    parent.appendChild(target);
  });
  await page.locator('file-viewer').first().evaluate((element, bytes) => {
    (element as HTMLElement & { file: File }).file = new File([new Uint8Array(bytes)], 'replacement.png');
  }, Array.from(replacement));
  await enterEditing(session);
  await expect(session.getByRole('button', { name: 'Rotate right', exact: true })).toBeEnabled({ timeout: 15000 });
  await session.evaluate(() => document.dispatchEvent(new Event('finish-image-read')));
  expect(await canvasSize(session)).toEqual({ width: 1, height: 1 });
  await session.getByRole('button', { name: 'Flip horizontally', exact: true }).click();
  expect((await download(page, session)).name).toBe('replacement.png');
});

test('a stale PNG export cannot download or clear a replacement image session', async ({ page }) => {
  const original = await fixture(page);
  const replacement = await fixture(page, 'image/png', 1, 1);
  const session = await openImage(page, original);
  await session.getByRole('button', { name: 'Rotate right', exact: true }).click();
  await openImageTool(session, 'Resize');
  await session.getByRole('group', { name: 'Resize', exact: true }).getByRole('spinbutton', { name: 'Width', exact: true }).fill('17');
  await session.locator('canvas').evaluate(async element => {
    const canvas = element as HTMLCanvasElement;
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    canvas.toBlob = callback => { document.addEventListener('finish-image-export', () => callback(blob), { once: true }); };
  });
  let downloads = 0;
  page.on('download', () => downloads++);
  await session.getByRole('button', { name: 'Commit', exact: true }).click();
  await page.locator('file-viewer').first().evaluate((element, bytes) => {
    (element as HTMLElement & { file: File }).file = new File([new Uint8Array(bytes)], 'replacement.png');
  }, Array.from(replacement));
  await enterEditing(session);
  await expect(session.getByRole('button', { name: 'Rotate right', exact: true })).toBeEnabled({ timeout: 15000 });
  await session.evaluate(async () => {
    document.dispatchEvent(new Event('finish-image-export'));
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(downloads).toBe(0);
  expect(await canvasSize(session)).toEqual({ width: 1, height: 1 });
  await expect(session.getByRole('complementary')).toHaveCount(0);
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});

test('image editing supports keyboard Save As and narrow toolbars without overflow', async ({ page }) => {
  const original = await fixture(page);
  await page.setViewportSize({ width: 375, height: 812 });
  const session = await openImage(page, original);
  await openToolbarMenu(session.getByRole('toolbar').first(), 'Tools');
  await session.getByRole('button', { name: 'Rotate right', exact: true }).click();
  const result = page.waitForEvent('download');
  await session.getByRole('toolbar').first().getByRole('button', { name: 'Tools', exact: true }).press('ControlOrMeta+s');
  await saveReadModeWithKeyboard(session);
  expect(await decoded(page, await readFile((await (await result).path())!))).toMatchObject({ width: 3, height: 2 });
  await enterEditing(session);
  expect((await session.getByRole('toolbar').first().boundingBox())!.width).toBeLessThanOrEqual(375);
  expect((await session.locator('canvas').boundingBox())!.width).toBeLessThanOrEqual(375);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
