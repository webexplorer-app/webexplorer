import { compilePlan, PlanError, type CompiledPlan, type PlanNode, type PlanOrder } from './plan';

export interface PlanEditorNode {
  id: string;
  node: PlanNode;
  parent?: PlanEditorNode;
  index: number;
}

export interface PlanEditorModel {
  plan: CompiledPlan;
  nodes: Map<string, PlanEditorNode>;
}

export function planEditorModel(source: string): PlanEditorModel {
  const plan = compilePlan(source);
  const model: PlanEditorModel = { plan, nodes: new Map() };
  const visit = (node: PlanNode, index: number, parent?: PlanEditorNode) => {
    const current: PlanEditorNode = { id: node.id, node, index, parent };
    model.nodes.set(node.id, current);
    node.children.forEach((child, index) => visit(child, index, current));
  };
  visit(plan.root, 0);
  return model;
}

export function planNodeFields(node: PlanEditorNode): Record<string, string> {
  return { instruction: node.node.instruction, notes: node.node.notes };
}

function literalLine(line: string) {
  return line.replace(/\\/g, '\\\\')
    .replace(/^(\s{0,3}\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
    .replace(/^(\s{0,3})(#{1,6}(?=\s|$)|[>*+-](?=\s|$)|`{3,}|~{3,}|<|[-_=]{3,}\s*$)/,
      (_match, spaces: string, marker: string) => spaces + '\\' + marker);
}

function serialize(node: PlanNode, order?: PlanOrder, index = 0, indent = node.indent): string {
  const root = !order;
  const marker = root ? '# ' : order === 'ordered' ? `${index + 1}. ` : '- ';
  const padding = ' '.repeat(indent);
  const content = root ? padding : padding + ' '.repeat(marker.length);
  const [first, ...rest] = node.instruction.split('\n');
  const heading = root ? literalLine(first).replace(/([ \t])(#+)([ \t]*)$/, (_match, space: string, hashes: string, trailing: string) =>
    space + hashes.replace(/#/g, '\\#') + trailing) : literalLine(first);
  let text = padding + marker + heading + '\n';
  if (rest.length) {
    if (root) text += '\n';
    text += rest.map(line => line ? content + literalLine(line) : '').join('\n') + '\n';
  }
  if (node.notes) text += '\n' + node.notes.split('\n').map(line => content + '>' + (line ? ' ' + line : '')).join('\n') + '\n';
  if (node.children.length) text += '\n' + node.children.map((child, index) =>
    serialize(child, node.order, index, content.length)).join('\n');
  return text;
}

function currentNode(source: string, selected: PlanEditorNode) {
  const current = planEditorModel(source).nodes.get(selected.id);
  if (!current) throw new PlanError('editing', 'Select a step from the current plan.', selected.node.span, 'plan-error-selection');
  return current;
}

function replaceGroup(source: string, group: PlanEditorNode) {
  const { span } = group.node;
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  let text = serialize(group.node, group.parent?.node.order, group.index).replace(/\n/g, newline);
  if (span.end.offset === source.length && !source.endsWith('\n')) text = text.slice(0, -newline.length);
  const result = source.slice(0, span.start.offset) + text + source.slice(span.end.offset);
  compilePlan(result);
  return result;
}

export function updatePlanNode(source: string, selected: PlanEditorNode, fields: Record<string, string>) {
  if (!fields.instruction?.split('\n')[0].trim()) throw new PlanError('editing', 'Describe what to do before continuing.',
    selected.node.span, 'plan-error-instruction-required');
  if (typeof fields.notes !== 'string') throw new PlanError('editing', 'Notes must be plain text.',
    selected.node.span, 'plan-error-notes-text');
  const current = currentNode(source, selected);
  if (fields.instruction === current.node.instruction && fields.notes === current.node.notes) return source;
  current.node.instruction = fields.instruction;
  current.node.notes = fields.notes;
  return replaceGroup(source, current);
}

export const defaultPlanInstructions = { step: 'Describe this task' };

export function planChildId(parent: PlanEditorNode, index: number) {
  return parent.id === 'plan' ? `step${index + 1}` : `${parent.id}_${index + 1}`;
}

export function insertPlanNode(source: string, parent: PlanEditorNode, index = parent.node.children.length,
  instruction = defaultPlanInstructions.step) {
  const current = currentNode(source, parent);
  if (!Number.isInteger(index) || index < 0 || index > current.node.children.length) {
    throw new PlanError('editing', 'Choose an insertion position within the containing group.', current.node.span, 'plan-error-insert-position');
  }
  current.node.children.splice(index, 0, {
    id: '', kind: 'step', instruction, notes: '', order: 'ordered', children: [],
    indent: 0, span: current.node.span,
  });
  return { source: replaceGroup(source, current), id: planChildId(current, index) };
}

export function setPlanOrder(source: string, selected: PlanEditorNode, order: PlanOrder) {
  const current = currentNode(source, selected);
  if (current.node.order === order) return source;
  if (!current.node.children.length) throw new PlanError('editing', 'Add a step before choosing its order.',
    current.node.span, 'plan-error-order-empty');
  current.node.order = order;
  return replaceGroup(source, current);
}

export function removePlanNode(source: string, selected: PlanEditorNode) {
  const current = currentNode(source, selected);
  if (!current.parent) throw new PlanError('editing', 'The whole plan cannot be removed here.', current.node.span, 'plan-error-remove-root');
  current.parent.node.children.splice(current.index, 1);
  return replaceGroup(source, current.parent);
}

export function movePlanNode(source: string, selected: PlanEditorNode, offset: -1 | 1) {
  const current = currentNode(source, selected);
  if (!current.parent) throw new PlanError('editing', 'The whole plan cannot be moved.', current.node.span, 'plan-error-move-root');
  const adjacent = current.index + offset;
  const children = current.parent.node.children;
  if (adjacent < 0 || adjacent >= children.length) throw new PlanError('editing',
    'Cannot move beyond the containing group.', current.node.span, 'plan-error-move-boundary');
  children.splice(current.index, 1);
  children.splice(adjacent, 0, current.node);
  return { source: replaceGroup(source, current.parent), id: planChildId(current.parent, adjacent) };
}
