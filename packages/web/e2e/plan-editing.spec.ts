import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { compilePlan } from '../src/common/plan';
import {
  planEditorModel, planNodeFields, insertPlanNode, movePlanNode, removePlanNode,
  setPlanOrder, updatePlanNode, type PlanEditorModel,
} from '../src/common/plan-editing';
import { commitEditing, enterEditing, expectPanelBoundary, expectPanelSpacing, fileToolbar } from './editing-helpers';

const wrap = (body: string) => `# Plan the task\n\n${body}\n`;
const fixtureUrl = new URL('./fixtures/test.plan', import.meta.url);
function node(model: PlanEditorModel, id = 'step1') {
  const selected = model.nodes.get(id);
  if (!selected) throw new Error(`Missing node ${id}`);
  return selected;
}

test('Markdown Plan customization preserves notes, descendants and source outside the edited step', () => {
  const source = wrap('> Keep this guidance.\n\n1. Group\n   - Original\n\n     > Original author: Keep this.\n\n2. Other');
  const model = planEditorModel(source), selected = node(model, 'step1_1');
  expect(updatePlanNode(source, selected, planNodeFields(selected))).toBe(source);
  const notes = selected.node.notes + '\nReviewer: Use local sources.\n{"example": 1 + 2}\nStep: A literal example';
  const changed = updatePlanNode(source, selected, { instruction: 'Customized task', notes });
  expect(node(planEditorModel(changed), 'step1_1').node).toMatchObject({ instruction: 'Customized task', notes });
  expect(changed.slice(0, selected.node.span.start.offset)).toBe(source.slice(0, selected.node.span.start.offset));
  expect(changed.endsWith(source.slice(selected.node.span.end.offset))).toBe(true);
  const annotated = updatePlanNode(source, node(model), { instruction: 'Group', notes: 'Team: Review this group.' });
  expect(node(planEditorModel(annotated), 'step1_1').node).toMatchObject({
    instruction: selected.node.instruction, notes: selected.node.notes,
  });
  expect(compilePlan(annotated).root.notes).toBe('Keep this guidance.');
  expect(() => updatePlanNode(source, selected, { instruction: ' ', notes })).toThrow('Describe what to do');
});

test('Markdown Plan multiline descriptions and quoted notes round-trip without custom syntax', () => {
  const source = '\uFEFF# Goal\r\n\r\n1. Original';
  const selected = node(planEditorModel(source));
  const instruction = 'Say "hello"; use C:\\docs\\ and explain 1 + 2.\nContinue here.\n\nA final paragraph.';
  const notes = '\nReviewer: 请说明 😀\n\n  Deliberate indentation.\n\tKeep this tab.\n> Inner quote\n- A quoted list\n';
  const changed = updatePlanNode(source, selected, { instruction, notes });
  const updated = node(planEditorModel(changed));
  expect(planNodeFields(updated)).toEqual({ instruction, notes });
  expect(changed.startsWith('\uFEFF# Goal\r\n')).toBe(true);
  expect(changed.replace(/\r\n/g, '')).not.toContain('\n');
  expect(changed).not.toMatch(/^\s*(Plan|Reference|Details|Notes):/m);
  const shorter = updatePlanNode(changed, updated, { instruction: 'Short', notes: '' });
  expect(node(planEditorModel(shorter)).node).toMatchObject({ instruction: 'Short', notes: '' });
});

for (const instruction of ['# A literal heading', '- A literal bullet', '1. A literal number',
  '---', '```example', '<script>not executable</script>', 'Use \\* literally']) {
  test(`Markdown Plan description escapes preserve literal text: ${instruction}`, () => {
    const source = wrap('1. Original');
    const changed = updatePlanNode(source, node(planEditorModel(source)), { instruction, notes: '' });
    expect(compilePlan(changed).root.children[0].instruction).toBe(instruction);
    expect(compilePlan(changed).root.children).toHaveLength(1);
  });
}

test('Markdown Plan goal edits preserve literal trailing hashes', () => {
  const source = '# Original';
  const changed = updatePlanNode(source, node(planEditorModel(source), 'plan'), { instruction: 'Goal ###', notes: '' });
  expect(compilePlan(changed).root.instruction).toBe('Goal ###');
});

test('Markdown Plan insertion, reorder and removal keep annotations and substeps attached without saved IDs', () => {
  const source = '# Goal\n\n1. First\n\n   > Keep\n\n   - Child\n2. Second';
  const model = planEditorModel(source);
  const inserted = insertPlanNode(source, node(model, 'plan'), 0);
  expect(inserted.id).toBe('step1');
  let updated = planEditorModel(inserted.source);
  expect(updated.plan.root.children.map(item => item.instruction)).toEqual(['Describe this task', 'First', 'Second']);
  const moved = movePlanNode(inserted.source, node(updated, 'step2'), 1);
  updated = planEditorModel(moved.source);
  expect(moved.id).toBe('step3');
  expect(node(updated, moved.id).node).toMatchObject({ instruction: 'First', notes: 'Keep', children: [{ instruction: 'Child' }] });
  expect(moved.source.endsWith('\n')).toBe(false);
  const removed = removePlanNode(moved.source, node(updated, 'step1'));
  expect(compilePlan(removed).root.children.map(item => item.instruction)).toEqual(['Second', 'First']);
  expect(removed).not.toContain('Reference:');
  expect(() => movePlanNode(source, node(model), -1)).toThrow('Cannot move');
  expect(() => removePlanNode(source, node(model, 'plan'))).toThrow('whole plan');
});

test('Markdown Plan supports changing list order, creating substeps and leaving an empty plan', () => {
  const source = '# Goal\r\n\r\n1. Original\r\n\r\n   > Keep\r\n';
  let model = planEditorModel(source);
  const substep = insertPlanNode(source, node(model), 0);
  expect(node(planEditorModel(substep.source), 'step1_1').node.instruction).toBe('Describe this task');
  const unordered = setPlanOrder(substep.source, node(planEditorModel(substep.source)), 'unordered');
  model = planEditorModel(unordered);
  expect(node(model).node).toMatchObject({ order: 'unordered', notes: 'Keep' });
  expect(unordered).toContain('   - Describe this task');
  expect(unordered.replace(/\r\n/g, '')).not.toContain('\n');
  const removed = removePlanNode(unordered, node(model, 'step1_1'));
  expect(compilePlan(removed).root.children[0].children).toHaveLength(0);
  const empty = removePlanNode(removed, node(planEditorModel(removed)));
  expect(compilePlan(empty).root.children).toHaveLength(0);
  expect(() => setPlanOrder(empty, node(planEditorModel(empty), 'plan'), 'unordered')).toThrow('Add a step');
});

async function openEditor(page: Page, source: string) {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.locator('file-picker input[type="file"]').setInputFiles({ name: 'task.plan', mimeType: '', buffer: Buffer.from(source) });
  const session = page.locator('file-viewer > source-editor').first();
  await enterEditing(session);
  const editor = session.locator('plan-editor');
  await expect(editor.locator('svg')).toBeVisible({ timeout: 15000 });
  const modes = fileToolbar(page).getByRole('combobox', { name: 'Editing mode', exact: true });
  await expect(modes).toHaveValue('plan');
  return { session, editor, modes, toolbar: fileToolbar(page) };
}

async function selectNode(editor: Locator, id: string) {
  await editor.getByRole('combobox', { name: 'Choose a step', exact: true }).selectOption(id);
}

for (const width of [1280, 375]) {
  test(`Plan diagram controls float at bottom center in read and edit modes at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    const { editor, session, toolbar } = await openEditor(page, wrap('1. Review'));
    const placement = async (host: Locator) => {
      const controls = host.getByRole('group', { name: 'Diagram', exact: true });
      expect(await controls.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))))
        .toEqual(['Zoom in', 'Zoom out', 'Reset', 'Fit diagram']);
      const strip = (await controls.boundingBox())!;
      const frame = (await host.locator('.diagram-frame').boundingBox())!;
      const toolbarBounds = (await toolbar.boundingBox())!;
      expect(strip.x + strip.width / 2).toBeCloseTo(width / 2, 0);
      expect(strip.y + strip.height).toBeCloseTo(800, 0);
      expect(strip.x).toBeGreaterThanOrEqual(8);
      expect(strip.x + strip.width).toBeLessThanOrEqual(width - 8);
      expect(frame.y).toBeCloseTo(toolbarBounds.y + toolbarBounds.height, 0);
      expect(frame.y + frame.height).toBeCloseTo(812, 0);
      await expect(controls).toHaveCSS('position', 'fixed');
      await controls.getByRole('button', { name: 'Reset', exact: true }).click();
      await controls.getByRole('button', { name: 'Zoom in', exact: true }).click();
      await expect(controls.locator('output')).toHaveText('125%');
      await controls.getByRole('button', { name: 'Fit diagram', exact: true }).click();
      return { x: strip.x, y: strip.y, width: strip.width, height: strip.height };
    };
    const editingPlacement = await placement(editor);
    await commitEditing(session);
    const viewer = page.locator('plan-viewer');
    await expect(viewer.locator('svg')).toBeVisible();
    expect(await placement(viewer)).toEqual(editingPlacement);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('Recipients edit Markdown through the diagram, undo, save, and reopen without losing guidance', async ({ page }) => {
  const original = await readFile(fixtureUrl, 'utf8');
  const { session, editor, modes, toolbar } = await openEditor(page, original);
  await expect(modes.locator('option')).toHaveText(['Write plan', 'Arrange steps']);
  await expect(editor.getByRole('textbox', { name: /JSON|Node ID/ })).toHaveCount(0);
  const riskDiagram = editor.locator('.x6-node[data-cell-id="step2_2"]');
  await riskDiagram.press('Enter');
  await expect(editor.getByRole('textbox', { name: 'What to do', exact: true })).toBeFocused();
  const notes = editor.getByRole('textbox', { name: 'Notes and extra guidance', exact: true });
  const custom = await notes.inputValue() + '\nMy preference: Focus on local evidence.\nUse "simple words", please.';
  await editor.getByRole('textbox', { name: 'What to do', exact: true }).fill('Investigate local risks.\nExplain any gaps.');
  await notes.fill(custom);
  await editor.getByRole('button', { name: 'Apply changes', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: 'What to do', exact: true })).toHaveValue('Investigate local risks.\nExplain any gaps.');
  await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: 'What to do', exact: true })).toHaveValue('Identify uncertainties and conflicting claims.');
  await toolbar.getByRole('button', { name: 'Redo', exact: true }).click();
  await modes.selectOption('source');
  const source = await session.evaluate(element => (element as HTMLElement & { draft: string }).draft);
  expect(node(planEditorModel(source), 'step2_2').node.notes).toBe(custom);
  await modes.selectOption('plan');
  const pending = page.waitForEvent('download');
  await toolbar.getByRole('button', { name: 'Commit', exact: true }).click();
  await toolbar.getByRole('button', { name: 'Save As', exact: true }).click();
  const saved = await readFile((await (await pending).path())!, 'utf8');
  expect(saved).toBe(source);
  const reopened = await openEditor(page, saved);
  await selectNode(reopened.editor, 'step2_2');
  await expect(reopened.editor.getByRole('textbox', { name: 'Notes and extra guidance', exact: true })).toHaveValue(custom);
});

test('Markdown Plan diagram adds, groups, changes order, reorders, and retains selection through undo', async ({ page }) => {
  const original = '# Goal\n\n1. Original';
  const { session, editor, toolbar } = await openEditor(page, original);
  expect(await session.evaluate(element => (element as HTMLElement & { draft: string }).draft)).toBe(original);
  await editor.locator('.palette').getByRole('button', { name: 'Step', exact: true }).click();
  await editor.getByRole('button', { name: 'Move up', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: 'What to do', exact: true })).toHaveValue('Describe this task');
  await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: 'What to do', exact: true })).toHaveValue('Describe this task');
  await editor.getByRole('button', { name: 'Add substep', exact: true }).click();
  await expect(editor.getByRole('combobox', { name: 'Choose a step', exact: true })).toHaveValue('step2_1');
  await editor.getByRole('button', { name: 'Back to group', exact: true }).click();
  await editor.getByRole('combobox', { name: 'Steps in this group', exact: true }).selectOption('unordered');
  const source = await session.evaluate(element => (element as HTMLElement & { draft: string }).draft);
  expect(compilePlan(source).root.children[1]).toMatchObject({ order: 'unordered', children: [{ instruction: 'Describe this task' }] });
  expect(source).toContain('   - Describe this task');
  await expect(editor.locator('svg')).toBeVisible();
  const group = editor.locator('.x6-node[data-cell-id="step2"]');
  await editor.locator('.palette-node').dragTo(group);
  const dropped = await session.evaluate(element => (element as HTMLElement & { draft: string }).draft);
  expect(compilePlan(dropped).root.children[1]).toMatchObject({
    order: 'unordered', children: [{ instruction: 'Describe this task' }, { instruction: 'Describe this task' }],
  });
});

test('X6 editor selection and navigation preserve Markdown history, fields, and keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const original = wrap('1. Original\n2. Other');
  const { editor, session, toolbar } = await openEditor(page, original);
  const first = editor.locator('.x6-node[data-cell-id="step1"]');
  const bounds = (await first.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + 60, bounds.y + bounds.height / 2 + 20, { steps: 4 });
  await page.mouse.up();
  await expect(first).toHaveAttribute('aria-pressed', 'false');
  await expect(editor.getByRole('textbox', { name: 'What to do', exact: true })).toHaveValue('Plan the task');
  await first.click();
  const instruction = editor.getByRole('textbox', { name: 'What to do', exact: true });
  const notes = editor.getByRole('textbox', { name: 'Notes and extra guidance', exact: true });
  await expect(instruction).toBeFocused();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.locator('.x6-node[role="button"]')).toHaveCount(3);
  await notes.fill('Unapplied guidance');
  await editor.getByRole('button', { name: 'Reset', exact: true }).click();
  const viewport = editor.locator('.x6-graph-svg-viewport');
  const before = await viewport.getAttribute('transform');
  const canvas = editor.locator('.canvas');
  await canvas.focus();
  await canvas.press('ArrowRight');
  await expect(viewport).not.toHaveAttribute('transform', before!);
  await canvas.press('+');
  await expect(editor.locator('.diagram-controls output')).toHaveText('125%');
  await expect(notes).toHaveValue('Unapplied guidance');
  expect(await session.evaluate(element => (element as HTMLElement & { draft: string }).draft)).toBe(original);
  await expect(toolbar.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  const transform = await viewport.getAttribute('transform');
  await instruction.fill('Edited task');
  await editor.getByRole('button', { name: 'Apply changes', exact: true }).click();
  await expect(first).toHaveAttribute('aria-label', 'Edit Edited task');
  await expect(viewport).toHaveAttribute('transform', transform!);
  expect(compilePlan(await session.evaluate(element => (element as HTMLElement & { draft: string }).draft))
    .root.children[0]).toMatchObject({ instruction: 'Edited task', notes: 'Unapplied guidance' });
  await toolbar.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(instruction).toHaveValue('Original');
  await expect(first).toHaveAttribute('aria-label', 'Edit Original');
  await expect(editor.locator('.diagram-controls output')).toHaveText('125%');
  await notes.focus();
  await page.keyboard.press('Escape');
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute('aria-pressed', 'false');
  await first.press('Space');
  await expect(instruction).toBeFocused();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
});

for (const size of ['small', 'wide'] as const) {
  test(`Plan editor zoom resizes a ${size} diagram without changing the draft or unapplied fields`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const original = size === 'small' ? wrap('1. Original') : await readFile(fixtureUrl, 'utf8');
    const { editor, session, toolbar } = await openEditor(page, original);
    await selectNode(editor, 'step1');
    const notes = editor.getByRole('textbox', { name: 'Notes and extra guidance', exact: true });
    await notes.fill('Unapplied guidance');
    await editor.getByRole('button', { name: 'Reset', exact: true }).click();
    const svg = editor.locator('.x6-node[data-cell-id="plan"] > rect');
    const base = await svg.evaluate(element => ({
      width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height,
    }));
    const zoomIn = editor.getByRole('button', { name: 'Zoom in', exact: true });
    const zoomOut = editor.getByRole('button', { name: 'Zoom out', exact: true });
    const reset = editor.getByRole('button', { name: 'Reset', exact: true });
    const percentage = editor.locator('.diagram-controls output');
    await zoomIn.click();
    await expect(percentage).toHaveText('125%');
    await expect.poll(() => svg.evaluate(element => element.getBoundingClientRect().width)).toBeCloseTo(base.width * 1.25, 0);
    expect(await svg.evaluate(element => element.getBoundingClientRect().height)).toBeCloseTo(base.height * 1.25, 0);
    await zoomOut.focus();
    await zoomOut.press('Enter');
    await expect(percentage).toHaveText('100%');
    await expect.poll(() => svg.evaluate(element => element.getBoundingClientRect().width)).toBeCloseTo(base.width, 0);
    for (let i = 0; i < 20 && await zoomOut.isEnabled(); i++) await zoomOut.click();
    await expect(zoomOut).toBeDisabled();
    await expect(percentage).toHaveText('25%');
    expect(await svg.evaluate(element => element.getBoundingClientRect().width)).toBeCloseTo(base.width * 0.25, 0);
    await reset.click();
    await expect(percentage).toHaveText('100%');
    for (let i = 0; i < 20 && await zoomIn.isEnabled(); i++) await zoomIn.click();
    await expect(zoomIn).toBeDisabled();
    await expect(percentage).toHaveText('400%');
    expect(await svg.evaluate(element => element.getBoundingClientRect().width)).toBeCloseTo(base.width * 4, 0);
    expect(await editor.locator('.canvas svg').evaluate(element => element.getBoundingClientRect().width)).toBe(1280);
    await expect(editor.getByRole('combobox', { name: 'Choose a step', exact: true })).toHaveValue('step1');
    await expect(notes).toHaveValue('Unapplied guidance');
    expect(await session.evaluate(element => (element as HTMLElement & { draft: string }).draft)).toBe(original);
    await expect(toolbar.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
    await reset.click();
    await page.setViewportSize({ width: 375, height: 812 });
    await zoomIn.click();
    await expect(percentage).toHaveText('125%');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await page.evaluate(() => document.body.appendChild(document.createElement('locale-selector')));
    await page.locator('locale-selector select').first().selectOption('zh-CN');
    await expect(editor.getByRole('button', { name: '放大', exact: true })).toBeVisible();
    await expect(editor.getByRole('button', { name: '缩小', exact: true })).toBeVisible();
    await expect(percentage).toHaveText('125%');
    await expect(editor.locator('.properties textarea').nth(1)).toHaveValue('Unapplied guidance');
    expect(await session.evaluate(element => (element as HTMLElement & { draft: string }).draft)).toBe(original);
  });
}

test('Markdown Plan writing supports list continuation, not code-like quote completion', async ({ page }) => {
  const original = '# Goal\n\n1. Explain';
  const { session, modes } = await openEditor(page, original);
  await modes.selectOption('source');
  const writing = session.getByRole('textbox', { name: 'Source editor', exact: true });
  await writing.click();
  await writing.press('Control+End');
  const prose = ' "a quote, (a thought, [a reminder';
  await writing.pressSequentially(prose);
  expect(await session.evaluate(element => (element as HTMLElement & { draft: string }).draft)).toBe(original + prose);
  await writing.press('Enter');
  await writing.pressSequentially('Next task');
  expect(await session.evaluate(element => (element as HTMLElement & { draft: string }).draft)).toBe(original + prose + '\n2. Next task');
});

for (const labels of [
  { locale: 'en-US', ordered: 'Do in order', unordered: 'No required order', step: 'Step',
    required: 'Describe what to do before continuing.', instruction: 'Describe this task', apply: 'Apply changes' },
  { locale: 'zh-CN', ordered: '按顺序进行', unordered: '不限先后顺序', step: '步骤',
    required: '请先描述要做什么。', instruction: '描述此任务', apply: '应用更改' },
  { locale: 'ja-JP', ordered: '順番に進める', unordered: '順不同', step: 'ステップ',
    required: '続ける前に、何をするか記入してください。', instruction: 'このタスクを説明してください', apply: '変更を適用' },
  { locale: 'ko-KR', ordered: '순서대로 진행', unordered: '순서 무관', step: '단계',
    required: '계속하기 전에 무엇을 할지 적어 주세요.', instruction: '이 작업을 설명하세요', apply: '변경 사항 적용' },
  { locale: 'es-ES', ordered: 'Hacer en orden', unordered: 'Sin orden obligatorio', step: 'Paso',
    required: 'Describe qué hacer antes de continuar.', instruction: 'Describe esta tarea', apply: 'Aplicar cambios' },
  { locale: 'fr-FR', ordered: 'Faire dans l’ordre', unordered: 'Sans ordre imposé', step: 'Étape',
    required: 'Décrivez quoi faire avant de continuer.', instruction: 'Décrivez cette tâche', apply: 'Appliquer les modifications' },
  { locale: 'de-DE', ordered: 'Der Reihe nach', unordered: 'Keine feste Reihenfolge', step: 'Schritt',
    required: 'Beschreiben Sie vor dem Fortfahren, was zu tun ist.', instruction: 'Beschreiben Sie diese Aufgabe', apply: 'Änderungen anwenden' },
]) {
  test(`Markdown Plan diagram localizes labels, defaults and errors in ${labels.locale} without changing drafts`, async ({ page }) => {
    const original = wrap('1. Original\n\n   > Keep\n2. Other');
    const { editor, session } = await openEditor(page, original);
    await editor.getByRole('textbox', { name: 'What to do', exact: true }).fill('Unapplied instruction');
    await page.evaluate(() => document.body.appendChild(document.createElement('locale-selector')));
    const language = page.locator('locale-selector select').first();
    await language.selectOption(labels.locale);
    await expect(editor.locator('.palette-node')).toHaveText([labels.step]);
    await expect(editor.locator('.fields textarea').first()).toHaveValue('Unapplied instruction');
    await expect(editor.locator('.fields select').first().locator('option[value="step1"]')).toHaveText('Original');
    await expect(editor.locator('.fields select').nth(1).locator('option')).toHaveText([labels.ordered, labels.unordered]);
    const rootDiagram = editor.locator('.x6-node[data-cell-id="plan"]');
    await expect(rootDiagram.locator('text tspan')).toHaveText([labels.ordered, 'Plan the task']);
    await expect(rootDiagram).toHaveAttribute('aria-label', /Plan the task/);
    await editor.locator('.fields textarea').first().fill('');
    await editor.getByRole('button', { name: labels.apply, exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText(labels.required);
    await language.selectOption('en-US');
    await expect(editor.getByRole('alert')).toContainText('Describe what to do before continuing.');
    await language.selectOption(labels.locale);
    await expect(editor.getByRole('alert')).toContainText(labels.required);
    expect(await session.evaluate(element => (element as HTMLElement & { draft: string }).draft)).toBe(original);
    await editor.locator('.palette').getByRole('button', { name: labels.step, exact: true }).click();
    await expect(editor.locator('.fields textarea').first()).toHaveValue(labels.instruction);
    const source = await session.evaluate(element => (element as HTMLElement & { draft: string }).draft);
    const plan = compilePlan(source);
    expect(plan.root.children.at(-1)).toMatchObject({ instruction: labels.instruction });
    expect(plan.root.children[0]).toMatchObject({ instruction: 'Original', notes: 'Keep' });
  });
}

test('Markdown Plan source errors and viewer labels follow language changes without rewriting Markdown', async ({ page }) => {
  const original = wrap('1. Original\n\n   > Keep');
  const { session, modes, toolbar } = await openEditor(page, original);
  await modes.selectOption('source');
  await session.getByRole('textbox', { name: 'Source editor', exact: true }).fill(wrap('-'));
  await toolbar.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(session.getByRole('alert')).toContainText('Describe what to do before continuing.');
  await page.evaluate(() => document.body.appendChild(document.createElement('locale-selector')));
  const language = page.locator('locale-selector select').first();
  await language.selectOption('zh-CN');
  await expect(session.getByRole('alert')).toContainText('请先描述要做什么。');
  await language.selectOption('en-US');
  await session.getByRole('textbox', { name: 'Source editor', exact: true }).fill(original);
  await toolbar.getByRole('button', { name: 'Exit', exact: true }).click();
  const viewer = page.locator('plan-viewer');
  await expect(viewer.locator('svg')).toBeVisible();
  await language.selectOption('zh-CN');
  const rootDiagram = viewer.locator('.x6-node[data-cell-id="plan"]');
  await expect(rootDiagram.locator('text tspan')).toHaveText(['按顺序进行', 'Plan the task']);
  await page.locator('file-viewer').first().getByRole('toolbar').first().getByRole('combobox').selectOption('source');
  expect(await viewer.locator('.source').textContent()).toBe(original);
});

for (const dark of [false, true]) {
  test(`Markdown Plan diagram panes float without resizing the zoomed canvas in ${dark ? 'dark' : 'light'} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    await page.setViewportSize({ width: 1280, height: 700 });
    const { editor, toolbar } = await openEditor(page, wrap('1. Original'));
    await selectNode(editor, 'step1');
    const properties = editor.getByRole('complementary', { name: 'Step details', exact: true });
    await expectPanelBoundary(properties, dark);
    await expectPanelSpacing(properties, toolbar);
    await editor.getByRole('textbox', { name: 'What to do', exact: true }).fill('Unapplied note');
    await editor.getByRole('button', { name: 'Reset', exact: true }).click();
    await editor.getByRole('button', { name: 'Zoom in', exact: true }).click();
    const canvas = editor.locator('.diagram');
    const svg = canvas.locator('svg');
    const viewport = canvas.locator('.x6-graph-svg-viewport');
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 812 });
      await expect.poll(() => svg.evaluate(element => element.getBoundingClientRect().width)).toBe(width);
      const bounds = await canvas.boundingBox();
      const diagram = await svg.boundingBox();
      const transform = await viewport.getAttribute('transform');
      const expectUnchanged = async () => {
        const currentCanvas = (await canvas.boundingBox())!;
        const currentDiagram = (await svg.boundingBox())!;
        expect([currentCanvas.width, currentCanvas.height]).toEqual([bounds!.width, bounds!.height]);
        expect([currentDiagram.width, currentDiagram.height]).toEqual([diagram!.width, diagram!.height]);
        await expect(viewport).toHaveAttribute('transform', transform!);
        await expect(editor.locator('.diagram-controls output')).toHaveText('125%');
      };
      for (const panel of [properties, editor.getByRole('complementary', { name: 'Build your plan', exact: true })]) {
        const floating = (await panel.boundingBox())!;
        expect(floating.x).toBeGreaterThan(bounds!.x);
        expect(floating.x + floating.width).toBeLessThan(bounds!.x + bounds!.width);
        expect(floating.y).toBeLessThan(bounds!.y + bounds!.height);
        expect(await panel.evaluate(element => {
          const bounds = element.getBoundingClientRect();
          return element.contains((element.getRootNode() as ShadowRoot).elementFromPoint(bounds.x + bounds.width / 2, bounds.y + 10));
        })).toBe(true);
      }
      await editor.getByRole('button', { name: 'Hide step choices', exact: true }).click();
      await expectUnchanged();
      await properties.getByRole('button', { name: 'Close panel', exact: true }).click();
      await expectUnchanged();
      await editor.getByRole('button', { name: 'Show step details', exact: true }).click();
      await expectUnchanged();
      await expect(editor.getByRole('textbox', { name: 'What to do', exact: true })).toHaveValue('Unapplied note');
      await editor.getByRole('button', { name: 'Show step choices', exact: true }).click();
      await expectUnchanged();
      await expect(properties).toHaveCSS('position', 'sticky');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  });
}
