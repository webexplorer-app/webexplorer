import { fileToolbar, openToolbarMenu } from './editing-helpers';
import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LitElement } from 'lit';

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'test.naodoc');
const tagged = (Case: string, ...Fields: unknown[]) => Fields.length ? { Case, Fields } : { Case };
const length = (Value: number, Unit = 'Px') => ({ Value, Unit: tagged(Unit) });
const edges = (value: number) => ({ Top: length(value), Right: length(value), Bottom: length(value), Left: length(value) });
const textStyle = {
  FontFamily: null, FontSize: null, Weight: null, Style: null,
  Decorations: [], Color: null, Background: null, Features: {},
};
const boxStyle = {
  Background: null, Border: null, Padding: null, Margin: null,
  Width: null, Height: null, MinWidth: null, MaxWidth: null, TextAlign: null,
};
const placement = {
  Column: null, ColumnSpan: null, Row: null, RowSpan: null,
  Grow: null, Shrink: null, Basis: null, Order: null, Rect: null, AlignSelf: null,
};
const run = (text: string, style = {}) => tagged('Run', text, { ...textStyle, ...style });
const paragraph = (text: string) => tagged('Paragraph', [run(text)], null);
const pageSetup = {
  Width: length(300, 'Pt'), Height: length(200, 'Pt'),
  Orientation: tagged('Landscape'), Margins: edges(12),
};
const resource = (id: string, kind = 'Image') => ({
  Id: id, Kind: tagged(kind), MediaType: 'image/png',
  LocalPath: '../../private.png', Uri: 'https://example.com/naodoc-private.png',
  Sha256: null, PixelWidth: null, PixelHeight: null, DurationMs: null, Metadata: {},
});
const document = (blocks: unknown[] = []) => ({
  Schema: 'nao-doc/1',
  Metadata: { Title: null, Authors: [], Language: null, Created: null, Modified: null, Properties: {} },
  Resources: [], Body: tagged('Fluid', blocks), Sources: {}, DefaultPage: null,
});
const cell = (text: string, colSpan = 1, rowSpan = 1) => ({
  Content: [paragraph(text)], ColSpan: colSpan, RowSpan: rowSpan, Style: null,
});
const container = (layout: unknown, children: unknown[], style = {}) => tagged('Container', {
  Layout: layout, Children: children, Style: { ...boxStyle, ...style },
});
const child = (text: string, overrides = {}) => ({ Content: paragraph(text), Placement: { ...placement, ...overrides } });

async function openDocument(page: Page, value: unknown, name = 'preview.naodoc', mimeType = 'application/octet-stream') {
  return openSource(page, JSON.stringify(value), name, mimeType);
}

async function openSource(page: Page, source: string, name = 'preview.naodoc', mimeType = 'application/octet-stream') {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({
    name, mimeType, buffer: Buffer.from(source),
  });
  const viewer = page.locator('naodoc-viewer');
  await expect(viewer).toBeVisible();
  await expect(fileToolbar(page)).toBeVisible();
  return viewer;
}

test('opens the supplied NAODOC fixture and provides a searchable JSON tree alongside Preview', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles(fixture);
  const viewer = page.locator('naodoc-viewer');
  await expect(viewer.getByRole('heading', { name: 'Introduction', exact: true })).toBeVisible();
  await expect(viewer.getByRole('heading')).toHaveCount(3);
  await expect(viewer.locator('.fluid > p')).toHaveCount(3);
  await expect(viewer.getByRole('heading', { name: 'Marketing', exact: true })).toBeVisible();
  await expect(viewer.getByRole('heading', { name: 'Future', exact: true })).toBeVisible();
  await expect(viewer.locator('.fluid')).toContainText("Claude's capabilities");
  await expect(viewer.getByRole('alert')).toHaveCount(0);
  const toolbar = fileToolbar(page);
  await expect(toolbar.getByRole('button', { name: 'Text', exact: true })).toHaveCount(0);
  await toolbar.getByRole('combobox', { name: 'View mode', exact: true }).first().selectOption('source');
  const json = viewer.locator('tree-viewer');
  await expect(json.locator('.key').filter({ hasText: /^Schema$/ })).toBeVisible();
  await expect(json.locator('.value.string').filter({ hasText: /^nao-doc\/1$/ })).toBeVisible();
  await expect(toolbar.getByRole('combobox', { name: 'View mode', exact: true }).first()).toHaveValue('source');
  await fileToolbar(page).getByRole('button', { name: 'Collapse All', exact: true }).click();
  await expect(json.locator('.key')).toHaveCount(0);
  await fileToolbar(page).getByRole('button', { name: 'Expand All', exact: true }).click();
  await fileToolbar(page).getByRole('textbox', { name: 'Search...' }).fill('Introduction');
  await expect(json.locator('.node-row.highlight')).toContainText('Introduction');
  await expect(json.locator('[contenteditable="true"]')).toHaveCount(0);
  await toolbar.getByRole('combobox', { name: 'View mode', exact: true }).first().selectOption('preview');
  await expect(viewer.locator('.fluid > p')).toHaveCount(3);
  await expect(toolbar.getByRole('combobox', { name: 'View mode', exact: true }).first()).toHaveValue('preview');
});

test('routes by the registered media type and displays metadata and empty content', async ({ page }) => {
  const value = { ...document(), Metadata: { Title: 'Example title', Authors: ['Writer A', 'Writer B'], Language: 'fr-FR', Created: null, Modified: null, Properties: {} } };
  const viewer = await openDocument(page, value, 'document', 'application/vnd.nao.document');
  await expect(viewer.getByRole('heading', { name: 'Example title' })).toBeVisible();
  await expect(viewer.locator('.metadata')).toContainText('Writer A, Writer B');
  await expect(viewer.locator('.preview')).toHaveAttribute('lang', 'fr-FR');
  await expect(viewer.locator('.fluid')).toHaveText('No data');
  await fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).first().selectOption('source');
  await expect(viewer.locator('tree-viewer .value.string').filter({ hasText: /^Example title$/ })).toBeVisible();
});

test('preserves literal JSON property names and types instead of interpreting them as XML', async ({ page }) => {
  const properties = {
    '@owner': 'Writer', '#text': 'Literal text', '#comment': '<script>not executable</script>',
    '#cdata': '<b>literal markup</b>', '#custom': 'Custom property', '0': 'Numeric object key',
  };
  const value = {
    ...document(),
    Metadata: { ...document().Metadata, Properties: properties },
    Extra: { '@count': 42, '@enabled': true, '@missing': null, list: ['Array item'] },
  };
  const viewer = await openDocument(page, value);
  await fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).first().selectOption('source');
  const json = viewer.locator('tree-viewer');
  await fileToolbar(page).getByRole('button', { name: 'Expand All', exact: true }).click();
  for (const [key, value] of Object.entries(properties)) {
    const label = json.locator('.key').filter({ hasText: new RegExp(`^${key}$`) });
    await expect(label).toBeVisible();
    await expect(label.locator('..').locator('.value.string')).toHaveText(value);
  }
  for (const [key, type, value] of [['@count', 'number', '42'], ['@enabled', 'boolean', 'true'], ['@missing', 'null', 'null']]) {
    const label = json.locator('.key').filter({ hasText: new RegExp(`^${key}$`) });
    await expect(label).toBeVisible();
    await expect(label.locator('..').locator(`.value.${type}`)).toHaveText(value);
  }
  await expect(json.locator('.node-row').filter({ hasText: 'Array item' }).locator('.array-index')).toHaveText('0');
  await expect(json.locator('.attr-name, .attr-value, .comment, .cdata, .text-content, script, b')).toHaveCount(0);
});

test('keeps nested JSON toolbar keys and mobile layout independent of the Preview/JSON toggle', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const viewer = await openDocument(page, document([paragraph('Keyboard document')]));
  const toolbar = fileToolbar(page);
  const source = toolbar.getByRole('combobox', { name: 'View mode', exact: true });
  await source.focus();
  await source.press('End');
  await expect(source).toBeFocused();
  await expect(source).toHaveValue('source');
  const json = viewer.locator('tree-viewer');
  const expand = fileToolbar(page).getByRole('button', { name: 'Expand All', exact: true });
  const collapse = fileToolbar(page).getByRole('button', { name: 'Collapse All', exact: true });
  await collapse.focus();
  await collapse.press('Home');
  const tools = toolbar.getByRole('button', { name: 'Tools', exact: true });
  await expect(tools).toBeFocused();
  await tools.press('ArrowRight');
  await expect(expand).toBeFocused();
  await expand.press('Enter');
  const search = fileToolbar(page).getByRole('textbox', { name: 'Search...' });
  await openToolbarMenu(toolbar, 'Tools');
  await search.fill('Keyboard document');
  await search.press('Home');
  await search.press('ArrowRight');
  await search.press('x');
  await expect(search).toHaveValue('Kxeyboard document');
  await expect(source).toHaveValue('source');
  expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  for (const button of await fileToolbar(page).getByRole('button').all()) {
    const bounds = await button.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375);
  }
  await source.focus();
  await source.press('Home');
  await expect(source).toBeFocused();
  await expect(source).toHaveValue('preview');
  await expect(viewer.locator('.fluid')).toHaveText('Keyboard document');
});

test('renders rich inlines, nested lists, tables, code, quotations and raw data', async ({ page }) => {
  const viewer = await openDocument(page, document([
    tagged('Heading', 2, [run('Rich document')]),
    tagged('Paragraph', [
      run('Styled', { FontFamily: 'serif', FontSize: length(18), Weight: tagged('Bold'), Style: tagged('Italic'), Decorations: [tagged('Underline')], Color: '#123456', Background: '#eeeeee' }),
      tagged('LineBreak'), tagged('InlineCode', '<literal>'),
      tagged('Link', [run('Safe link')], 'https://example.com/'),
      tagged('Link', [run('Unsafe link')], 'javascript:alert(1)'),
      tagged('InlineRaw', 'html', '<img src=x onerror=alert(1)>'),
    ], tagged('Center')),
    tagged('ListBlock', { Ordered: true, Start: 3, Items: [
      { Content: [paragraph('Ordered item'), tagged('ListBlock', { Ordered: false, Start: null, Items: [{ Content: [paragraph('Nested item')] }] })] },
    ] }),
    tagged('Table', {
      Columns: [{ Width: length(50, 'Percent'), Align: tagged('Right') }, { Width: null, Align: null }],
      Header: { Cells: [cell('Table heading', 2)] },
      Rows: [{ Cells: [cell('Spanning rows', 1, 2), cell('Second cell')] }, { Cells: [cell('Last cell')] }], Style: null,
    }),
    tagged('CodeBlock', 'js', 'const literal = "<script>";'),
    tagged('Quote', [paragraph('Quoted content')]),
    tagged('ThematicBreak'),
    tagged('BlockRaw', 'html', '<script>window.naodocExecuted = true</script>'),
  ]));
  await expect(viewer.getByRole('heading', { level: 2, name: 'Rich document' })).toBeVisible();
  const styled = viewer.locator('.fluid p span').filter({ hasText: /^Styled$/ });
  await expect(styled).toHaveCSS('font-weight', '700');
  await expect(styled).toHaveCSS('font-style', 'italic');
  await expect(styled).toHaveCSS('font-size', '18px');
  await expect(styled).toHaveCSS('color', 'rgb(18, 52, 86)');
  await expect(viewer.locator('ol')).toHaveAttribute('start', '3');
  await expect(viewer.locator('ol ul li')).toHaveText('Nested item');
  await expect(viewer.getByRole('columnheader')).toHaveAttribute('colspan', '2');
  await expect(viewer.getByRole('cell', { name: 'Spanning rows', exact: true })).toHaveAttribute('rowspan', '2');
  await expect(viewer.getByRole('cell', { name: 'Spanning rows', exact: true })).toHaveCSS('text-align', 'right');
  await expect(viewer.getByRole('cell', { name: 'Last cell', exact: true })).not.toHaveCSS('text-align', 'right');
  await expect(viewer.locator('code[data-language="js"]')).toHaveText('const literal = "<script>";');
  await expect(viewer.locator('blockquote')).toHaveText('Quoted content');
  await expect(viewer.locator('hr')).toHaveCount(1);
  await expect(viewer.getByRole('link')).toHaveCount(1);
  await expect(viewer.getByRole('link')).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(viewer.locator('.blocked-link')).toContainText('Link disabled');
  await expect(viewer.locator('.raw pre')).toHaveText('<script>window.naodocExecuted = true</script>');
  await expect(viewer.locator('script, img, iframe')).toHaveCount(0);
});

test('renders page dimensions, header/content/footer order, and all layout modes', async ({ page }) => {
  const value = {
    ...document(),
    Body: tagged('Paged', [{
      Setup: pageSetup,
      Header: [paragraph('Page header')], Footer: [paragraph('Page footer')],
      Content: [
        container(tagged('Flow'), [child('Flow child')]),
        container(tagged('Flex', { Direction: tagged('Row'), Wrap: tagged('Wrap'), Justify: tagged('SpaceBetween'), AlignItems: tagged('Center'), Gap: length(8) }), [
          child('Flex child', { Grow: 1, Basis: length(0), Order: 2, AlignSelf: tagged('End') }),
        ]),
        container(tagged('Grid', { Columns: [length(1, 'Fr'), length(-1, 'Auto')], Rows: [], ColumnGap: length(4), RowGap: length(6) }), [
          child('Grid child', { Column: 1, ColumnSpan: 2, Row: 1 }),
        ]),
        container(tagged('Absolute'), [
          child('Absolute child', { Rect: { X: length(20), Y: length(10), Width: length(100), Height: length(40) } }),
        ], { Height: length(60), Padding: edges(2), Background: '#eeeeee', Border: { Width: length(1), Color: '#123456', Style: tagged('Solid'), Radius: length(4) } }),
      ],
    }, { Setup: { ...pageSetup, Width: length(150, 'Pt'), Height: length(250, 'Pt'), Orientation: tagged('Portrait') }, Header: [], Content: [paragraph('Second page')], Footer: [] }]),
  };
  const viewer = await openDocument(page, value);
  await expect(viewer.locator('.page')).toHaveCount(2);
  const first = viewer.locator('.page').first();
  await expect(first).toHaveCSS('width', '400px');
  await expect(first).toHaveCSS('height', /266\.6\d*px/);
  await expect(first.locator(':scope > header')).toHaveText('Page header');
  await expect(first.locator(':scope > footer')).toHaveText('Page footer');
  await expect(first.locator('.layout').nth(1)).toHaveCSS('display', 'flex');
  await expect(first.locator('.layout').nth(1)).toHaveCSS('gap', '8px');
  await expect(first.locator('.layout').nth(1).locator('.layout-child')).toHaveCSS('flex-grow', '1');
  await expect(first.locator('.layout').nth(2)).toHaveCSS('display', 'grid');
  await expect(first.locator('.layout').nth(2).locator('.layout-child')).toHaveCSS('grid-column', '1 / span 2');
  await expect(first.locator('.layout').nth(3)).toHaveCSS('border-radius', '4px');
  await expect(first.locator('.layout').nth(3).locator('.layout-child')).toHaveCSS('position', 'absolute');
  await expect(first.locator('.layout').nth(3).locator('.layout-child')).toHaveCSS('left', '20px');
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(viewer.locator('.preview')).toBeVisible();
  expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

for (const mode of ['Flow', 'Grid', 'Flex', 'Absolute']) {
  test(`ignores placement fields irrelevant to a ${mode} container`, async ({ page }) => {
    const layouts: Record<string, unknown> = {
      Flow: tagged('Flow'),
      Grid: tagged('Grid', { Columns: [length(1, 'Fr')], Rows: [], ColumnGap: length(0), RowGap: length(0) }),
      Flex: tagged('Flex', { Direction: tagged('Row'), Wrap: tagged('NoWrap'), Justify: tagged('Start'), AlignItems: tagged('Start'), Gap: length(0) }),
      Absolute: tagged('Absolute'),
    };
    const irrelevant = {
      Column: 0, ColumnSpan: 0, Row: 0, RowSpan: 0,
      Grow: -1, Shrink: -1, Basis: length(1, 'Fr'), Order: 100_001,
      Rect: { X: length(0), Y: length(0), Width: length(-1), Height: length(-1) },
    };
    if (mode === 'Grid') Object.assign(irrelevant, { Column: 1, ColumnSpan: 1, Row: 1, RowSpan: 1, Order: 1 });
    if (mode === 'Flex') Object.assign(irrelevant, { Grow: 1, Shrink: 1, Basis: length(0), Order: 1 });
    if (mode === 'Absolute') Object.assign(irrelevant, { Rect: { X: length(10), Y: length(5), Width: length(150), Height: length(30) } });
    const viewer = await openDocument(page, document([
      container(layouts[mode], [child(`${mode} content`, irrelevant)], { Height: length(100) }),
    ]));
    await expect(viewer.getByRole('alert')).toHaveCount(0);
    const content = viewer.locator('.layout-child');
    await expect(content).toHaveText(`${mode} content`);
    await expect(content).toHaveCSS('position', mode === 'Absolute' ? 'absolute' : 'static');
    if (mode === 'Flow') await expect(content).toHaveAttribute('style', '');
    if (mode === 'Grid') await expect(content).toHaveCSS('grid-column', '1 / span 1');
    if (mode === 'Flex') await expect(content).toHaveCSS('flex-grow', '1');
    if (mode === 'Absolute') await expect(content).toHaveCSS('left', '10px');
  });
}

test('keeps resources inert and displays placeholders and captions without network access', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => { if (request.url().includes('naodoc-private')) requests.push(request.url()); });
  const value = {
    ...document([
      tagged('Paragraph', [tagged('InlineImage', 'image', 'Picture alt', { Width: length(100), Height: length(30) })], null),
      tagged('Media', { Resource: 'video', Alt: 'Video alt', Caption: [run('Media caption')], Size: null }),
    ]),
    Resources: [resource('image'), { ...resource('video', 'Video'), DurationMs: 3_600_000 }],
  };
  const viewer = await openDocument(page, value);
  await expect(viewer.locator('.resource')).toHaveCount(2);
  await expect(viewer.locator('.resource').first()).toContainText('Resource not loaded: Picture alt');
  await expect(viewer.locator('figcaption')).toHaveText('Media caption');
  await expect(viewer.locator('img, video, audio, iframe, object, embed, link, style')).toHaveCount(0);
  await expect(viewer.getByRole('alert')).toHaveCount(0);
  expect(requests).toEqual([]);
});

for (const [name, value, message] of [
  ['wrong schema', { ...document(), Schema: 'nao-doc/2' }, 'Unsupported NAODOC schema'],
  ['unknown block', document([tagged('Unexpected', [])]), 'Unsupported NAODOC case'],
  ['incorrect payload shape', document([tagged('Paragraph', [run('text')])]), 'Invalid NAODOC payload'],
  ['invalid heading', document([tagged('Heading', 7, [])]), 'Invalid NAODOC integer'],
  ['duplicate resources', { ...document(), Resources: [resource('same'), resource('same')] }, 'Duplicate NAODOC resource'],
  ['missing resource', document([tagged('Paragraph', [tagged('InlineImage', 'missing', null, null)], null)]), 'Missing NAODOC resource'],
  ['negative page width', { ...document(), Body: tagged('Paged', [{ Setup: { ...pageSetup, Width: length(-1) }, Header: [], Content: [], Footer: [] }]) }, 'Invalid NAODOC length'],
  ['invalid table span', document([tagged('Table', { Columns: [], Header: null, Rows: [{ Cells: [cell('bad', 0)] }], Style: null })]), 'Invalid NAODOC integer'],
  ['invalid grid placement', document([container(tagged('Grid', { Columns: [], Rows: [], ColumnGap: length(0), RowGap: length(0) }), [child('bad', { Column: 0 })])]), 'Invalid NAODOC integer'],
  ['negative flex factor', document([container(tagged('Flex', { Direction: tagged('Row'), Wrap: tagged('NoWrap'), Justify: tagged('Start'), AlignItems: tagged('Start'), Gap: length(0) }), [child('bad', { Grow: -1 })])]), 'Invalid NAODOC flex factor'],
  ['negative absolute width', document([container(tagged('Absolute'), [child('bad', { Rect: { X: length(0), Y: length(0), Width: length(-1), Height: length(10) } })])]), 'Invalid NAODOC length'],
  ['style injection', document([tagged('Paragraph', [run('bad', { FontFamily: 'serif; background: url(https://example.com/naodoc-private)' })], null)]), 'Invalid NAODOC font family'],
  ['unsafe color', document([tagged('Paragraph', [run('bad', { Color: 'url(https://example.com/naodoc-private)' })], null)]), 'NAODOC preview colors'],
] as const) {
  test(`rejects ${name} with a visible error and keeps the original source available`, async ({ page }) => {
    const viewer = await openDocument(page, value);
    await expect(viewer.getByRole('alert')).toContainText(message);
    await expect(viewer.locator('.fluid, .page')).toHaveCount(0);
    await fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).first().selectOption('source');
    const json = viewer.locator('tree-viewer');
    await expect(json.locator('.key').first()).toBeVisible();
    expect(await json.evaluate(async element => JSON.parse(await (element as HTMLElement & { file: File }).file.text()))).toEqual(value);
  });
}

for (const limit of ['file size', 'nesting', 'JSON values', 'page count']) {
  test(`accepts the exact ${limit} limit and rejects one beyond it through file upload`, async ({ page }) => {
    const source = (allowed: boolean) => {
      const value = document();
      if (limit === 'nesting') {
        let nested: Record<string, unknown> = value.Sources;
        for (let depth = 1; depth < (allowed ? 64 : 65); depth++) {
          const next = {};
          nested.next = next;
          nested = next;
        }
      } else if (limit === 'JSON values') {
        const sources = { values: Array<null>() };
        value.Sources = sources;
        let count = 0;
        JSON.parse(JSON.stringify(value), (_key: string, value: unknown) => { count++; return value; });
        sources.values = Array<null>(100_000 - count + (allowed ? 0 : 1)).fill(null);
      } else if (limit === 'page count') {
        value.Body = tagged('Paged', Array.from({ length: allowed ? 200 : 201 }, () => ({
          Setup: pageSetup, Header: [], Content: [], Footer: [],
        })));
      }
      const text = JSON.stringify(value);
      return limit === 'file size' ? text.padEnd(10 * 1024 * 1024 + (allowed ? 0 : 1), ' ') : text;
    };
    const viewer = await openSource(page, source(true));
    await expect(viewer.getByRole('alert')).toHaveCount(0);
    if (limit === 'page count') await expect(viewer.locator('.page')).toHaveCount(200);
    await fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).first().selectOption('source');
    await expect(viewer.locator('tree-viewer .key').filter({ hasText: /^Schema$/ })).toBeVisible();
    await openSource(page, source(false));
    const message = limit === 'file size' ? 'limited to 10 MB'
      : limit === 'page count' ? 'at most 200 pages' : 'complexity limits';
    await expect(viewer.getByRole('alert')).toContainText(message);
    await fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).first().selectOption('source');
    if (limit === 'page count') {
      await expect(viewer.locator('tree-viewer .key').filter({ hasText: /^Schema$/ })).toBeVisible();
    } else {
      await expect(viewer.getByRole('alert')).toContainText(message);
      await expect(viewer.locator('tree-viewer')).toHaveCount(0);
    }
  });
}

test('does not build a JSON tree for excessive nesting, even with an invalid schema', async ({ page }) => {
  const value = { ...document(), Schema: 'unsupported' };
  let nested: Record<string, unknown> = value.Sources;
  for (let i = 0; i < 70; i++) {
    const next = {};
    nested.next = next;
    nested = next;
  }
  const viewer = await openDocument(page, value);
  await fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).first().selectOption('source');
  await expect(viewer.getByRole('alert')).toContainText('complexity limits');
  await expect(viewer.locator('tree-viewer')).toHaveCount(0);
  await expect(viewer.locator('.source > pre')).toHaveText(JSON.stringify(value));
});

test('supports explicit JSON repair and ignores a stale file read', async ({ page }) => {
  const original = JSON.stringify(document([paragraph('Recovered text')])).replace(/}$/, ',}');
  const viewer = await openSource(page, original, 'broken.naodoc', 'application/vnd.nao.document');
  await expect(viewer.getByRole('alert')).toBeVisible();
  await fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).first().selectOption('source');
  await expect(viewer.locator('tree-viewer')).toHaveCount(0);
  await expect(viewer.locator('.source > pre')).toContainText('Recovered text');
  await viewer.getByRole('button', { name: 'Repair JSON', exact: true }).click();
  await expect(viewer.locator('tree-viewer')).toBeVisible();
  await fileToolbar(page).getByRole('button', { name: 'Expand All', exact: true }).click();
  await expect(viewer.locator('tree-viewer .value.string').filter({ hasText: /^Recovered text$/ })).toBeVisible();
  await fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).first().selectOption('preview');
  await expect(viewer.locator('.fluid')).toHaveText('Recovered text');
  await expect(viewer.getByRole('status')).toContainText('original file is unchanged');
  expect(await viewer.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(original);
  await viewer.evaluate(async element => {
    const viewer = element as LitElement & { file: File };
    const source = await viewer.file.text();
    let resolve!: (value: string) => void;
    const delayed = new File([], 'delayed.naodoc');
    delayed.text = () => new Promise(done => { resolve = done; });
    viewer.file = delayed;
    await viewer.updateComplete;
    viewer.file = new File([source.replace(',}', '}').replace('Recovered text', 'Latest text')], 'latest.naodoc');
    await viewer.updateComplete;
    resolve('{}');
  });
  await expect(viewer.locator('.fluid')).toHaveText('Latest text');
  await expect(viewer.getByRole('alert')).toHaveCount(0);
  await fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).first().selectOption('source');
  await fileToolbar(page).getByRole('button', { name: 'Expand All', exact: true }).click();
  await expect(viewer.locator('tree-viewer .value.string').filter({ hasText: /^Latest text$/ })).toBeVisible();
  await expect(viewer.getByRole('status')).toHaveCount(0);
});

for (const repair of [false, true]) {
  test(`finishes ${repair ? 'JSON repair' : 'loading'} after reconnecting during an asynchronous file read`, async ({ page }) => {
    const source = JSON.stringify(document([paragraph('Reconnected text')]));
    const original = repair ? source.replace(/}$/, ',}') : source;
    const viewer = repair ? await openSource(page, original)
      : await openDocument(page, document([paragraph('Initial text')]));
    const resolve = await viewer.evaluateHandle(async (element, repair) => {
      const viewer = element as LitElement & { file: File };
      let resolve!: (source: string) => void;
      const pending = new Promise<string>(done => { resolve = done; });
      if (repair) viewer.file.text = () => pending;
      else {
        const file = new File([], 'pending.naodoc');
        file.text = () => pending;
        viewer.file = file;
        await viewer.updateComplete;
      }
      return (source: string) => resolve(source);
    }, repair);
    if (repair) await viewer.getByRole('button', { name: 'Repair JSON', exact: true }).click();
    await expect(viewer.getByRole('status')).toHaveText('Loading');
    await viewer.evaluate(element => {
      const parent = element.parentNode!;
      const next = element.nextSibling;
      element.remove();
      parent.insertBefore(element, next);
    });
    await resolve.evaluate((resolve, source) => resolve(source), original);
    await resolve.dispose();
    await expect(viewer.locator('.fluid')).toHaveText('Reconnected text');
    if (repair) await expect(viewer.getByRole('status')).toContainText('original file is unchanged');
    else await expect(viewer.getByRole('status')).toHaveCount(0);
    await fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).first().selectOption('source');
    await fileToolbar(page).getByRole('button', { name: 'Expand All', exact: true }).click();
    await expect(viewer.locator('tree-viewer .value.string').filter({ hasText: /^Reconnected text$/ })).toBeVisible();
  });
}

test('clears a pending document, ignores its rejected read, and loads a replacement', async ({ page }) => {
  const viewer = await openDocument(page, document([paragraph('Initial text')]));
  await fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).first().selectOption('source');
  await expect(viewer.locator('tree-viewer')).toBeVisible();
  await viewer.evaluate(async element => {
    const viewer = element as LitElement & { file: File | null };
    let reject!: (error: Error) => void;
    const file = new File([], 'pending.naodoc');
    file.text = () => new Promise((_resolve, fail) => { reject = fail; });
    viewer.file = file;
    await viewer.updateComplete;
    viewer.file = null;
    await viewer.updateComplete;
    reject(new Error('Stale read failure'));
  });
  await expect(viewer).toHaveText('No File Selected');
  await expect(viewer.locator('tree-viewer, .fluid, [role="alert"], [role="status"]')).toHaveCount(0);
  await viewer.evaluate((element, source) => {
    (element as HTMLElement & { file: File }).file = new File([source], 'replacement.naodoc');
  }, JSON.stringify(document([paragraph('Replacement text')])));
  await expect(viewer.locator('.fluid')).toHaveText('Replacement text');
  await expect(fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).first()).toHaveValue('preview');
});
