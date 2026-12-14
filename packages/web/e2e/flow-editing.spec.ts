import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { compileFlow } from '../src/common/flow';
import {
  flowEditorModel, flowNodeFields, flowStepKinds, insertFlowBranch, insertFlowStep,
  moveFlowBranch, moveFlowStep, removeFlowBranch, removeFlowStep, renameFlowStep, updateFlowNode,
  type FlowEditorModel,
} from '../src/common/flow-editing';
import { enterEditing, expectFlushToolbar, expectPanelBoundary, expectPanelSpacing, fileToolbar, leaveEditing } from './editing-helpers';

const wrap = (body: string) => `flow 1;\nentry Main;\nworkflow Main() {\n  ${body}\n}`;
const fixtureUrl = new URL('./fixtures/test.flow', import.meta.url);
function step(model: FlowEditorModel, id = 'step:w1.1') {
  const node = model.nodes.get(id);
  if (!node || node.kind !== 'step') throw new Error(`Missing step ${id}`);
  return node;
}
function block(model: FlowEditorModel, id = 'block:w1') {
  const node = model.nodes.get(id);
  if (!node || node.kind !== 'block') throw new Error(`Missing block ${id}`);
  return node;
}

test('visual Flow nodes map every diagram node to an editable step or block', async () => {
  const model = flowEditorModel(await readFile(fixtureUrl, 'utf8'));
  for (const graph of model.plan.graphs) for (const node of graph.nodes) {
    expect(model.nodes.has(model.graphNodes.get(node.id)!)).toBe(true);
  }
});

test('visual binding rename updates lexical uses, not property names, strings, comments or unrelated workflows', () => {
  const source = `${wrap('// a comment\n  let a = 1;\n  sequence nested { yield a; }\n  yield {a: a, text: "a", nested: nested};')}
workflow Other() { let a = 2; yield a; }`.replace(/\n/g, '\r\n');
  const model = flowEditorModel(source);
  const result = renameFlowStep(source, model, step(model), 'renamed');
  expect(result).toContain('// a comment\r\n');
  expect(result).toContain('let renamed = 1;');
  expect(result).toContain('sequence nested { yield renamed; }');
  expect(result).toContain('yield {a: renamed, text: "a", nested: nested};');
  expect(result).toContain('workflow Other() { let a = 2; yield a; }');
  expect(() => renameFlowStep(source, model, step(model), 'nested')).toThrow('Duplicate');
  expect(() => renameFlowStep(source, model, step(model), 'yield')).toThrow('non-reserved');
});

test('binding renames keep identically named locals in parallel branches independent', () => {
  const source = wrap(`parallel jobs {
    branch one { let value = 1; yield value; }
    branch two { let value = 2; yield value; }
  } yield jobs;`);
  const model = flowEditorModel(source);
  const changed = renameFlowStep(source, model, step(model, 'step:w1.1.b1.1'), 'renamed');
  expect(changed).toContain('branch one { let renamed = 1; yield renamed; }');
  expect(changed).toContain('branch two { let value = 2; yield value; }');
});

test('node property changes preserve unrelated source bytes and validate tool policies', () => {
  const source = wrap('// before\n  task result = "tool"({value: 1}); // after\n  yield result;');
  const model = flowEditorModel(source), node = step(model);
  expect(updateFlowNode(source, node, flowNodeFields(source, node))).toBe(source);
  const result = updateFlowNode(source, node, { ...flowNodeFields(source, node), target: 'ai.new',
    arguments: '{value: 2}', retries: '2', backoffMs: '250', timeoutMs: '1000' });
  const current = compileFlow(result).workflows[0].body.steps[0];
  expect(current).toMatchObject({ target: 'ai.new', policy: { retries: 2, backoffMs: 250, timeoutMs: 1000 } });
  expect(result.slice(0, node.step.span.start.offset)).toBe(source.slice(0, node.step.span.start.offset));
  expect(result.endsWith(source.slice(node.step.span.end.offset))).toBe(true);
  expect(() => updateFlowNode(source, node, { ...flowNodeFields(source, node), timeoutMs: '0' })).toThrow('integer from 1');
  expect(() => updateFlowNode(source, node, { ...flowNodeFields(source, node), arguments: '{}); task injected = "tool"({}); yield null; }' })).toThrow();
});

for (const kind of flowStepKinds) {
  test(`visual insertion and removal support ${kind} without rewriting existing blocks`, () => {
    const source = wrap('// yield in a comment must not become an insertion point\n  yield null;')
      + '\nworkflow Helper(input) { yield input; }';
    const model = flowEditorModel(source);
    const inserted = insertFlowStep(source, model, block(model), kind);
    const updated = flowEditorModel(inserted);
    expect(updated.plan.workflows[0].body.steps[0].kind).toBe(kind);
    expect(inserted).toContain('// yield in a comment must not become an insertion point');
    expect(inserted.endsWith('workflow Helper(input) { yield input; }')).toBe(true);
    expect(compileFlow(removeFlowStep(inserted, step(updated))).workflows[0].body.steps).toHaveLength(0);
  });
}

test('visual calls select a non-recursive helper rather than creating a cycle', () => {
  const source = `${wrap('yield null;')}
workflow Back() { call result = Main({}); yield result; }
workflow Safe(value) { yield value; }`;
  const model = flowEditorModel(source);
  expect(compileFlow(insertFlowStep(source, model, block(model), 'call')).workflows[0].body.steps[0]).toMatchObject({ target: 'Safe' });
  const single = wrap('yield null;'), singleModel = flowEditorModel(single);
  expect(() => insertFlowStep(single, singleModel, block(singleModel), 'call')).toThrow('helper workflow');
});

test('palette insertion positions preserve source and scope within the target block', () => {
  const source = wrap('// preserved\n  let first = 1;\n  sequence nested { let inside = first; yield inside; }\n  yield first;')
    .replace(/\n/g, '\r\n');
  const model = flowEditorModel(source);
  const before = insertFlowStep(source, model, block(model), 'task', 0);
  expect(compileFlow(before).workflows[0].body.steps.map(step => step.kind)).toEqual(['task', 'let', 'sequence']);
  expect(before).toContain('// preserved\r\n');
  expect(before).toContain('let first = 1;\r\n  sequence nested');
  const nested = block(model, 'block:w1.2');
  const changed = insertFlowStep(source, model, nested, 'if', 0);
  const plan = compileFlow(changed);
  const sequence = plan.workflows[0].body.steps[1];
  expect(sequence.kind === 'sequence' && sequence.body.steps.map(step => step.kind)).toEqual(['if', 'let']);
  expect(changed.slice(0, nested.block.span.start.offset)).toBe(source.slice(0, nested.block.span.start.offset));
  for (const index of [-1, 0.5, 3]) expect(() => insertFlowStep(source, model, block(model), 'let', index)).toThrow('insertion position');
});

test('step reorder/delete reject broken dependencies and retain comments between independent steps', () => {
  const source = wrap('let first = 1; // keep\n  let second = 2;\n  yield first + second;');
  const model = flowEditorModel(source);
  const moved = moveFlowStep(source, step(model, 'step:w1.2'), -1);
  expect(compileFlow(moved).workflows[0].body.steps.map(step => step.name)).toEqual(['second', 'first']);
  expect(moved).toContain('// keep');
  expect(() => removeFlowStep(source, step(model))).toThrow('Unknown or unavailable');
  const dependent = wrap('let first = 1; let second = first; yield second;');
  expect(() => moveFlowStep(dependent, step(flowEditorModel(dependent), 'step:w1.2'), -1)).toThrow('Unknown or unavailable');
});

test('parallel branches can be added, removed and reordered without deleting the two required branches', () => {
  const source = wrap('parallel jobs { branch one { yield 1; } branch two { yield 2; } } yield jobs;');
  let model = flowEditorModel(source);
  expect(() => removeFlowBranch(source, step(model), 0)).toThrow('at least two branches');
  const added = insertFlowBranch(source, step(model));
  model = flowEditorModel(added);
  expect(step(model).step).toMatchObject({ branches: [{ name: 'one' }, { name: 'two' }, { name: 'branch1' }] });
  const moved = moveFlowBranch(added, step(model), 2, -1);
  model = flowEditorModel(moved);
  expect(step(model).step).toMatchObject({ branches: [{ name: 'one' }, { name: 'branch1' }, { name: 'two' }] });
  expect(step(flowEditorModel(removeFlowBranch(moved, step(model), 1))).step).toMatchObject({ branches: [{ name: 'one' }, { name: 'two' }] });
});

test('loop and yield edits preserve child bodies and reject source injection', () => {
  const source = wrap('while count (state = 0; state < 2) limit 5 { // keep\n    yield state + 1;\n  }\n  yield count;');
  const model = flowEditorModel(source), node = step(model);
  const changed = updateFlowNode(source, node, { initial: '1', condition: 'state < 4', limit: '7' });
  expect(compileFlow(changed).workflows[0].body.steps[0]).toMatchObject({ initial: { value: 1 }, limit: 7 });
  expect(changed).toContain('{ // keep\n    yield state + 1;\n  }');
  expect(() => updateFlowNode(source, node, { initial: '0; true) limit 2 {yield 1;} yield null; }', condition: 'true', limit: '7' })).toThrow();
  const root = block(flowEditorModel(changed));
  const result = updateFlowNode(changed, root, { result: '{count: count}' });
  expect(compileFlow(result).workflows[0].body.result).toMatchObject({ kind: 'object' });
});

async function openEditor(page: Page, source: string) {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({ name: 'job.flow', mimeType: '', buffer: Buffer.from(source) });
  const session = page.locator('file-viewer > source-editor').first();
  await enterEditing(session);
  const modes = fileToolbar(page).getByRole('combobox', { name: 'Editing mode', exact: true });
  await expect(modes.locator('option')).toHaveText(['Edit source', 'Visual editor']);
  await expect(modes).toHaveValue('flow');
  const editor = session.locator('flow-editor');
  await expect(editor).toBeVisible();
  await expect(editor.locator('svg')).toBeVisible({ timeout: 15000 });
  return { session, editor, modes, toolbar: fileToolbar(page) };
}

async function selectNode(editor: Locator, id: string) {
  await editor.getByRole('combobox', { name: 'Node', exact: true }).selectOption(id);
}

async function dragNode(page: Page, source: Locator, target: Locator) {
  await source.scrollIntoViewIfNeeded();
  const from = (await source.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  await page.mouse.up();
}

test('Flow side panes and collapsed rails stay below resizing chrome with independent scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  const { editor, session, toolbar } = await openEditor(page, wrap(
    'task result = "tool"({});\n'
    + Array.from({ length: 30 }, (_, index) => `let value${index} = ${index};`).join('\n')
    + '\nyield result;',
  ));
  await selectNode(editor, 'step:w1.1');
  const palette = editor.getByRole('complementary', { name: 'Node types', exact: true });
  const properties = editor.getByRole('complementary', { name: 'Node properties', exact: true });
  const expectPinned = (panel: Locator) => expectPanelSpacing(panel, toolbar);
  await expectPinned(palette);
  await expectPinned(properties);
  await page.evaluate(() => window.scrollTo(0, 400));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  await expectPinned(palette);
  await expectPinned(properties);
  const oldHeight = (await toolbar.boundingBox())!.height;
  await session.evaluate(element => (element as HTMLElement).style.setProperty('--ui-toolbar-padding', '16px 12px'));
  await page.locator('viewer-page page-header').evaluate(element => { (element as HTMLElement).style.paddingBlock = '12px'; });
  await expect.poll(async () => (await toolbar.boundingBox())!.height).toBeGreaterThan(oldHeight + 10);
  await expectPinned(palette);
  await expectPinned(properties);
  const scrollY = await page.evaluate(() => window.scrollY);
  await palette.hover();
  await page.mouse.wheel(0, 180);
  await expect.poll(() => palette.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
  await palette.evaluate(element => { element.scrollTop = 0; });
  await palette.getByRole('button', { name: 'Collapse node types', exact: true }).click();
  await properties.getByRole('button', { name: 'Close panel', exact: true }).click();
  await expectPinned(editor.locator('.palette.pane-rail'));
  await expectPinned(editor.locator('.inspector.pane-rail'));
  await editor.getByRole('button', { name: 'Expand node types', exact: true }).click();
  await editor.getByRole('button', { name: 'Expand node properties', exact: true }).click();
  await expectPinned(palette);
  await expectPinned(properties);
  await expect(toolbar.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

test('Flow opens visually with a left palette, center canvas, and right selected-node properties', async ({ page }) => {
  const { editor, session, modes, toolbar } = await openEditor(page, wrap('yield null;'));
  const palette = editor.getByRole('complementary', { name: 'Node types', exact: true });
  const canvas = editor.getByRole('region', { name: 'Workflow canvas', exact: true });
  const properties = editor.getByRole('complementary', { name: 'Node properties', exact: true });
  await expect(palette.locator('.palette-items').getByRole('button')).toHaveText([...flowStepKinds]);
  await expect(palette.getByRole('button', { name: 'call', exact: true })).toBeDisabled();
  await expect(session.getByRole('textbox', { name: 'Source editor', exact: true })).toBeHidden();
  const [left, center, right] = await Promise.all([palette.boundingBox(), canvas.boundingBox(), properties.boundingBox()]);
  expect(left!.x + left!.width).toBeLessThanOrEqual(center!.x + 1);
  expect(center!.x + center!.width).toBeLessThanOrEqual(right!.x + 1);
  await palette.getByRole('button', { name: 'let', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(properties.getByRole('textbox', { name: 'Binding name', exact: true })).toHaveValue('value1');
  await expect(properties.getByRole('textbox', { name: 'Value expression', exact: true })).toHaveValue('null');
  await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(editor.getByRole('combobox', { name: 'Node', exact: true }).locator('option[value="step:w1.1"]')).toHaveCount(0);
  await modes.selectOption('source');
  await expect(session.getByRole('textbox', { name: 'Source editor', exact: true })).toBeVisible();
});

test('dragging palette nodes into an empty workflow and nested branches shares source and undo', async ({ page }) => {
  const original = wrap('// keep\n  yield null;');
  const { editor, toolbar, modes, session } = await openEditor(page, original);
  const palette = editor.getByRole('complementary', { name: 'Node types', exact: true });
  const canvas = editor.getByRole('region', { name: 'Workflow canvas', exact: true });
  await dragNode(page, palette.getByRole('button', { name: 'parallel', exact: true }), canvas);
  await expect(editor.getByRole('button', { name: 'Edit parallel parallel1', exact: true })).toBeVisible();
  const branch = editor.getByRole('button', { name: 'Edit branch first', exact: true });
  await dragNode(page, palette.getByRole('button', { name: 'task', exact: true }), branch);
  await expect(editor.getByRole('textbox', { name: 'Tool identifier', exact: true })).toHaveValue('ai.task');
  await expect(editor.getByRole('combobox', { name: 'Node', exact: true })).toHaveValue('step:w1.1.b1.1');
  await expect(editor.getByRole('button', { name: 'Edit task task1', exact: true })).toBeVisible();
  await dragNode(page, palette.getByRole('button', { name: 'let', exact: true }),
    editor.getByRole('button', { name: 'Edit task task1', exact: true }));
  await expect(editor.getByRole('textbox', { name: 'Binding name', exact: true })).toHaveValue('value1');
  await modes.selectOption('source');
  const source = await session.getByRole('textbox', { name: 'Source editor', exact: true }).innerText();
  const root = compileFlow(source).workflows[0].body;
  expect(root.steps).toHaveLength(1);
  const parallel = root.steps[0];
  expect(parallel.kind === 'parallel' && parallel.branches[0].body.steps.map(step => step.kind)).toEqual(['let', 'task']);
  expect(parallel.kind === 'parallel' && parallel.branches[1].body.steps).toEqual([]);
  expect(source).toContain('// keep');
  for (let count = 0; count < 3; count++) await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(session.getByRole('textbox', { name: 'Source editor', exact: true })).toHaveText(original, { useInnerText: true });
  expect(await session.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(original);
});

test('the node palette enables calls only when a non-recursive helper is available and ignores external drops', async ({ page }) => {
  const original = `${wrap('yield null;')}\nworkflow Helper(input) { yield input; }`;
  const { editor, modes, session } = await openEditor(page, original);
  const palette = editor.getByRole('complementary', { name: 'Node types', exact: true });
  const call = palette.getByRole('button', { name: 'call', exact: true });
  await expect(call).toBeEnabled();
  const canvas = editor.getByRole('region', { name: 'Workflow canvas', exact: true });
  await canvas.evaluate(element => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('application/x-webexplorer-flow-node', 'task');
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }));
  });
  await dragNode(page, call, canvas);
  await expect(editor.getByRole('textbox', { name: 'Workflow', exact: true })).toHaveValue('Helper');
  await modes.selectOption('source');
  const source = await session.getByRole('textbox', { name: 'Source editor', exact: true }).innerText();
  expect(compileFlow(source).workflows[0].body.steps).toMatchObject([{ kind: 'call', target: 'Helper' }]);
});

test('Flow visual properties and CodeMirror share one draft, history, validation and Save As', async ({ page }) => {
  const original = wrap('// keep\n  task result = "tool"({value: 1});\n  yield result;');
  const { session, editor, modes, toolbar } = await openEditor(page, original);
  await expect(session.getByRole('toolbar')).toHaveCount(1);
  await editor.getByRole('button', { name: 'Edit task result', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Tool identifier', exact: true }).fill('ai.edited');
  await editor.getByRole('textbox', { name: 'Arguments', exact: true }).fill('{value: 2}');
  await editor.getByRole('button', { name: 'Apply node', exact: true }).click();
  await expect(toolbar.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await modes.selectOption('source');
  const sourceInput = session.getByRole('textbox', { name: 'Source editor', exact: true });
  await expect(sourceInput).toContainText('ai.edited');
  await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
  expect(await sourceInput.textContent()).toContain('task result = "tool"({value: 1});');
  await toolbar.getByRole('button', { name: 'Redo', exact: true }).click();
  await modes.selectOption('flow');
  await selectNode(editor, 'step:w1.1');
  await expect(editor.getByRole('textbox', { name: 'Tool identifier', exact: true })).toHaveValue('ai.edited');
  await editor.getByRole('textbox', { name: 'Binding name', exact: true }).fill('renamed');
  await editor.getByRole('button', { name: 'Rename binding', exact: true }).click();
  await expect(editor.getByRole('combobox', { name: 'Node', exact: true })).toHaveValue('step:w1.1');
  const pending = page.waitForEvent('download');
  await toolbar.getByRole('button', { name: 'Save As', exact: true }).click();
  const download = await pending;
  const saved = await readFile((await download.path())!, 'utf8');
  expect(saved).toContain('// keep');
  expect(saved).toContain('yield renamed;');
  expect(compileFlow(saved).workflows[0].body.steps[0]).toMatchObject({ name: 'renamed', target: 'ai.edited' });
  expect(await session.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(original);
  await leaveEditing(session);
  await expect(page.locator('flow-viewer svg text').filter({ hasText: /^task renamed: ai.edited$/ })).toBeVisible();
});

test('Flow structural edits redraw nodes and synchronize nested blocks, branches and shared undo', async ({ page }) => {
  const { editor, toolbar } = await openEditor(page, wrap('yield null;'));
  await editor.getByRole('combobox', { name: 'New step type', exact: true }).selectOption('parallel');
  await editor.getByRole('button', { name: 'Add step', exact: true }).click();
  await expect(editor.getByRole('combobox', { name: 'Node', exact: true })).toHaveValue('step:w1.1');
  await expect(editor.getByRole('button', { name: 'Edit parallel parallel1', exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'Add branch', exact: true }).click();
  const newBranch = editor.getByRole('group', { name: 'branch1', exact: true });
  await expect(newBranch).toBeVisible();
  await newBranch.getByRole('button', { name: 'Move up', exact: true }).click();
  await expect(editor.getByRole('combobox', { name: 'Node', exact: true }).locator('option').filter({ hasText: /^branch / })).toHaveText([
    'branch first', 'branch branch1', 'branch second',
  ]);
  await newBranch.getByRole('button', { name: 'Remove branch', exact: true }).click();
  await expect(newBranch).toHaveCount(0);
  await editor.getByRole('button', { name: 'branch first', exact: true }).click();
  await editor.getByRole('combobox', { name: 'New step type', exact: true }).selectOption('let');
  await editor.getByRole('button', { name: 'Add step', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Value expression', exact: true }).fill('42');
  await editor.getByRole('button', { name: 'Apply node', exact: true }).click();
  await editor.getByRole('button', { name: 'Parent block', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Yield expression', exact: true }).fill('value1');
  await editor.getByRole('button', { name: 'Apply node', exact: true }).click();
  await selectNode(editor, 'step:w1.1.b1.1');
  await editor.getByRole('button', { name: 'Remove step', exact: true }).click();
  await expect(editor.getByRole('alert')).toContainText('Unknown or unavailable binding');
  await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
  await selectNode(editor, 'step:w1.1.b1.1');
  await editor.getByRole('button', { name: 'Remove step', exact: true }).click();
  await expect(editor.getByRole('alert')).toHaveCount(0);
  await expect(editor.getByRole('combobox', { name: 'Node', exact: true }).locator('option[value="step:w1.1.b1.1"]')).toHaveCount(0);
});

test('Flow invalid source remains editable and visual input validation never corrupts the draft', async ({ page }) => {
  const { session, editor, modes, toolbar } = await openEditor(page, wrap('let a = 1; yield a;'));
  await modes.selectOption('source');
  const sourceInput = session.getByRole('textbox', { name: 'Source editor', exact: true });
  await sourceInput.fill(wrap('yield missing;'));
  await modes.selectOption('flow');
  await expect(editor.getByRole('alert')).toContainText('Unknown or unavailable binding');
  await expect(editor.locator('svg')).toHaveCount(0);
  await modes.selectOption('source');
  await expect(sourceInput).toContainText('missing');
  await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
  await modes.selectOption('flow');
  await expect(editor.locator('svg')).toBeVisible();
  await selectNode(editor, 'step:w1.1');
  await editor.getByRole('textbox', { name: 'Value expression', exact: true }).fill('missing');
  await editor.getByRole('button', { name: 'Apply node', exact: true }).click();
  await expect(editor.getByRole('alert')).toContainText('Unknown or unavailable binding');
  await modes.selectOption('source');
  await expect(sourceInput).toContainText('let a = 1;');
});

test('Flow visual forms edit conditional, for/while, call, task policies and catch yield in the complete fixture', async ({ page }) => {
  const { editor, toolbar } = await openEditor(page, await readFile(fixtureUrl, 'utf8'));
  await selectNode(editor, 'step:w2.3');
  await editor.getByRole('textbox', { name: 'Condition', exact: true }).fill('checks.safety.approved != false');
  await editor.getByRole('button', { name: 'Apply node', exact: true }).click();
  await selectNode(editor, 'step:w2.3.then.1');
  await editor.getByRole('textbox', { name: 'Items expression', exact: true }).fill('[topic]');
  await editor.getByRole('textbox', { name: 'Iteration limit', exact: true }).fill('7');
  await editor.getByRole('button', { name: 'Apply node', exact: true }).click();
  await selectNode(editor, 'step:w2.4');
  await editor.getByRole('textbox', { name: 'Initial state', exact: true }).fill('{ready: true}');
  await editor.getByRole('textbox', { name: 'Iteration limit', exact: true }).fill('9');
  await editor.getByRole('button', { name: 'Apply node', exact: true }).click();
  await selectNode(editor, 'step:w2.2.b1.1');
  await editor.getByRole('textbox', { name: 'Arguments', exact: true }).fill('{text: topic}');
  await editor.getByRole('button', { name: 'Apply node', exact: true }).click();
  await selectNode(editor, 'block:w2.5.catch');
  await editor.getByRole('textbox', { name: 'Yield expression', exact: true }).fill('{ok: false, value: notify, message: error.message}');
  await editor.getByRole('button', { name: 'Apply node', exact: true }).click();
  await editor.getByRole('combobox', { name: 'Workflow', exact: true }).selectOption('0');
  await selectNode(editor, 'step:w1.1');
  await editor.getByRole('textbox', { name: 'Retries', exact: true }).fill('2');
  await editor.getByRole('textbox', { name: 'Backoff (ms)', exact: true }).fill('500');
  await editor.getByRole('textbox', { name: 'Timeout (ms)', exact: true }).fill('1000');
  await editor.getByRole('button', { name: 'Apply node', exact: true }).click();
  const pending = page.waitForEvent('download');
  await editor.getByRole('textbox', { name: 'Tool identifier', exact: true }).press('ControlOrMeta+s');
  const download = await pending;
  const plan = compileFlow(await readFile((await download.path())!, 'utf8'));
  expect(plan.workflows[0].body.steps[0]).toMatchObject({ policy: { retries: 2, backoffMs: 500, timeoutMs: 1000 } });
  expect(plan.workflows[1].body.steps[2]).toMatchObject({ condition: { operator: '!=' },
    then: { steps: [{ limit: 7, iterable: { kind: 'array' } }] } });
  expect(plan.workflows[1].body.steps[3]).toMatchObject({ initial: { kind: 'object' }, limit: 9 });
  await expect(toolbar.getByRole('button', { name: 'Save As', exact: true })).toBeDisabled();
});

test('Flow visual step reorder keeps selection and accepts only valid sibling order', async ({ page }) => {
  const { editor, modes, session } = await openEditor(page, wrap('let first = 1; let second = 2; yield first + second;'));
  await selectNode(editor, 'step:w1.2');
  await editor.getByRole('button', { name: 'Move up', exact: true }).click();
  await expect(editor.getByRole('combobox', { name: 'Node', exact: true })).toHaveValue('step:w1.1');
  await expect(editor.getByRole('textbox', { name: 'Binding name', exact: true })).toHaveValue('second');
  await editor.getByRole('button', { name: 'Move down', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: 'Binding name', exact: true })).toHaveValue('second');
  await modes.selectOption('source');
  await expect(session.getByRole('textbox', { name: 'Source editor', exact: true })).toContainText('let first = 1; let second = 2;');
});

test('Flow visual edits retain BOM, CRLF and non-ASCII source, and undo restores original bytes', async ({ page }) => {
  const original = '\uFEFF' + wrap('// 中文 comment\n  let a = "中";\n  yield a;').replace(/\n/g, '\r\n');
  const { session, editor, toolbar } = await openEditor(page, original);
  await selectNode(editor, 'step:w1.1');
  await editor.getByRole('textbox', { name: 'Value expression', exact: true }).fill('"文"');
  await editor.getByRole('button', { name: 'Apply node', exact: true }).click();
  const pending = page.waitForEvent('download');
  await toolbar.getByRole('button', { name: 'Save As', exact: true }).click();
  const download = await pending;
  const saved = await readFile((await download.path())!);
  expect(saved).toEqual(Buffer.from(original.replace('"中"', '"文"')));
  await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: 'Value expression', exact: true })).toHaveValue('"中"');
  expect(await session.evaluate(element => (element as HTMLElement & { file: File }).file.text())).toBe(original.slice(1));
});

for (const dark of [false, true]) {
  test(`Flow panes collapse independently and preserve selection and property inputs in ${dark ? 'dark' : 'light'} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    const { editor, toolbar } = await openEditor(page, wrap('task result = "tool"({}); yield result;'));
    const palette = editor.getByRole('complementary', { name: 'Node types', exact: true });
    const properties = editor.getByRole('complementary', { name: 'Node properties', exact: true });
    const canvas = editor.getByRole('region', { name: 'Workflow canvas', exact: true });
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 812 });
      await selectNode(editor, 'step:w1.1');
      await expectPanelBoundary(palette, dark);
      await expectPanelBoundary(properties, dark);
      await properties.getByRole('textbox', { name: 'Tool identifier', exact: true }).fill('unapplied');
      const originalWidth = await canvas.evaluate(element => element.getBoundingClientRect().width);
      const collapsePalette = palette.getByRole('button', { name: 'Collapse node types', exact: true });
      await collapsePalette.focus();
      await collapsePalette.press('Enter');
      await expect(palette).toBeHidden();
      await expect(properties).toBeVisible();
      const expandPalette = editor.getByRole('button', { name: 'Expand node types', exact: true });
      await expect(expandPalette).toBeFocused();
      await expect(expandPalette).toHaveAttribute('aria-expanded', 'false');
      await properties.getByRole('button', { name: 'Close panel', exact: true }).click();
      await expect(properties).toBeHidden();
      await expect(palette).toBeHidden();
      await expect(canvas).toBeVisible();
      if (width > 960) {
        expect(await canvas.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(originalWidth + 400);
      }
      const expandProperties = editor.getByRole('button', { name: 'Expand node properties', exact: true });
      for (const rail of [editor.locator('.palette.pane-rail'), editor.locator('.inspector.pane-rail')]) {
        await expectPanelBoundary(rail, dark);
        expect(await rail.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      }
      await expandProperties.focus();
      await expandProperties.press('Enter');
      await expect(properties).toBeVisible();
      await expect(palette).toBeHidden();
      await expect(properties.getByRole('button', { name: 'Close panel', exact: true })).toBeFocused();
      await expect(properties.getByRole('textbox', { name: 'Tool identifier', exact: true })).toHaveValue('unapplied');
      await expect(properties.getByRole('combobox', { name: 'Node', exact: true })).toHaveValue('step:w1.1');
      await expandPalette.focus();
      await expandPalette.press('Space');
      await expect(palette).toBeVisible();
      await expect(properties).toBeVisible();
      await expect(collapsePalette).toBeFocused();
      await expect(collapsePalette).toHaveAttribute('aria-expanded', 'true');
      await palette.getByRole('button', { name: 'task', exact: true }).focus();
      await page.keyboard.press('Escape');
      await expect(palette).toBeHidden();
      await expect(expandPalette).toBeFocused();
      await expandPalette.click();
      await expect(toolbar.getByRole('button', { name: 'Undo', exact: true, includeHidden: true })).toBeDisabled();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  });

  test(`Flow visual nodes support keyboard, side-panel focus and narrow ${dark ? 'dark' : 'light'} layout`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    const { editor, toolbar } = await openEditor(page, wrap('task result = "tool"({}); yield result;'));
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 812 });
      await expectFlushToolbar(page, toolbar);
      const task = editor.getByRole('button', { name: 'Edit task result', exact: true });
      await task.focus();
      await task.press('Enter');
      await expect(editor.getByRole('complementary', { name: 'Node properties', exact: true })).toBeVisible();
      await expect(editor.getByRole('textbox', { name: 'Tool identifier', exact: true })).toBeFocused();
      const { panel, palette, diagram } = await editor.evaluate(element => ({
        panel: element.shadowRoot!.querySelector('.inspector')!.getBoundingClientRect().toJSON(),
        palette: element.shadowRoot!.querySelector('.palette')!.getBoundingClientRect().toJSON(),
        diagram: element.shadowRoot!.querySelector('.diagram')!.getBoundingClientRect().toJSON(),
      }));
      await expect(editor.getByRole('complementary', { name: 'Node types', exact: true })).toHaveCSS('position', width > 960 ? 'sticky' : 'static');
      await expect(editor.getByRole('complementary', { name: 'Node properties', exact: true })).toHaveCSS('position', width > 960 ? 'sticky' : 'static');
      if (width > 960) {
        expect(palette.x + palette.width).toBeLessThanOrEqual(diagram.x + 1);
        expect(diagram.x + diagram.width).toBeLessThanOrEqual(panel.x + 1);
      } else {
        expect(palette.y + palette.height).toBeLessThanOrEqual(diagram.y + 1);
        expect(diagram.y + diagram.height).toBeLessThanOrEqual(panel.y + 1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.keyboard.press('Escape');
      await expect(editor.getByRole('complementary', { name: 'Node properties', exact: true })).toHaveCount(0);
      await expect(editor.getByRole('complementary', { name: 'Node types', exact: true })).toBeVisible();
      await expect(task).toBeFocused();
      await expect(task).toHaveAttribute('aria-pressed', 'false');
    }
  });
}

test('Flow visual reconnect preserves draft/history, and Discard on Exit restores original read view', async ({ page }) => {
  const { session, editor, toolbar } = await openEditor(page, wrap('let a = 1; yield a;'));
  await selectNode(editor, 'step:w1.1');
  await editor.getByRole('textbox', { name: 'Value expression', exact: true }).fill('2');
  await editor.getByRole('button', { name: 'Apply node', exact: true }).click();
  await session.evaluate(element => { const parent = element.parentNode!; element.remove(); parent.appendChild(element); });
  await expect(editor.locator('svg')).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
  await selectNode(editor, 'step:w1.1');
  await expect(editor.getByRole('textbox', { name: 'Value expression', exact: true })).toHaveValue('1');
  await toolbar.getByRole('button', { name: 'Redo', exact: true }).click();
  await toolbar.getByRole('button', { name: 'Exit', exact: true }).click();
  const warning = session.getByRole('dialog', { name: 'Unsaved changes', exact: true });
  await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(editor).toBeVisible();
  await toolbar.getByRole('button', { name: 'Exit', exact: true }).click();
  await warning.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(editor).toBeHidden();
  await enterEditing(session);
  await selectNode(editor, 'step:w1.1');
  await expect(editor.getByRole('textbox', { name: 'Value expression', exact: true })).toHaveValue('1');
});

test('rapid Flow mode switches do not let an old visual import override the latest choice', async ({ page }) => {
  const { modes, session } = await openEditor(page, wrap('yield null;'));
  await modes.selectOption('source');
  await modes.evaluate(select => {
    const element = select as HTMLSelectElement;
    for (const value of ['flow', 'source', 'flow', 'source']) {
      element.value = value;
      element.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  await expect(modes).toHaveValue('source');
  await expect(session.getByRole('textbox', { name: 'Source editor', exact: true })).toBeVisible();
  await expect(session.locator('flow-editor')).toHaveCount(0);
});
