import { commitEditing, saveReadModeWithKeyboard, enterEditing, leaveEditing, openToolbarMenu } from './editing-helpers';
import { test, expect, type Page, type Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';

function chunk(name: string, data: Buffer) {
  const result = Buffer.alloc(8 + data.length + data.length % 2);
  result.write(name);
  result.writeUInt32LE(data.length, 4);
  data.copy(result, 8);
  return result;
}

function riff(chunks: Buffer[]) {
  const data = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF');
  header.writeUInt32LE(data.length + 4, 4);
  header.write('WAVE', 8);
  return Buffer.concat([header, data]);
}

function fixture(bits = 16, channels = 2, encoding = 1, frames = 20) {
  const format = Buffer.alloc(encoding === 3 ? 18 : 16);
  format.writeUInt16LE(encoding);
  format.writeUInt16LE(channels, 2);
  format.writeUInt32LE(8000, 4);
  format.writeUInt32LE(8000 * channels * bits / 8, 8);
  format.writeUInt16LE(channels * bits / 8, 12);
  format.writeUInt16LE(bits, 14);
  const samples = Buffer.alloc(frames * channels * bits / 8);
  for (let index = 0; index < samples.length; index++) samples[index] = index % 256;
  if (encoding === 3) for (let index = 0; index < samples.length; index += 4) samples.writeFloatLE(Math.sin(index) * 0.5, index);
  return { format, samples, bytes: riff([chunk('JUNK', Buffer.from([1, 2, 3])), chunk('fmt ', format),
    chunk('LIST', Buffer.from('INFOmetadata')), chunk('data', samples), chunk('cue ', Buffer.alloc(4))]) };
}

function parts(bytes: Buffer) {
  const result = new Map<string, Buffer>();
  expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
  expect(bytes.readUInt32LE(4)).toBe(bytes.length - 8);
  expect(bytes.toString('ascii', 8, 12)).toBe('WAVE');
  for (let offset = 12; offset < bytes.length;) {
    const length = bytes.readUInt32LE(offset + 4);
    result.set(bytes.toString('ascii', offset, offset + 4), bytes.subarray(offset + 8, offset + 8 + length));
    offset += 8 + length + length % 2;
  }
  return result;
}

async function open(page: Page, bytes: Buffer) {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({ name: 'source.wav', mimeType: 'audio/wav', buffer: bytes });
  const session = page.locator('file-viewer > audio-editor').first();
  await expect(session.getByRole('button', { name: 'Edit', exact: true, includeHidden: true })).toBeAttached({ timeout: 15000 });
  await enterEditing(session);
  await expect(session.getByRole('button', { name: 'Exit', exact: true })).toBeEnabled({ timeout: 15000 });
  return session;
}

async function trim(session: Locator, start: string, end: string) {
  await session.getByRole('spinbutton', { name: 'Start frame', exact: true }).fill(start);
  await session.getByRole('spinbutton', { name: 'End frame (exclusive)', exact: true }).fill(end);
  await session.getByRole('button', { name: 'Apply trim', exact: true }).click();
}

async function download(page: Page, session: Locator) {
  await enterEditing(session);
  await commitEditing(session);
  const result = page.waitForEvent('download');
  await session.getByRole('button', { name: 'Save As', exact: true }).click();
  const file = await result;
  expect(file.suggestedFilename()).toBe('source.wav');
  await enterEditing(session);
  return readFile((await file.path())!);
}

for (const [bits, channels, encoding] of [[8, 1, 1], [16, 2, 1], [24, 2, 1], [32, 2, 1], [32, 2, 3]] as const) {
  test(`trim preserves exact ${bits}-bit ${channels}-channel encoding ${encoding} samples and export header`, async ({ page }) => {
    const original = fixture(bits, channels, encoding);
    const session = await open(page, original.bytes);
    await expect(session.getByText('Export drops ancillary metadata.', { exact: false })).toBeVisible();
    await trim(session, '3', '8');
    const bytes = await download(page, session);
    const data = parts(bytes);
    expect(data.get('fmt ')).toEqual(original.format);
    expect(data.get('data')).toEqual(original.samples.subarray(3 * channels * bits / 8, 8 * channels * bits / 8));
    expect([...data.keys()]).toEqual(encoding === 3 ? ['fmt ', 'fact', 'data'] : ['fmt ', 'data']);
    if (bits === 8) expect(bytes[bytes.length - 1]).toBe(0);
    if (encoding === 3) expect(data.get('fact')!.readUInt32LE()).toBe(5);
    expect(await session.evaluate(async element => Array.from(new Uint8Array(await (element as HTMLElement & { file: File }).file.arrayBuffer())))).toEqual(Array.from(original.bytes));
  });
}

test('trim boundaries, subsequent trims and preview use the current draft without re-encoding', async ({ page }) => {
  const original = fixture(16, 2, 1, 16000);
  const session = await open(page, original.bytes);
  await trim(session, '0', '16000');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await trim(session, '4000', '12000');
  await expect(session.getByRole('spinbutton', { name: 'End frame (exclusive)', exact: true })).toHaveValue('8000');
  await trim(session, '0', '4000');
  const bytes = await download(page, session);
  expect(parts(bytes).get('data')).toEqual(original.samples.subarray(4000 * 4, 8000 * 4));
  await leaveEditing(session);
  await expect.poll(() => session.locator('audio-viewer audio').evaluate(audio => (audio as HTMLAudioElement).duration)).toBe(0.5);
  expect(await session.locator('audio-viewer').evaluate(element => (element as HTMLElement & { file: File }).file.type)).toBe('audio/wav');
});

test('invalid trim ranges report errors without creating history or changing the draft', async ({ page }) => {
  const session = await open(page, fixture().bytes);
  for (const [start, end] of [['', '4'], ['0', ''], ['-1', '4'], ['2', '2'], ['5', '4'], ['1.5', '4'], ['0', '21'], ['0', '0']]) {
    await trim(session, start, end);
    await expect(session.getByRole('alert')).toContainText('non-empty range');
    await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
    await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  }
  await trim(session, '19', '20');
  expect(parts(await download(page, session)).get('data')).toHaveLength(4);
});

test('WAV history, discard, navigation and reconnect retain the last saved baseline', async ({ page }) => {
  const session = await open(page, fixture().bytes);
  await trim(session, '2', '18');
  await download(page, session);
  await trim(session, '1', '15');
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(session.getByRole('spinbutton', { name: 'End frame (exclusive)', exact: true })).toHaveValue('14');
  await session.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(session.getByRole('spinbutton', { name: 'End frame (exclusive)', exact: true })).toHaveValue('16');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await session.getByRole('button', { name: 'Redo', exact: true }).click();
  await session.evaluate(element => { const parent = element.parentNode!; element.remove(); parent.appendChild(element); });
  await expect(session.getByRole('spinbutton', { name: 'End frame (exclusive)', exact: true })).toHaveValue('14');
  page.once('dialog', dialog => dialog.dismiss());
  await session.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeEnabled();
  page.once('dialog', dialog => dialog.accept());
  await session.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(session.getByRole('spinbutton', { name: 'End frame (exclusive)', exact: true })).toHaveValue('16');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});

test('WAV size limit accepts exactly 5 MiB and refuses oversized files without truncation', async ({ page }) => {
  const base = fixture();
  for (const extra of [0, 2]) {
    const padding = Buffer.alloc(5 * 1024 * 1024 + extra - 12 - 8 - 16 - 8 - base.samples.length - 8);
    const original = riff([chunk('fmt ', base.format), chunk('JUNK', padding), chunk('data', base.samples)]);
    expect(original.length).toBe(5 * 1024 * 1024 + extra);
    const session = await open(page, original);
    if (extra) {
      await expect(session.getByRole('alert')).toContainText('limited to 5 MB');
      await expect(session.getByRole('button', { name: 'Save As', exact: true })).toHaveCount(0);
    } else {
      await trim(session, '1', '20');
      expect(parts(await download(page, session)).get('data')).toEqual(base.samples.subarray(4));
    }
    expect(await session.evaluate(element => (element as HTMLElement & { file: File }).file.size)).toBe(original.length);
  }
});

test('unsupported encodings and malformed WAV containers fail explicitly', async ({ page }) => {
  const base = fixture();
  const compressed = Buffer.from(base.format);
  compressed.writeUInt16LE(6);
  const alignment = Buffer.from(base.format);
  alignment.writeUInt16LE(1, 12);
  const truncated = base.bytes.subarray(0, -1);
  const invalidSize = Buffer.from(base.bytes);
  invalidSize.writeUInt32LE(0, 4);
  const invalidRate = Buffer.from(base.format);
  invalidRate.writeUInt32LE(0, 4);
  for (const bytes of [
    Buffer.from('not a wave'), truncated, invalidSize,
    riff([chunk('fmt ', compressed), chunk('data', base.samples)]),
    riff([chunk('fmt ', alignment), chunk('data', base.samples)]),
    riff([chunk('fmt ', invalidRate), chunk('data', base.samples)]),
    riff([chunk('fmt ', base.format), chunk('data', base.samples), chunk('data', base.samples)]),
    riff([chunk('fmt ', base.format), chunk('fmt ', base.format), chunk('data', base.samples)]),
    riff([chunk('fmt ', base.format), chunk('data', base.samples.subarray(1))]),
    riff([chunk('fmt ', base.format), chunk('data', base.samples), chunk('LIST', Buffer.from('wavl'))]),
  ]) {
    const session = await open(page, bytes);
    await expect(session.getByRole('alert')).toContainText('Invalid or unsupported WAV');
    await expect(session.getByRole('button', { name: 'Save As', exact: true })).toHaveCount(0);
  }
});

test('empty WAV and unchanged trim parameters do not enable misleading exports', async ({ page }) => {
  const session = await open(page, fixture(16, 2, 1, 0).bytes);
  await expect(session.getByRole('button', { name: 'Apply trim', exact: true })).toBeDisabled();
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});

test('delayed WAV reads cannot overwrite a replacement draft', async ({ page }) => {
  const session = await open(page, fixture().bytes);
  const replacement = fixture(8, 1, 1, 10).bytes;
  await session.evaluate(element => {
    const target = element as HTMLElement & { file: File };
    const read = target.file.arrayBuffer.bind(target.file);
    target.file.arrayBuffer = () => new Promise(resolve => {
      document.addEventListener('finish-wav-read', () => { void read().then(resolve); }, { once: true });
    });
    const parent = element.parentNode!;
    element.remove();
    parent.appendChild(element);
  });
  await page.locator('file-viewer').first().evaluate((element, bytes) => {
    (element as HTMLElement & { file: File }).file = new File([new Uint8Array(bytes)], 'source.wav');
  }, Array.from(replacement));
  await enterEditing(session);
  await expect(session.getByRole('spinbutton', { name: 'End frame (exclusive)', exact: true })).toHaveValue('10');
  await session.evaluate(() => document.dispatchEvent(new Event('finish-wav-read')));
  await expect(session.getByRole('spinbutton', { name: 'End frame (exclusive)', exact: true })).toHaveValue('10');
  await trim(session, '1', '10');
  expect(parts(await download(page, session)).get('data')).toEqual(fixture(8, 1, 1, 10).samples.subarray(1));
});

test('audio keyboard Save As exports only applied edits and the toolbar fits narrow layouts', async ({ page }) => {
  const original = fixture();
  await page.setViewportSize({ width: 375, height: 812 });
  const session = await open(page, original.bytes);
  await session.getByRole('spinbutton', { name: 'Start frame', exact: true }).fill('1');
  await openToolbarMenu(session.getByRole('toolbar').first(), 'Actions');
  await expect(session.getByRole('toolbar').first().getByRole('button', { name: 'Discard changes', exact: true, includeHidden: true })).toBeDisabled();
  await trim(session, '1', '10');
  await session.getByRole('spinbutton', { name: 'Start frame', exact: true }).fill('3');
  const result = page.waitForEvent('download');
  await session.getByRole('spinbutton', { name: 'Start frame', exact: true }).press('ControlOrMeta+s');
  await saveReadModeWithKeyboard(session);
  expect(parts(await readFile((await (await result).path())!)).get('data')).toEqual(original.samples.subarray(4, 40));
  expect((await session.getByRole('toolbar').first().boundingBox())!.width).toBeLessThanOrEqual(375);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('other audio formats keep their existing read-only controls', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({ name: 'source.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from([0xff, 0xfb, 0x90, 0]) });
  await expect(page.locator('audio-viewer audio')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('audio-editor')).toHaveCount(0);
});

test('WAV export size failures leave history unchanged and a smaller trim recovers', async ({ page }) => {
  const base = fixture(32, 1, 3);
  const format = base.format.subarray(0, 16);
  const samples = Buffer.alloc(5 * 1024 * 1024 - 44);
  const original = riff([chunk('fmt ', format), chunk('data', samples)]);
  expect(original.length).toBe(5 * 1024 * 1024);
  const frames = samples.length / 4;
  const session = await open(page, original);
  await trim(session, '1', String(frames));
  await expect(session.getByRole('alert')).toContainText('limited to 5 MB');
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await trim(session, '3', String(frames));
  const bytes = await download(page, session);
  expect(bytes.length).toBe(5 * 1024 * 1024);
  expect(parts(bytes).get('data')).toEqual(samples.subarray(12));
});

test('failed WAV reconnects never download the original as a fallback and can retry the draft', async ({ page }) => {
  const original = fixture();
  const session = await open(page, original.bytes);
  await trim(session, '1', '10');
  await session.evaluate(element => {
    const target = element as HTMLElement & { history: File[]; index: number };
    const file = target.history[target.index];
    const read = file.arrayBuffer.bind(file);
    file.arrayBuffer = () => Promise.reject(new Error('Read unavailable'));
    document.addEventListener('restore-wav-read', () => { file.arrayBuffer = read; }, { once: true });
    const parent = element.parentNode!;
    element.remove();
    parent.appendChild(element);
  });
  await expect(session.getByRole('alert')).toContainText('Read unavailable');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
  await session.evaluate(() => document.dispatchEvent(new Event('restore-wav-read')));
  await session.evaluate(element => { const parent = element.parentNode!; element.remove(); parent.appendChild(element); });
  expect(parts(await download(page, session)).get('data')).toEqual(original.samples.subarray(4, 40));
});

test('WAV bounded history still discards to the original after older undo states expire', async ({ page }) => {
  const session = await open(page, fixture(8, 1, 1, 50).bytes);
  for (let index = 0; index < 21; index++) {
    await trim(session, '1', String(50 - index));
    await expect(session.getByRole('spinbutton', { name: 'End frame (exclusive)', exact: true })).toHaveValue(String(49 - index));
  }
  for (let index = 0; index < 19; index++) {
    await session.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(session.getByRole('spinbutton', { name: 'End frame (exclusive)', exact: true })).toHaveValue(String(30 + index));
  }
  await expect(session.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeEnabled();
  page.once('dialog', dialog => dialog.accept());
  await session.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(session.getByRole('spinbutton', { name: 'End frame (exclusive)', exact: true })).toHaveValue('50');
  await expect(session.getByRole('button', { name: 'Discard changes', exact: true })).toBeDisabled();
});
