import { compileFlow, parseFlowExpression, type FlowExpression, type FlowPlan, type FlowPlanBlock, type FlowPlanStep, type FlowSpan } from './flow';

export interface FlowBlockNode {
  kind: 'block';
  id: string;
  label: string;
  workflow: number;
  block: FlowPlanBlock;
  parent?: FlowStepNode;
  branch?: number;
}

export interface FlowStepNode {
  kind: 'step';
  id: string;
  label: string;
  workflow: number;
  step: FlowPlanStep;
  parent: FlowBlockNode;
  index: number;
}

export type FlowEditorNode = FlowBlockNode | FlowStepNode;
export type FlowStepKind = FlowPlanStep['kind'];
export const flowStepKinds: readonly FlowStepKind[] = ['let', 'task', 'call', 'sequence', 'parallel', 'if', 'for', 'while', 'try'];

export interface FlowEditorModel {
  plan: FlowPlan;
  nodes: Map<string, FlowEditorNode>;
  graphNodes: Map<string, string>;
  references: Map<string, FlowSpan[]>;
}

export function flowEditorModel(source: string): FlowEditorModel {
  const plan = compileFlow(source);
  const model: FlowEditorModel = { plan, nodes: new Map(), graphNodes: new Map(), references: new Map() };
  const expression = (value: FlowExpression, scope: Map<string, string>): void => {
    switch (value.kind) {
      case 'name': {
        const id = scope.get(value.name);
        if (id) model.references.set(id, [...(model.references.get(id) ?? []), value.span]);
        break;
      }
      case 'array': value.items.forEach(item => expression(item, scope)); break;
      case 'object': value.entries.forEach(entry => expression(entry.value, scope)); break;
      case 'member': expression(value.object, scope); expression(value.property, scope); break;
      case 'unary': expression(value.operand, scope); break;
      case 'binary': expression(value.left, scope); expression(value.right, scope); break;
      case 'conditional': expression(value.condition, scope); expression(value.then, scope); expression(value.else, scope); break;
    }
  };
  const block = (
    body: FlowPlanBlock, prefix: string, workflow: number, label: string,
    outer: Map<string, string>, graphIds: string[], parent?: FlowStepNode, branch?: number,
  ): void => {
    const id = `block:${prefix}`;
    const current: FlowBlockNode = { kind: 'block', id, label, workflow, block: body, parent, branch };
    model.nodes.set(id, current);
    graphIds.forEach(graphId => model.graphNodes.set(graphId, id));
    const scope = new Map(outer);
    body.steps.forEach((step, index) => {
      const selected: FlowStepNode = { kind: 'step', id: `step:${step.id}`, step, parent: current,
        label: `${step.kind} ${step.name}`, workflow, index };
      model.nodes.set(selected.id, selected);
      model.graphNodes.set(step.id, selected.id);
      model.graphNodes.set(`${step.id}.end`, selected.id);
      const child = (body: FlowPlanBlock, suffix: string, label: string, graphIds: string[], inner = scope, branch?: number) =>
        block(body, `${step.id}${suffix}`, workflow, label, inner, graphIds, selected, branch);
      switch (step.kind) {
        case 'let': expression(step.value, scope); break;
        case 'task':
        case 'call': expression(step.arguments, scope); break;
        case 'sequence': child(step.body, '', `${step.name} body`, [`${step.id}.yield`]); break;
        case 'parallel':
          step.branches.forEach((branch, n) => child(branch.body, `.b${n + 1}`, `branch ${branch.name}`,
            [`${step.id}.branch${n + 1}`, `${step.id}.branch${n + 1}.yield`], scope, n));
          break;
        case 'if':
          expression(step.condition, scope);
          child(step.then, '.then', `${step.name} then`, [`${step.id}.then`, `${step.id}.then.yield`]);
          child(step.else, '.else', `${step.name} else`, [`${step.id}.else`, `${step.id}.else.yield`]);
          break;
        case 'for': {
          expression(step.iterable, scope);
          const inner = new Map(scope).set(step.item, `${step.id}.item`);
          child(step.body, '.body', `${step.name} body (${step.item})`, [`${step.id}.body`, `${step.id}.yield`], inner);
          break;
        }
        case 'while': {
          expression(step.initial, scope);
          const inner = new Map(scope).set(step.state, `${step.id}.state`);
          expression(step.condition, inner);
          child(step.body, '.body', `${step.name} body (${step.state})`, [`${step.id}.body`, `${step.id}.yield`], inner);
          break;
        }
        case 'try':
          child(step.body, '.try', `${step.name} try`, [`${step.id}.try.yield`]);
          child(step.catch, '.catch', `${step.name} catch (${step.error})`,
            [`${step.id}.catch`, `${step.id}.catch.yield`], new Map(scope).set(step.error, `${step.id}.error`));
          break;
      }
      scope.set(step.name, selected.id);
    });
    expression(body.result, scope);
  };
  plan.workflows.forEach((workflow, index) => {
    const prefix = `w${index + 1}`;
    block(workflow.body, prefix, index, workflow.name,
      new Map(workflow.parameters.map(name => [name, `${prefix}.parameter:${name}`])),
      [`${prefix}.start`, `${prefix}.end`, `${prefix}.yield`]);
  });
  return model;
}

interface Replacement { span: FlowSpan; text: string }

function replace(source: string, replacements: Replacement[]) {
  let end = source.length;
  for (const { span, text } of [...replacements].sort((a, b) => b.span.start.offset - a.span.start.offset)) {
    if (span.end.offset > end) throw new Error('Overlapping Flow edits are not supported.');
    source = source.slice(0, span.start.offset) + text + source.slice(span.end.offset);
    end = span.start.offset;
  }
  compileFlow(source);
  return source;
}

export function flowNodeFields(source: string, node: FlowEditorNode): Record<string, string> {
  const raw = (expression: FlowExpression) => source.slice(expression.span.start.offset, expression.span.end.offset);
  if (node.kind === 'block') return { result: raw(node.block.result) };
  const step = node.step;
  switch (step.kind) {
    case 'let': return { value: raw(step.value) };
    case 'task':
    case 'call': return { target: step.target, arguments: raw(step.arguments),
      retries: String(step.policy.retries), backoffMs: String(step.policy.backoffMs), timeoutMs: String(step.policy.timeoutMs) };
    case 'if': return { condition: raw(step.condition) };
    case 'for': return { iterable: raw(step.iterable), limit: String(step.limit) };
    case 'while': return { initial: raw(step.initial), condition: raw(step.condition), limit: String(step.limit) };
    default: return {};
  }
}

export function updateFlowNode(source: string, node: FlowEditorNode, fields: Record<string, string>): string {
  if (Object.entries(flowNodeFields(source, node)).every(([key, value]) => fields[key] === value)) return source;
  const changes: Replacement[] = [];
  const field = (key: string) => {
    if (fields[key] === undefined || !fields[key].trim()) throw new Error(`The "${key}" field is required.`);
    return fields[key];
  };
  const expression = (key: string, span: FlowSpan) => {
    const text = field(key);
    parseFlowExpression(text);
    changes.push({ span, text });
  };
  const integer = (key: string) => {
    const text = field(key);
    if (!/^(0|[1-9]\d*)$/.test(text)) throw new Error(`The "${key}" field must be an integer.`);
    return text;
  };
  if (node.kind === 'block') expression('result', node.block.result.span);
  else {
    const step = node.step;
    switch (step.kind) {
      case 'let': expression('value', step.value.span); break;
      case 'task':
      case 'call': {
        if (step.kind === 'call' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(field('target'))) throw new Error('Choose a workflow identifier.');
        const target = step.kind === 'task' ? JSON.stringify(field('target')) : field('target');
        if (parseFlowExpression(field('arguments')).kind !== 'object') throw new Error('Arguments must be an object literal.');
        const retries = integer('retries'), backoff = integer('backoffMs'), timeout = integer('timeoutMs');
        changes.push({ span: step.span, text: `${step.kind} ${step.name} = ${target}(${field('arguments')})`
          + ` retry ${retries}${retries === '0' && backoff === '0' ? '' : ` backoff ${backoff}`} timeout ${timeout};` });
        break;
      }
      case 'if': expression('condition', step.condition.span); break;
      case 'for': expression('iterable', step.iterable.span); changes.push({ span: step.limitSpan, text: integer('limit') }); break;
      case 'while':
        expression('initial', step.initial.span); expression('condition', step.condition.span);
        changes.push({ span: step.limitSpan, text: integer('limit') });
        break;
    }
  }
  return replace(source, changes);
}

export function renameFlowStep(source: string, model: FlowEditorModel, node: FlowStepNode, name: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) throw new Error('Use an ASCII binding identifier of at most 128 characters.');
  return replace(source, [node.step.nameSpan, ...(model.references.get(node.id) ?? [])].map(span => ({ span, text: name })));
}

function indentAt(source: string, offset: number) {
  return /^[\t ]*/.exec(source.slice(source.lastIndexOf('\n', offset - 1) + 1, offset))![0];
}

function freshName(source: string, prefix: string) {
  const used = new Set(source.match(/[A-Za-z_][A-Za-z0-9_]*/g));
  let index = 1;
  while (used.has(`${prefix}${index}`)) index++;
  return `${prefix}${index}`;
}

export function flowCallTarget(model: FlowEditorModel, workflow: number) {
  const caller = model.plan.workflows[workflow].name;
  const calls = new Map(model.plan.workflows.map(workflow => [workflow.name, new Set<string>()]));
  for (const candidate of model.nodes.values()) {
    if (candidate.kind === 'step' && candidate.step.kind === 'call') {
      calls.get(model.plan.workflows[candidate.workflow].name)!.add(candidate.step.target);
    }
  }
  const reachable = new Map<string, boolean>();
  const reachesCaller = (name: string): boolean => {
    if (name === caller) return true;
    const cached = reachable.get(name);
    if (cached !== undefined) return cached;
    const result = [...calls.get(name)!].some(reachesCaller);
    reachable.set(name, result);
    return result;
  };
  return model.plan.workflows.find(workflow => !reachesCaller(workflow.name));
}

export function insertFlowStep(
  source: string, model: FlowEditorModel, node: FlowBlockNode, kind: FlowStepKind, index = node.block.steps.length,
) {
  if (!Number.isInteger(index) || index < 0 || index > node.block.steps.length) {
    throw new Error('Choose an insertion position within the containing block.');
  }
  const name = freshName(source, kind === 'let' ? 'value' : kind);
  const item = freshName(source, 'item'), state = freshName(source, 'state'), error = freshName(source, 'error');
  const templates: Record<FlowStepKind, string> = {
    let: `let ${name} = null;`,
    task: `task ${name} = "ai.task"({});`,
    call: '',
    sequence: `sequence ${name} {\n  yield null;\n}`,
    parallel: `parallel ${name} {\n  branch first {\n    yield null;\n  }\n  branch second {\n    yield null;\n  }\n}`,
    if: `if ${name} (true) {\n  yield null;\n} else {\n  yield null;\n}`,
    for: `for ${name} (${item} in []) limit 100 {\n  yield ${item};\n}`,
    while: `while ${name} (${state} = 0; ${state} < 1) limit 100 {\n  yield ${state} + 1;\n}`,
    try: `try ${name} {\n  yield null;\n} catch (${error}) {\n  yield {error: ${error}.message};\n}`,
  };
  if (kind === 'call') {
    const target = flowCallTarget(model, node.workflow);
    if (!target) throw new Error('Add a non-recursive helper workflow in Source mode before inserting a call.');
    templates.call = `call ${name} = ${target.name}({${target.parameters.map(param => `${param}: null`).join(', ')}});`;
  }
  const point = node.block.steps[index]?.span.start ?? node.block.yieldSpan.start;
  const offset = point.offset;
  const indent = indentAt(source, offset) || `${indentAt(source, node.block.span.start.offset)}  `;
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const text = newline + indent + templates[kind].replace(/\n/g, newline + indent) + newline + indent;
  return replace(source, [{ span: { start: point, end: point }, text }]);
}

export function removeFlowStep(source: string, node: FlowStepNode) {
  return replace(source, [{ span: node.step.span, text: '' }]);
}

function move(source: string, spans: FlowSpan[], index: number, offset: -1 | 1) {
  const adjacent = index + offset;
  if (adjacent < 0 || adjacent >= spans.length) throw new Error('Cannot move beyond the containing block.');
  const a = spans[Math.min(index, adjacent)], b = spans[Math.max(index, adjacent)];
  const text = source.slice(b.start.offset, b.end.offset) + source.slice(a.end.offset, b.start.offset)
    + source.slice(a.start.offset, a.end.offset);
  return replace(source, [{ span: { start: a.start, end: b.end }, text }]);
}

export function moveFlowStep(source: string, node: FlowStepNode, offset: -1 | 1) {
  return move(source, node.parent.block.steps.map(step => step.span), node.index, offset);
}

export function insertFlowBranch(source: string, node: FlowStepNode) {
  if (node.step.kind !== 'parallel') throw new Error('Only parallel nodes have branches.');
  const last = node.step.branches[node.step.branches.length - 1];
  const indent = indentAt(source, last.span.start.offset);
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const name = freshName(source, 'branch');
  const text = `${newline}${indent}branch ${name} {${newline}${indent}  yield null;${newline}${indent}}`;
  return replace(source, [{ span: { start: last.span.end, end: last.span.end }, text }]);
}

export function removeFlowBranch(source: string, node: FlowStepNode, index: number) {
  if (node.step.kind !== 'parallel' || !node.step.branches[index]) throw new Error('Unknown parallel branch.');
  return replace(source, [{ span: node.step.branches[index].span, text: '' }]);
}

export function moveFlowBranch(source: string, node: FlowStepNode, index: number, offset: -1 | 1) {
  if (node.step.kind !== 'parallel') throw new Error('Only parallel nodes have branches.');
  return move(source, node.step.branches.map(branch => branch.span), index, offset);
}
