import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { compilePlan, MAX_PLAN_BYTES, parsePlan, PlanError } from '../src/common/plan';
import { getFileTypeByExtension, getFileTypeByMime } from '../src/common/supported-types';
import { enterEditing, fileToolbar, leaveEditing } from './editing-helpers';

const fixtureUrl = new URL('./fixtures/test.plan', import.meta.url);
const wrap = (body: string) => `# Plan the task\n\n${body}\n`;

test('Markdown Plan preserves list order, nesting, prose choices and quoted annotations as data and diagrams', async () => {
  const source = await readFile(fixtureUrl, 'utf8');
  const plan = compilePlan(source);
  expect(parsePlan(source).version).toBe(1);
  expect(plan.root.order).toBe('ordered');
  expect(plan.root.children).toHaveLength(4);
  expect(plan.root.children[1]).toMatchObject({ order: 'unordered', kind: 'unordered' });
  expect(plan.root.children[1].children[0]).toMatchObject({ order: 'ordered', kind: 'sequence' });
  expect(plan.root.children[1].children[1]).toMatchObject({
    notes: 'Recipient: Also consider accessibility.\nReviewer: Explain evidence gaps.',
  });
  expect(JSON.parse(JSON.stringify(plan))).toEqual(plan);
  expect(compilePlan(source)).toEqual(plan);
  const ids = new Set(plan.graph.nodes.map(node => node.id));
  expect(ids.size).toBe(plan.graph.nodes.length);
  for (const edge of plan.graph.edges) {
    expect(ids.has(edge.from)).toBe(true);
    expect(ids.has(edge.to)).toBe(true);
    expect(['ordered', 'unordered']).toContain(edge.kind);
  }
  expect(plan.graph.edges).toContainEqual({ from: 'plan', to: 'step2', kind: 'ordered', index: 1 });
  expect(plan.graph.edges).toContainEqual({ from: 'step2', to: 'step2_2', kind: 'unordered', index: 1 });
  for (const node of plan.graph.nodes) expect(source.slice(node.span.start.offset, node.span.end.offset)).not.toBe('');
});

test('Markdown Plan uses CommonMark lists and paragraphs rather than custom keywords', () => {
  for (const marker of ['-', '*', '+', '1.', '1)']) {
    const root = compilePlan(wrap(`${marker} A task\n\n${' '.repeat(marker.length + 1)}> A note`)).root;
    expect(root.children[0]).toMatchObject({ instruction: 'A task', notes: 'A note' });
    expect(root.order).toBe(marker.startsWith('1') ? 'ordered' : 'unordered');
  }
  const root = compilePlan(wrap('1. First line\n   continued\n\n   Another paragraph.\n\n   > Reviewer: Ask "why".\n   >\n'
    + '   > - This is a note, not a subtask.\n   > ```json\n   > {"value":1 + 2}\n   > ```\n\n2. Review until ready.')).root;
  expect(root.children).toHaveLength(2);
  expect(root.children[0].instruction).toBe('First line\ncontinued\n\nAnother paragraph.');
  expect(root.children[0].notes).toBe('Reviewer: Ask "why".\n\n- This is a note, not a subtask.\n```json\n{"value":1 + 2}\n```');
  expect(root.children[0].children).toHaveLength(0);
  expect(compilePlan('# A goal').root.children).toHaveLength(0);
});

for (const [description, source, message] of [
  ['Flow', 'flow 1; entry Main;', 'Start with "# "'],
  ['code-like Plan', 'plan 1; sequence Main "Plan" {}', 'Start with "# "'],
  ['labelled Plan', 'Plan: Task\n  Step: Other', 'Start with "# "'],
  ['missing goal', '', 'Start with "# "'],
  ['missing title', '#', 'Describe what to do'],
  ['a second goal', '# First\n\n# Second', 'goal heading, paragraphs'],
  ['extra headings', wrap('## Task'), 'goal heading, paragraphs'],
  ['code blocks', wrap('```\nexample\n```'), 'goal heading, paragraphs'],
  ['HTML blocks', wrap('<script>alert(1)</script>'), 'goal heading, paragraphs'],
  ['thematic breaks', wrap('---'), 'goal heading, paragraphs'],
  ['empty steps', wrap('-'), 'Describe what to do'],
  ['mixed sibling list styles', wrap('1. First\n\n- Other'), 'one list style'],
  ['indented code blocks', wrap('    example'), 'goal heading, paragraphs'],
] as const) {
  test(`Markdown Plan rejects ${description} visibly`, () => expect(() => compilePlan(source)).toThrow(message));
}

test('Markdown Plan diagnostics and spans retain BOM, CRLF and Unicode locations', () => {
  const source = '\uFEFF# Plan 😀\r\n\r\n1. First\r\n\r\n   > 中文 😀';
  const plan = compilePlan(source);
  expect(plan.root.instruction).toBe('Plan 😀');
  expect(plan.root.children[0].notes).toBe('中文 😀');
  expect(plan.root.span.start.offset).toBe(1);
  expect(plan.root.children[0].span.end).toMatchObject({ offset: source.length, line: 5, column: 10 });
  const invalid = '\uFEFF# Goal\r\n\r\n## Other';
  try { compilePlan(invalid); throw new Error('Expected failure'); } catch (error) {
    expect(error).toBeInstanceOf(PlanError);
    if (!(error instanceof PlanError)) throw error;
    expect(error.diagnostic.span.start).toMatchObject({ offset: invalid.indexOf('##'), line: 3, column: 1 });
  }
});

test('Markdown Plan accepts exact size, line, step and nesting limits and rejects overflows', () => {
  const source = '# Task\n';
  expect(compilePlan(source + ' '.repeat(MAX_PLAN_BYTES - Buffer.byteLength(source))).root.id).toBe('plan');
  expect(() => compilePlan(source + ' '.repeat(MAX_PLAN_BYTES))).toThrow('1 MiB');
  const steps = Array(399).fill('1. Task').join('\n');
  expect(compilePlan(wrap(steps)).root.children).toHaveLength(399);
  expect(() => compilePlan(wrap(steps + '\n1. Overflow'))).toThrow('400 steps');
  const nested = (count: number) => wrap(Array.from({ length: count }, (_, n) => ' '.repeat(n * 2) + '- Group').join('\n'));
  expect(() => compilePlan(nested(47))).not.toThrow();
  expect(() => compilePlan(nested(48))).toThrow('48 levels');
  expect(() => compilePlan(source + '\n'.repeat(19999))).not.toThrow();
  expect(() => compilePlan(source + '\n'.repeat(20000))).toThrow('20,000 lines');
});

test('Markdown Plan documentation compiles and routing keeps ordinary Markdown separate', async () => {
  const doc = await readFile(new URL('../docs/plan.md', import.meta.url), 'utf8');
  expect(compilePlan(/```markdown\r?\n([\s\S]*?)```/.exec(doc)![1]).root.children).toHaveLength(4);
  expect(getFileTypeByExtension('PLAN')?.id).toBe('plan');
  expect(getFileTypeByMime('application/vnd.webexplorer.plan')?.id).toBe('plan');
  expect(getFileTypeByExtension('md')?.id).toBe('markdown');
  expect(getFileTypeByExtension('flow')).toBeUndefined();
});

async function openPlan(page: Page, source: string, name = 'task.plan', mimeType = '') {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({ name, mimeType, buffer: Buffer.from(source) });
  const viewer = page.locator('plan-viewer');
  await expect(viewer).toBeVisible({ timeout: 15000 });
  return viewer;
}

for (const dark of [false, true]) {
  test(`Markdown Plan opens as a diagram in ${dark ? 'dark' : 'light'} mode and retains exact Markdown`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    const source = await readFile(fixtureUrl, 'utf8');
    let taskRequests = 0;
    await page.route('**/ai/**', route => { taskRequests++; return route.abort(); });
    const viewer = await openPlan(page, source);
    await expect(viewer.locator('svg')).toBeVisible({ timeout: 15000 });
    await expect(viewer.locator('.x6-node[data-cell-id="plan"] > rect')).toHaveAttribute('fill', dark ? '#252525' : '#f5f5f5');
    await expect(viewer.locator('.x6-edge path[stroke-dasharray="6 4"]')).toHaveCount(
      compilePlan(source).graph.edges.filter(edge => edge.kind === 'unordered').length,
    );
    const toolbar = fileToolbar(page);
    const mode = toolbar.getByRole('combobox', { name: 'View mode', exact: true });
    await expect(mode.locator('option')).toHaveText(['Diagram', 'Read plan']);
    await mode.selectOption('source');
    expect(await viewer.locator('.source').textContent()).toBe(source);
    await expect(viewer.locator('.plan')).toBeHidden();
    await viewer.getByText('Technical details', { exact: true }).click();
    expect(JSON.parse((await viewer.locator('.plan').textContent())!)).toEqual(compilePlan(source));
    await mode.selectOption('diagram');
    await page.setViewportSize({ width: 375, height: 812 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    expect(taskRequests).toBe(0);
    await expect(toolbar.getByRole('button', { name: /^(Run|Execute)$/ })).toHaveCount(0);
  });
}

for (const size of ['small', 'wide'] as const) {
  test(`Plan read-only zoom scales a ${size} diagram and preserves Markdown across view changes`, async ({ page }) => {
    await page.setViewportSize({ width: size === 'wide' ? 375 : 1280, height: 800 });
    const source = size === 'small' ? wrap('1. Review') : await readFile(fixtureUrl, 'utf8');
    const viewer = await openPlan(page, source);
    const root = viewer.locator('.x6-node[data-cell-id="plan"] > rect');
    await expect(root).toBeVisible({ timeout: 15000 });
    const toolbar = page.locator('file-viewer').first().getByRole('toolbar').first();
    const zoomIn = viewer.getByRole('button', { name: 'Zoom in', exact: true });
    const zoomOut = viewer.getByRole('button', { name: 'Zoom out', exact: true });
    const reset = viewer.getByRole('button', { name: 'Reset', exact: true });
    const percentage = viewer.locator('.diagram-controls output');
    const mode = toolbar.getByRole('combobox');
    await reset.click();
    await expect(percentage).toHaveText('100%');
    const dimensions = () => root.evaluate(element => {
      const { width, height } = element.getBoundingClientRect();
      return { width, height };
    });
    const base = await dimensions();
    await zoomIn.click();
    await expect(percentage).toHaveText('125%');
    await expect.poll(() => root.evaluate(element => element.getBoundingClientRect().width)).toBeCloseTo(base.width * 1.25, 0);
    expect((await dimensions()).height).toBeCloseTo(base.height * 1.25, 0);
    await mode.selectOption('source');
    expect(await viewer.locator('.source').textContent()).toBe(source);
    await expect(zoomIn).toBeHidden();
    await mode.selectOption('diagram');
    await expect(percentage).toHaveText('125%');
    await expect.poll(() => root.evaluate(element => element.getBoundingClientRect().width)).toBeCloseTo(base.width * 1.25, 0);
    await zoomOut.focus();
    await zoomOut.press('Enter');
    await expect(percentage).toHaveText('100%');
    await expect.poll(() => root.evaluate(element => element.getBoundingClientRect().width)).toBeCloseTo(base.width, 0);
    for (let i = 0; i < 20 && await zoomOut.isEnabled(); i++) await zoomOut.click();
    await expect(percentage).toHaveText('25%');
    await expect(zoomOut).toBeDisabled();
    expect((await dimensions()).width).toBeCloseTo(base.width * 0.25, 0);
    await reset.click();
    for (let i = 0; i < 20 && await zoomIn.isEnabled(); i++) await zoomIn.click();
    await expect(percentage).toHaveText('400%');
    await expect(zoomIn).toBeDisabled();
    expect((await dimensions()).width).toBeCloseTo(base.width * 4, 0);
    await page.setViewportSize({ width: 375, height: 812 });
    await expect.poll(() => viewer.locator('.diagram svg').evaluate(element => element.getBoundingClientRect().width)).toBe(375);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await reset.click();
    await expect(percentage).toHaveText('100%');
    await zoomIn.click();
    await page.evaluate(() => document.body.appendChild(document.createElement('locale-selector')));
    await page.locator('locale-selector select').first().selectOption('zh-CN');
    await expect(viewer.getByRole('button', { name: '放大', exact: true })).toBeVisible();
    await expect(viewer.getByRole('button', { name: '缩小', exact: true })).toBeVisible();
    await expect(percentage).toHaveText('125%');
    await expect.poll(() => root.evaluate(element => element.getBoundingClientRect().width)).toBeCloseTo(base.width * 1.25, 0);
    await expect(viewer.getByRole('button', { name: '适应画布', exact: true })).toBeVisible();
    await mode.selectOption('source');
    expect(await viewer.locator('.source').textContent()).toBe(source);
  });
}

test('X6 Plan canvas pans and zooms without changing steps, and fits the automatic layout', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const source = await readFile(fixtureUrl, 'utf8');
  const viewer = await openPlan(page, source);
  const nodes = viewer.locator('.x6-node');
  await expect(nodes).toHaveCount(compilePlan(source).graph.nodes.length, { timeout: 15000 });
  const toolbar = fileToolbar(page);
  const canvas = viewer.locator('.diagram');
  const viewport = viewer.locator('.x6-graph-svg-viewport');
  const position = () => viewport.evaluate(element => {
    const matrix = (element as SVGGElement).transform.baseVal.consolidate()!.matrix;
    return { scale: matrix.a, x: matrix.e, y: matrix.f };
  });
  const original = await position();
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + 12, bounds.y + 12);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 72, bounds.y + 52, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await position()).x).toBeCloseTo(original.x + 60, 3);
  expect((await position()).y).toBeCloseTo(original.y + 40, 3);
  expect((await position()).scale).toBeCloseTo(original.scale, 5);
  const first = nodes.first();
  const nodePosition = await first.getAttribute('transform');
  const nodeBounds = (await first.boundingBox())!;
  await page.mouse.move(nodeBounds.x + nodeBounds.width / 2, nodeBounds.y + nodeBounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(nodeBounds.x + nodeBounds.width / 2 + 20, nodeBounds.y + nodeBounds.height / 2 + 20, { steps: 5 });
  await page.mouse.up();
  await expect(first).toHaveAttribute('transform', nodePosition!);
  const beforeKeyboard = await position();
  await canvas.focus();
  await canvas.press('ArrowRight');
  await expect.poll(async () => (await position()).x).toBeCloseTo(beforeKeyboard.x - 40, 3);
  const beforeWheel = await position();
  await canvas.dispatchEvent('wheel', { deltaY: -120, clientX: bounds.x + 200, clientY: bounds.y + 200 });
  expect((await position()).scale).toBe(beforeWheel.scale);
  await canvas.dispatchEvent('wheel', { deltaY: -120, ctrlKey: true, clientX: bounds.x + 200, clientY: bounds.y + 200 });
  await expect.poll(async () => (await position()).scale).toBeGreaterThan(beforeWheel.scale);
  const wheel = await position();
  await expect(viewer.locator('.diagram-controls output')).toHaveText(`${Math.round(wheel.scale * 100)}%`);
  const mode = toolbar.getByRole('combobox', { name: 'View mode', exact: true });
  await mode.selectOption('source');
  expect(await viewer.locator('.source').textContent()).toBe(source);
  await mode.selectOption('diagram');
  await expect.poll(async () => (await position()).scale).toBeCloseTo(wheel.scale, 5);
  expect((await position()).x).toBeCloseTo(wheel.x, 3);
  expect((await position()).y).toBeCloseTo(wheel.y, 3);
  await canvas.focus();
  await canvas.press('Home');
  for (const node of await nodes.all()) {
    const rect = (await node.boundingBox())!;
    expect(rect.x).toBeGreaterThanOrEqual(bounds.x);
    expect(rect.y).toBeGreaterThanOrEqual(bounds.y);
    expect(rect.x + rect.width).toBeLessThanOrEqual(bounds.x + bounds.width);
    expect(rect.y + rect.height).toBeLessThanOrEqual(bounds.y + bounds.height);
  }
  await expect(viewer.getByRole('textbox')).toHaveCount(0);
});

test('X6 Plan canvas renders all 400 allowed nodes without changing list order', async ({ page }) => {
  const source = wrap(Array.from({ length: 399 }, (_, index) => `${index + 1}. Task ${index + 1}`).join('\n'));
  const viewer = await openPlan(page, source);
  await expect(viewer.locator('.x6-node')).toHaveCount(400, { timeout: 15000 });
  await expect(viewer.locator('.x6-edge')).toHaveCount(399);
  const steps = await viewer.locator('.x6-node:not([data-cell-id="plan"])').evaluateAll(elements =>
    elements.map(element => ({
      id: element.getAttribute('data-cell-id'),
      x: (element as SVGGElement).transform.baseVal.consolidate()!.matrix.e,
    })));
  expect(steps.map(step => step.id)).toEqual(Array.from({ length: 399 }, (_, index) => `step${index + 1}`));
  expect(steps.every((step, index) => index === 0 || step.x > steps[index - 1].x)).toBe(true);
  await expect(viewer.getByRole('button', { name: 'Zoom in', exact: true })).toBeEnabled();
  await expect(viewer.getByRole('alert')).toHaveCount(0);
});

test('X6 loading errors are visible while the original Plan remains readable', async ({ page }) => {
  await page.route('**/src/components/plan-canvas.ts*', route => route.abort());
  const source = wrap('1. Review the plan');
  const viewer = await openPlan(page, source);
  await expect(viewer.getByRole('alert')).toBeVisible({ timeout: 15000 });
  const toolbar = fileToolbar(page);
  await expect(viewer.getByRole('button', { name: 'Zoom in', exact: true })).toBeDisabled();
  await toolbar.getByRole('combobox', { name: 'View mode', exact: true }).selectOption('source');
  expect(await viewer.locator('.source').textContent()).toBe(source);
});

test('Markdown Plan instructions and quoted HTML remain inert', async ({ page }) => {
  const source = wrap('1. "]; x [URL="javascript:alert(1)", label="<script>window.planRan=true</script>"]; //\n\n'
    + '   > <img src=x onerror=alert(1)>\n   > [link](https://example.invalid)');
  const viewer = await openPlan(page, source, 'task', 'application/vnd.webexplorer.plan');
  await expect(viewer.locator('svg')).toBeVisible({ timeout: 15000 });
  await expect(viewer.locator('svg script, svg a, svg image, svg foreignObject')).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, 'planRan'))).toBeUndefined();
  await fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).selectOption('source');
  expect(await viewer.locator('.source').textContent()).toBe(source);
  await expect(viewer.locator('img, script')).toHaveCount(0);
});

test('Markdown Plan invalid drafts remain editable but cannot be saved until fixed', async ({ page }) => {
  const original = wrap('-');
  const viewer = await openPlan(page, original);
  await expect(viewer.getByRole('alert')).toContainText('Describe what to do');
  const session = page.locator('file-viewer > source-editor').first();
  await enterEditing(session, 'source');
  const editor = session.getByRole('textbox', { name: 'Source editor', exact: true });
  await editor.fill(wrap('## Other'));
  let downloads = 0;
  page.on('download', () => downloads++);
  await fileToolbar(page).getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(session.getByRole('alert')).toContainText('goal heading, paragraphs');
  expect(downloads).toBe(0);
  const fixed = wrap('1. Task\n\n   > Recipient: Use local sources.');
  await editor.fill(fixed);
  const pending = page.waitForEvent('download');
  await fileToolbar(page).getByRole('button', { name: 'Commit', exact: true }).click();
  await fileToolbar(page).getByRole('button', { name: 'Save As', exact: true }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe('task.plan');
  expect(await readFile((await download.path())!, 'utf8')).toBe(fixed);
  await leaveEditing(session);
  expect(await session.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(original);
});

test('Markdown Plan rejects oversized and invalid UTF-8 files visibly', async ({ page }) => {
  await openPlan(page, ' '.repeat(MAX_PLAN_BYTES + 1));
  await expect(page.locator('plan-viewer').getByRole('alert')).toContainText('1 MiB');
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({ name: 'invalid.plan', mimeType: '', buffer: Buffer.from([0xff]) });
  await expect(page.locator('plan-viewer').getByRole('alert')).toBeVisible({ timeout: 15000 });
});
