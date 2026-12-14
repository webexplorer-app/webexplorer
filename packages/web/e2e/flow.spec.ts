import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { compileFlow, FlowError, MAX_FLOW_BYTES, parseFlow } from '../src/common/flow';
import { flowDiagramDot } from '../src/common/flow-diagram';
import { enterEditing, expectFlushToolbar, fileToolbar, leaveEditing } from './editing-helpers';

const fixtureUrl = new URL('./fixtures/test.flow', import.meta.url);
const wrap = (body: string, parameters = '') => `flow 1;\nentry Main;\nworkflow Main(${parameters}) {\n${body}\n}`;
const literal = (source: string) => parseFlow(wrap(`yield ${source};`)).workflows[0].body.result;

test('Flow compiles the complete research fixture into a deterministic, serializable plan and graph', async () => {
  const source = await readFile(fixtureUrl, 'utf8');
  const ast = parseFlow(source);
  const plan = compileFlow(source);
  expect(ast.version).toBe(1);
  expect(plan.schema).toBe('flow-plan/1');
  expect(plan.entry).toBe('Research');
  expect(JSON.parse(JSON.stringify(plan))).toEqual(plan);
  expect(compileFlow(source)).toEqual(plan);
  expect(plan.workflows[1].body.steps.map(step => step.kind)).toEqual(['sequence', 'parallel', 'if', 'while', 'try']);
  const summary = plan.workflows[0].body.steps[0];
  expect(summary).toMatchObject({ kind: 'task', name: 'summary', target: 'ai.summarize',
    policy: { retries: 1, backoffMs: 250, timeoutMs: 30000 } });
  const research = plan.workflows[1].body.steps[0];
  expect(research.kind).toBe('sequence');
  if (research.kind === 'sequence') {
    expect(research.body.steps[1]).toMatchObject({ policy: { retries: 0, backoffMs: 0, timeoutMs: 30000 } });
  }
  for (const graph of plan.graphs) {
    const ids = new Set(graph.nodes.map(node => node.id));
    expect(ids.size).toBe(graph.nodes.length);
    for (const edge of graph.edges) {
      expect(ids.has(edge.from)).toBe(true);
      expect(ids.has(edge.to)).toBe(true);
    }
    for (const node of graph.nodes) {
      expect(source.slice(node.span.start.offset, node.span.end.offset).length).toBeGreaterThan(0);
    }
  }
});

test('Flow graphs retain fork/join, both conditional paths, bounded loop back-edges and exhausted-error handlers', async () => {
  const graph = compileFlow(await readFile(fixtureUrl, 'utf8')).graphs[1];
  const find = (label: string) => graph.nodes.find(node => node.label === label)!.id;
  const fork = find('parallel checks');
  const join = find('checks result');
  expect(graph.edges.filter(edge => edge.from === fork && edge.kind === 'branch')).toHaveLength(2);
  expect(graph.edges.filter(edge => edge.to === join && edge.kind === 'join')).toHaveLength(2);
  const decision = find('if decision');
  expect(graph.edges.filter(edge => edge.from === decision).map(edge => edge.kind)).toEqual(['true', 'false']);
  for (const label of ['for reports', 'while polling']) {
    const loop = find(label);
    expect(graph.edges.some(edge => edge.from === loop && edge.kind === 'done')).toBe(true);
    expect(graph.edges.some(edge => edge.to === loop && edge.kind === 'repeat')).toBe(true);
  }
  expect(graph.edges).toContainEqual({ from: find('task send: report.publish'), to: find('catch error'), kind: 'error' });
  expect(graph.edges.some(edge => edge.from === find('task notify: ai.explain_error') && edge.to === find('catch error'))).toBe(false);
  expect(graph.nodes.length).toBeLessThan(80); // Loops are represented once, never unrolled.
});

test('Flow expression precedence and JSON values survive parsing without evaluation', () => {
  expect(literal('1 + 2 * 3 == 7 && !false || null ?? true ? "yes" : "no"')).toMatchObject({
    kind: 'conditional', condition: { kind: 'binary', operator: '??',
      left: { kind: 'binary', operator: '||', left: { kind: 'binary', operator: '&&',
        left: { kind: 'binary', operator: '==', left: { kind: 'binary', operator: '+',
          right: { kind: 'binary', operator: '*' } } } } } },
    then: { kind: 'literal', value: 'yes' }, else: { kind: 'literal', value: 'no' },
  });
  expect(literal('{values: [null, true, -2.5e2, "line\\n\\u4e2d"], "odd key": {constructor: 1},}')).toMatchObject({
    kind: 'object', entries: [{ key: 'values', value: { kind: 'array', items: [
      { kind: 'literal', value: null }, { kind: 'literal', value: true },
      { kind: 'unary', operator: '-', operand: { value: 250 } }, { kind: 'literal', value: 'line\n中' },
    ] } }, { key: 'odd key' }],
  });
  const member = parseFlow(wrap('yield data.items[0].name;', 'data')).workflows[0].body.result;
  expect(member).toMatchObject({ kind: 'member', object: { kind: 'member',
    object: { kind: 'member', object: { kind: 'name', name: 'data' } }, property: { value: 0 } },
  property: { value: 'name' } });
  expect(literal('10 - 3 - 1')).toMatchObject({ kind: 'binary', operator: '-', left: { kind: 'binary', operator: '-' } });
});

test('Flow diagnostics identify the exact line, column and source range of an undefined reference', () => {
  const source = wrap('  yield missing;');
  try {
    compileFlow(source);
    throw new Error('Expected compilation to fail');
  } catch (error) {
    expect(error).toBeInstanceOf(FlowError);
    if (!(error instanceof FlowError)) throw error;
    const diagnostic = error.diagnostic;
    expect(diagnostic).toMatchObject({ code: 'semantic', span: { start: { line: 4, column: 9 } } });
    expect(source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset)).toBe('missing');
  }
});

for (const [description, source, message] of [
  ['unknown version', 'flow 2; entry Main; workflow Main() { yield null; }', 'Unsupported Flow version'],
  ['trailing garbage', `${wrap('yield null;')} garbage`, 'Expected "workflow"'],
  ['missing yield', wrap('let value = 1;'), 'Every block must end'],
  ['empty parallel', wrap('parallel jobs {} yield jobs;'), 'at least two branches'],
  ['missing else', wrap('if selected (true) { yield 1; } yield selected;'), 'Expected "else"'],
  ['unbounded loop', wrap('for items (item in []) { yield item; } yield items;'), 'Expected "limit"'],
  ['loop bound overflow', wrap('while count (n = 0; n < 4) limit 10001 { yield n + 1; } yield count;'), 'integer from 1 to 10000'],
  ['zero timeout', wrap('task value = "tool"({}) timeout 0; yield value;'), 'integer from 1 to 86400000'],
  ['too many retries', wrap('task value = "tool"({}) retry 11; yield value;'), 'integer from 0 to 10'],
  ['duplicate policy', wrap('task value = "tool"({}) retry 1 retry 2; yield value;'), 'Duplicate retry'],
  ['backoff without retries', wrap('task value = "tool"({}) backoff 10; yield value;'), 'backoff requires retry'],
  ['duplicate object keys', wrap('yield {a: 1, "a": 2};'), 'Duplicate object key'],
  ['duplicate workflow', `${wrap('yield null;')} workflow Main() { yield null; }`, 'Duplicate workflow'],
  ['unknown entry', 'flow 1; entry Missing; workflow Main() { yield null; }', 'Unknown entry'],
  ['duplicate parameter', wrap('yield a;', 'a, a'), 'Duplicate or shadowed binding'],
  ['duplicate local', wrap('let a = 1; let a = 2; yield a;'), 'Duplicate or shadowed binding'],
  ['forward reference', wrap('let a = b; let b = 1; yield a;'), 'Unknown or unavailable binding'],
  ['local escapes sequence', wrap('sequence a { let hidden = 1; yield hidden; } yield hidden;'), 'Unknown or unavailable binding'],
  ['parallel cross-branch read', wrap('parallel p { branch a { let hidden = 1; yield hidden; } branch b { yield hidden; } } yield p;'), 'Unknown or unavailable binding'],
  ['duplicate branch', wrap('parallel p { branch a { yield 1; } branch a { yield 2; } } yield p;'), 'Duplicate branch'],
  ['loop item escapes', wrap('for items (item in []) limit 1 { yield item; } yield item;'), 'Unknown or unavailable binding'],
  ['while state escapes', wrap('while count (n = 0; n < 1) limit 1 { yield n + 1; } yield n;'), 'Unknown or unavailable binding'],
  ['catch binding escapes', wrap('try value { yield 1; } catch (err) { yield err; } yield err;'), 'Unknown or unavailable binding'],
  ['catch reads failed-body locals', wrap('try value { let hidden = 1; yield hidden; } catch (err) { yield hidden; } yield value;'), 'Unknown or unavailable binding'],
  ['unknown workflow call', wrap('call result = Missing({}); yield result;'), 'Unknown workflow'],
  ['wrong call arguments', `${wrap('call result = Child({wrong: 1}); yield result;')} workflow Child(value) { yield value; }`, 'must match its parameters'],
  ['recursive call', wrap('call result = Main({}); yield result;'), 'Recursive workflow calls'],
  ['indirect recursion', `${wrap('call r = Child({}); yield r;')} workflow Child() { call r = Main({}); yield r; }`, 'Recursive workflow calls'],
  ['non-object arguments', wrap('task result = "tool"([]); yield result;'), 'must be an object literal'],
  ['non-finite numbers', wrap('yield 1e999;'), 'Numbers must be finite'],
  ['function calls', wrap('yield eval("malicious");', 'eval'), 'Expected ";"'],
  ['assignment expressions', wrap('yield a = 2;', 'a'), 'Expected ";"'],
  ['unterminated string', wrap('yield "oops;'), 'double-quoted string'],
  ['string is not keyword', wrap('yield "true" "yield";'), 'Expected ";"'],
] as const) {
  test(`Flow rejects ${description}`, () => {
    expect(() => compileFlow(source)).toThrow(message);
  });
}

test('Flow accepts BOM, CRLF, comments, escaped strings and forward workflow declarations', () => {
  const plan = compileFlow('\uFEFF' + `${wrap('// comment\ncall result = Child({value: "quote: \\""}); yield result;')}
workflow Child(value) { yield value; }`.replace(/\n/g, '\r\n'));
  expect(plan.workflows).toHaveLength(2);
  expect(plan.workflows[0].body.steps[0]).toMatchObject({ kind: 'call', target: 'Child',
    policy: { retries: 0, backoffMs: 0, timeoutMs: 60000 } });
});

test('Flow rejects excessive source, tokens, steps, and recursive or left-associative expression depth', () => {
  expect(() => compileFlow(' '.repeat(MAX_FLOW_BYTES + 1))).toThrow('1 MiB');
  expect(() => compileFlow(wrap(`yield [${Array(11000).fill('0').join(',')}];`))).toThrow('too many tokens');
  expect(() => compileFlow(wrap(`${Array.from({ length: 401 }, (_, n) => `let v${n} = ${n};`).join('\n')} yield null;`))).toThrow('400 steps');
  expect(() => compileFlow(wrap(`yield ${'('.repeat(55)}0${')'.repeat(55)};`))).toThrow('48 levels');
  expect(() => compileFlow(wrap(`yield ${Array(55).fill('1').join('+')};`))).toThrow('48 levels');
  expect(() => compileFlow(wrap(`${'sequence a {'.repeat(55)}yield 0;${'} yield 0;'.repeat(55)}`))).toThrow('48 levels');
});

test('Flow accepts exact compiler and policy boundaries without unrolling loops', () => {
  const source = wrap('yield null;');
  expect(compileFlow(source + ' '.repeat(MAX_FLOW_BYTES - Buffer.byteLength(source))).entry).toBe('Main');
  const steps = Array.from({ length: 400 }, (_, n) => `let v${n} = ${n};`).join('\n');
  expect(compileFlow(wrap(`${steps} yield v399;`)).workflows[0].body.steps).toHaveLength(400);
  expect(() => literal(Array(48).fill('1').join('+'))).not.toThrow();
  const plan = compileFlow(wrap(`
    task result = "${'t'.repeat(200)}"({}) timeout 86400000 backoff 3600000 retry 10;
    for collected (item in []) limit 10000 { yield item; }
    while count (state = 0; state < 1) limit 10000 { yield state + 1; }
    yield {result: result, count: count, collected: collected};
  `));
  expect(plan.workflows[0].body.steps[0]).toMatchObject({
    policy: { retries: 10, backoffMs: 3600000, timeoutMs: 86400000 },
  });
  expect(plan.graphs[0].nodes.length).toBeLessThan(20);
  expect(() => compileFlow(wrap(`task result = "${'t'.repeat(201)}"({}); yield result;`))).toThrow('200 characters');
  expect(() => compileFlow(wrap(`let ${'x'.repeat(129)} = 1; yield null;`))).toThrow('128 ASCII');
});

test('Flow documentation example compiles as written', async () => {
  const documentation = await readFile(new URL('../docs/flow.md', import.meta.url), 'utf8');
  const example = /```flow\r?\n([\s\S]*?)```/.exec(documentation)![1];
  expect(compileFlow(example).entry).toBe('Research');
});

async function openFlow(page: Page, source: string, name = 'job.flow', mimeType = '') {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({ name, mimeType, buffer: Buffer.from(source) });
  const viewer = page.locator('flow-viewer');
  await expect(viewer).toBeVisible({ timeout: 15000 });
  await expect(fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true })).toBeVisible();
  return viewer;
}

for (const dark of [false, true]) {
  test(`Flow viewer diagrams, source, compiled plan and workflow navigation work in ${dark ? 'dark' : 'light'} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    const source = await readFile(fixtureUrl, 'utf8');
    let taskRequests = 0;
    await page.route('**/ai/**', route => { taskRequests++; return route.abort(); });
    const viewer = await openFlow(page, source);
    const toolbar = fileToolbar(page);
    await expect(viewer.locator('svg')).toBeVisible({ timeout: 15000 });
    await expectFlushToolbar(page, toolbar);
    await expect(page.locator('file-viewer').first().getByRole('toolbar')).toHaveCount(1);
    const workflows = toolbar.getByRole('combobox', { name: 'Workflow', exact: true });
    await expect(workflows).toHaveValue('Research');
    await expect(viewer.locator('svg text').filter({ hasText: /^parallel checks$/ })).toBeVisible();
    await workflows.selectOption('Summarize');
    await expect(viewer.locator('svg text').filter({ hasText: /^task summary: ai.summarize$/ })).toBeVisible();
    await expect(viewer.locator('svg text').filter({ hasText: /^parallel checks$/ })).toHaveCount(0);
    const mode = toolbar.getByRole('combobox', { name: 'View mode', exact: true });
    await mode.selectOption('source');
    expect(await viewer.locator('.source').textContent()).toBe(source);
    await mode.selectOption('plan');
    const plan = JSON.parse((await viewer.locator('.plan').textContent())!);
    expect(plan).toEqual(compileFlow(source));
    await mode.selectOption('diagram');
    await page.setViewportSize({ width: 375, height: 812 });
    await expectFlushToolbar(page, toolbar);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    expect(taskRequests).toBe(0);
    await expect(toolbar.getByRole('button', { name: /^(Run|Execute)$/ })).toHaveCount(0);
  });
}

test('Flow MIME routing and hostile labels stay inert in diagrams and source', async ({ page }) => {
  const target = '"]; x [URL="javascript:alert(1)", label="<script>window.flowRan=true</script>"]; //';
  const source = wrap(`task value = ${JSON.stringify(target)}({text: "<img src=x onerror=alert(1)>"}); yield value;`);
  const viewer = await openFlow(page, source, 'workflow', 'application/vnd.webexplorer.flow');
  await expect(viewer.locator('svg')).toBeVisible({ timeout: 15000 });
  await expect(viewer.locator('svg script, svg a, svg image, svg foreignObject')).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, 'flowRan'))).toBeUndefined();
  await fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).selectOption('source');
  expect(await viewer.locator('.source').textContent()).toBe(source);
  await expect(viewer.locator('img, script')).toHaveCount(0);
  const dot = flowDiagramDot(compileFlow(source).graphs[0]);
  expect(dot).toContain('\\"');
});

test('Flow syntax errors retain inspectable source and invalid edits cannot be downloaded', async ({ page }) => {
  const original = wrap('yield missing;');
  const viewer = await openFlow(page, original);
  await expect(viewer.getByRole('alert')).toContainText('Unknown or unavailable binding "missing"');
  const toolbar = fileToolbar(page);
  await toolbar.getByRole('combobox', { name: 'View mode', exact: true }).selectOption('source');
  expect(await viewer.locator('.source').textContent()).toBe(original);
  const session = page.locator('file-viewer > source-editor').first();
  await enterEditing(session, 'source');
  const editor = session.getByRole('textbox', { name: 'Source editor', exact: true });
  await editor.fill(wrap('yield nope;'));
  let downloads = 0;
  page.on('download', () => downloads++);
  await toolbar.getByRole('button', { name: 'Save As', exact: true }).click();
  await expect(session.getByRole('alert')).toContainText('Unknown or unavailable binding "nope"');
  expect(downloads).toBe(0);
  const fixed = wrap('yield {ok: true};');
  await editor.fill(fixed);
  const pending = page.waitForEvent('download');
  await toolbar.getByRole('button', { name: 'Save As', exact: true }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe('job.flow');
  expect(await readFile((await download.path())!, 'utf8')).toBe(fixed);
  await leaveEditing(session);
  await expect(viewer.getByRole('alert')).toHaveCount(0);
  await toolbar.getByRole('combobox', { name: 'View mode', exact: true }).selectOption('diagram');
  await expect(viewer.locator('svg')).toBeVisible();
  expect(await session.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(original);
});

test('Flow viewer rejects oversized or invalid UTF-8 input explicitly', async ({ page }) => {
  await openFlow(page, ' '.repeat(MAX_FLOW_BYTES + 1));
  await expect(page.locator('flow-viewer').getByRole('alert')).toContainText('1 MiB');
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({
    name: 'invalid.flow', mimeType: '', buffer: Buffer.from([0xff, 0xfe, 0xff]),
  });
  await expect(page.locator('flow-viewer').getByRole('alert')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('flow-viewer svg')).toHaveCount(0);
});

test('Flow reconnect and stale reads do not replace the current workflow', async ({ page }) => {
  const viewer = await openFlow(page, wrap('yield 1;'));
  await expect(viewer.locator('svg')).toBeVisible({ timeout: 15000 });
  await viewer.evaluate(element => {
    const target = element as HTMLElement & { file: File };
    const read = target.file.arrayBuffer.bind(target.file);
    target.file.arrayBuffer = () => new Promise(resolve => {
      document.addEventListener('finish-flow-read', () => { void read().then(resolve); }, { once: true });
    });
    const parent = target.parentNode!;
    target.remove();
    parent.appendChild(target);
  });
  const replacement = 'flow 1; entry New; workflow New() { yield 2; }';
  await viewer.evaluate((element, source) => {
    (element as HTMLElement & { file: File }).file = new File([source], 'new.flow');
  }, replacement);
  await expect(viewer.locator('svg text').filter({ hasText: /^New$/ })).toBeVisible();
  await viewer.evaluate(() => document.dispatchEvent(new Event('finish-flow-read')));
  await fileToolbar(page).getByRole('combobox', { name: 'View mode', exact: true }).selectOption('source');
  await expect(viewer.locator('.source')).toHaveText(replacement);
});
