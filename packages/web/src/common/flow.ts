import type {
  FlowBlock, FlowDiagnostic, FlowDocument, FlowExpression, FlowGraph, FlowGraphEdge,
  FlowPlan, FlowPlanBlock, FlowPlanStep, FlowPolicy, FlowPosition, FlowSpan, FlowStep, FlowWorkflow,
} from './flow-types';

export type * from './flow-types';

export const MAX_FLOW_BYTES = 1024 * 1024;
const MAX_DEPTH = 48;
const MAX_TOKENS = 20000;
const MAX_STEPS = 400;
const reserved = new Set([
  'flow', 'entry', 'workflow', 'yield', 'let', 'task', 'call', 'sequence', 'parallel',
  'branch', 'if', 'else', 'for', 'in', 'limit', 'while', 'try', 'catch', 'retry',
  'backoff', 'timeout', 'true', 'false', 'null', '__proto__', 'prototype', 'constructor',
]);

export class FlowError extends Error {
  readonly diagnostic: FlowDiagnostic;

  constructor(code: string, message: string, span: FlowSpan) {
    super(`${span.start.line}:${span.start.column}: ${message}`);
    this.name = 'FlowError';
    this.diagnostic = { code, message, span };
  }
}

interface Token {
  kind: 'word' | 'number' | 'string' | 'symbol' | 'eof';
  text: string;
  value: string | number;
  span: FlowSpan;
}

function lex(source: string): Token[] {
  let offset = 0, line = 1, column = 1;
  const position = (): FlowPosition => ({ offset, line, column });
  const point = position();
  if (new TextEncoder().encode(source).length > MAX_FLOW_BYTES) {
    throw new FlowError('limit', 'Flow source is limited to 1 MiB.', { start: point, end: point });
  }
  const tokens: Token[] = [];
  const advance = (count: number) => {
    const text = source.slice(offset, offset + count);
    for (const character of text) {
      if (character === '\n') { line++; column = 1; } else column++;
    }
    offset += count;
  };
  while (offset < source.length) {
    const rest = source.slice(offset);
    const whitespace = /^[\s\uFEFF]+/.exec(rest);
    if (whitespace) { advance(whitespace[0].length); continue; }
    if (rest.startsWith('//')) {
      const end = rest.indexOf('\n');
      advance(end < 0 ? rest.length : end);
      continue;
    }
    const start = position();
    let kind: Token['kind'], text: string, value: string | number;
    if (rest[0] === '"') {
      const string = /^"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/.exec(rest);
      if (!string) throw new FlowError('syntax', 'Expected a JSON-style double-quoted string.', { start, end: start });
      kind = 'string';
      text = string[0];
      value = JSON.parse(text) as string;
    } else {
      const number = /^(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest);
      const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
      const symbol = /^(?:==|!=|<=|>=|&&|\|\||\?\?|[{}()[\],;:.?=+\-*/%!<>])/.exec(rest);
      if (number) {
        kind = 'number';
        text = number[0];
        value = Number(text);
        if (!Number.isFinite(value)) throw new FlowError('number', 'Numbers must be finite.', { start, end: start });
      } else if (word) {
        kind = 'word'; text = value = word[0];
      } else if (symbol) {
        kind = 'symbol'; text = value = symbol[0];
      } else throw new FlowError('syntax', `Unexpected character ${JSON.stringify(rest[0])}.`, { start, end: start });
    }
    advance(text.length);
    tokens.push({ kind, text, value, span: { start, end: position() } });
    if (tokens.length > MAX_TOKENS) throw new FlowError('limit', 'Flow source has too many tokens (maximum 20,000).', tokens[tokens.length - 1].span);
  }
  tokens.push({ kind: 'eof', text: '', value: '', span: { start: position(), end: position() } });
  return tokens;
}

const precedence: Readonly<Record<string, number>> = {
  '??': 1, '||': 2, '&&': 3, '==': 4, '!=': 4, '<': 5, '<=': 5, '>': 5, '>=': 5,
  '+': 6, '-': 6, '*': 7, '/': 7, '%': 7,
};

class Parser {
  private index = 0;
  private blockDepth = 0;
  private steps = 0;
  private expressionDepths = new WeakMap<FlowExpression, number>();

  constructor(private tokens: Token[]) {}

  private get token() { return this.tokens[this.index]; }
  private is(text: string) { return this.token.kind !== 'string' && this.token.text === text; }
  private take() { return this.tokens[this.index++]; }
  private accept(text: string) { if (!this.is(text)) return false; this.take(); return true; }
  private fail(message: string, code = 'syntax', span = this.token.span): never { throw new FlowError(code, message, span); }
  private expect(text: string) {
    if (!this.is(text)) this.fail(`Expected "${text}", found ${this.token.text ? JSON.stringify(this.token.text) : 'end of file'}.`);
    return this.take();
  }
  private span(start: FlowPosition): FlowSpan {
    return { start, end: this.tokens[this.index - 1].span.end };
  }
  private identifier() {
    if (this.token.kind !== 'word' || reserved.has(this.token.text)) this.fail('Expected a non-reserved identifier.');
    if (this.token.text.length > 128) this.fail('Identifiers are limited to 128 ASCII characters.', 'limit');
    return this.take().text;
  }
  private integer(max: number, min: number) {
    if (this.token.kind !== 'number' || !/^\d+$/.test(this.token.text)
      || !Number.isSafeInteger(this.token.value) || Number(this.token.value) < min || Number(this.token.value) > max) {
      this.fail(`Expected an integer from ${min} to ${max}.`, 'limit');
    }
    return Number(this.take().value);
  }

  parse(): FlowDocument {
    const start = this.token.span.start;
    this.expect('flow');
    if (!this.is('1')) this.fail('Unsupported Flow version; expected flow 1;', 'version');
    this.take();
    this.expect(';');
    this.expect('entry');
    const entry = this.identifier();
    this.expect(';');
    const workflows: FlowWorkflow[] = [];
    while (this.token.kind !== 'eof') {
      const begin = this.token.span.start;
      this.expect('workflow');
      const name = this.identifier();
      this.expect('(');
      const parameters: string[] = [];
      if (!this.is(')')) {
        do { parameters.push(this.identifier()); } while (this.accept(','));
      }
      this.expect(')');
      const body = this.block();
      workflows.push({ name, parameters, body, span: this.span(begin) });
      if (workflows.length > 100) this.fail('At most 100 workflows are allowed.', 'limit');
    }
    if (!workflows.length) this.fail('Declare at least one workflow.');
    return { version: 1, entry, workflows, span: this.span(start) };
  }

  parseExpression(): FlowExpression {
    const result = this.expression();
    if (this.token.kind !== 'eof') this.fail('Expected a single expression.');
    return result;
  }

  private block(): FlowBlock {
    const start = this.expect('{').span.start;
    if (++this.blockDepth > MAX_DEPTH) this.fail('Block nesting exceeds 48 levels.', 'limit');
    const steps: FlowStep<FlowBlock>[] = [];
    while (!this.is('yield')) {
      if (this.is('}') || this.token.kind === 'eof') this.fail('Every block must end with yield expression;');
      if (++this.steps > MAX_STEPS) this.fail('At most 400 steps/branches are allowed.', 'limit');
      steps.push(this.step());
    }
    const yieldSpan = this.expect('yield').span;
    const result = this.expression();
    this.expect(';');
    this.expect('}');
    this.blockDepth--;
    return { steps, result, span: this.span(start), yieldSpan };
  }

  private policy(): Partial<FlowPolicy> {
    const result: Partial<FlowPolicy> = {};
    while (this.is('retry') || this.is('backoff') || this.is('timeout')) {
      const name = this.take().text;
      const key = name === 'retry' ? 'retries' : name === 'backoff' ? 'backoffMs' : 'timeoutMs';
      if (result[key] !== undefined) this.fail(`Duplicate ${name} option.`);
      result[key] = this.integer(name === 'retry' ? 10 : name === 'backoff' ? 3600000 : 86400000, name === 'timeout' ? 1 : 0);
    }
    if (result.backoffMs !== undefined && !result.retries) this.fail('backoff requires retry greater than zero.');
    return result;
  }

  private step(): FlowStep<FlowBlock> {
    const start = this.token.span.start;
    const kind = this.take().text;
    if (!['let', 'task', 'call', 'sequence', 'parallel', 'if', 'for', 'while', 'try'].includes(kind)) {
      this.fail(`Unknown step "${kind}".`, 'syntax', this.span(start));
    }
    const name = this.identifier();
    const nameSpan = this.tokens[this.index - 1].span;
    if (kind === 'let') {
      this.expect('=');
      const value = this.expression();
      this.expect(';');
      return { kind, name, nameSpan, value, span: this.span(start) };
    }
    if (kind === 'task' || kind === 'call') {
      this.expect('=');
      let target: string;
      if (kind === 'task') {
        if (this.token.kind !== 'string' || !String(this.token.value).trim()) this.fail('A task target must be a non-empty quoted tool identifier.');
        target = String(this.take().value);
        if (target.length > 200) this.fail('Tool identifiers are limited to 200 characters.', 'limit');
      } else target = this.identifier();
      this.expect('(');
      const args = this.expression();
      this.expect(')');
      const policy = this.policy();
      this.expect(';');
      return { kind, name, nameSpan, target, arguments: args, policy, span: this.span(start) };
    }
    if (kind === 'sequence') {
      return { kind, name, nameSpan, body: this.block(), span: this.span(start) };
    }
    if (kind === 'parallel') {
      this.expect('{');
      const branches: { name: string; body: FlowBlock; span: FlowSpan }[] = [];
      while (!this.is('}')) {
        const begin = this.expect('branch').span.start;
        const branchName = this.identifier();
        if (++this.steps > MAX_STEPS) this.fail('At most 400 steps/branches are allowed.', 'limit');
        branches.push({ name: branchName, body: this.block(), span: this.span(begin) });
      }
      this.expect('}');
      if (branches.length < 2) this.fail('parallel requires at least two branches.');
      return { kind, name, nameSpan, branches, span: this.span(start) };
    }
    if (kind === 'if') {
      this.expect('(');
      const condition = this.expression();
      this.expect(')');
      const then = this.block();
      this.expect('else');
      return { kind, name, nameSpan, condition, then, else: this.block(), span: this.span(start) };
    }
    if (kind === 'for') {
      this.expect('(');
      const item = this.identifier();
      this.expect('in');
      const iterable = this.expression();
      this.expect(')');
      this.expect('limit');
      const limit = this.integer(10000, 1);
      const limitSpan = this.tokens[this.index - 1].span;
      return { kind, name, nameSpan, item, iterable, limit, limitSpan, body: this.block(), span: this.span(start) };
    }
    if (kind === 'while') {
      this.expect('(');
      const state = this.identifier();
      this.expect('=');
      const initial = this.expression();
      this.expect(';');
      const condition = this.expression();
      this.expect(')');
      this.expect('limit');
      const limit = this.integer(10000, 1);
      const limitSpan = this.tokens[this.index - 1].span;
      return { kind, name, nameSpan, state, initial, condition, limit, limitSpan, body: this.block(), span: this.span(start) };
    }
    const body = this.block();
    this.expect('catch');
    this.expect('(');
    const error = this.identifier();
    this.expect(')');
    return { kind: 'try', name, nameSpan, body, error, catch: this.block(), span: this.span(start) };
  }

  private node(expression: FlowExpression, children: FlowExpression[] = []): FlowExpression {
    const depth = 1 + Math.max(0, ...children.map(child => this.expressionDepths.get(child) ?? 0));
    if (depth > MAX_DEPTH) this.fail('Expression nesting exceeds 48 levels.', 'limit', expression.span);
    this.expressionDepths.set(expression, depth);
    return expression;
  }

  private expression(min = 0, depth = 0): FlowExpression {
    if (depth > MAX_DEPTH) this.fail('Expression nesting exceeds 48 levels.', 'limit');
    const start = this.token.span.start;
    let left: FlowExpression;
    if (this.is('!') || this.is('-') || this.is('+')) {
      const operator = this.take().text;
      const operand = this.expression(8, depth + 1);
      left = this.node({ kind: 'unary', operator, operand, span: this.span(start) }, [operand]);
    } else if (this.accept('(')) {
      left = this.expression(0, depth + 1);
      this.expect(')');
    } else if (this.accept('[')) {
      const items: FlowExpression[] = [];
      if (!this.is(']')) do { items.push(this.expression(0, depth + 1)); } while (this.accept(',') && !this.is(']'));
      this.expect(']');
      left = this.node({ kind: 'array', items, span: this.span(start) }, items);
    } else if (this.accept('{')) {
      const entries: { key: string; value: FlowExpression }[] = [];
      const keys = new Set<string>();
      if (!this.is('}')) do {
        if (this.token.kind !== 'word' && this.token.kind !== 'string') this.fail('Expected an object key.');
        const key = String(this.take().value);
        if (keys.has(key)) this.fail(`Duplicate object key "${key}".`);
        keys.add(key);
        this.expect(':');
        entries.push({ key, value: this.expression(0, depth + 1) });
      } while (this.accept(',') && !this.is('}'));
      this.expect('}');
      left = this.node({ kind: 'object', entries, span: this.span(start) }, entries.map(entry => entry.value));
    } else if (this.token.kind === 'string' || this.token.kind === 'number') {
      const value = this.take().value;
      left = this.node({ kind: 'literal', value, span: this.span(start) });
    } else if (this.is('true') || this.is('false') || this.is('null')) {
      const value = this.take().text;
      left = this.node({ kind: 'literal', value: value === 'null' ? null : value === 'true', span: this.span(start) });
    } else {
      const name = this.identifier();
      left = this.node({ kind: 'name', name, span: this.span(start) });
    }
    while (true) {
      if (this.accept('.')) {
        if (this.token.kind !== 'word') this.fail('Expected a property name.');
        const token = this.take();
        const property = this.node({ kind: 'literal', value: token.text, span: token.span });
        left = this.node({ kind: 'member', object: left, property, span: this.span(start) }, [left, property]);
      } else if (this.accept('[')) {
        const property = this.expression(0, depth + 1);
        this.expect(']');
        left = this.node({ kind: 'member', object: left, property, span: this.span(start) }, [left, property]);
      } else break;
    }
    while (this.token.kind === 'symbol' && (precedence[this.token.text] ?? -1) >= min) {
      const operator = this.take().text;
      const right = this.expression(precedence[operator] + 1, depth + 1);
      left = this.node({ kind: 'binary', operator, left, right, span: this.span(start) }, [left, right]);
    }
    if (min === 0 && this.accept('?')) {
      const then = this.expression(0, depth + 1);
      this.expect(':');
      const otherwise = this.expression(0, depth + 1);
      left = this.node({ kind: 'conditional', condition: left, then, else: otherwise, span: this.span(start) }, [left, then, otherwise]);
    }
    return left;
  }
}

/** Parse syntax only. compileFlow also checks references and lowers a validated plan. */
export function parseFlow(source: string): FlowDocument {
  return new Parser(lex(source)).parse();
}

export function parseFlowExpression(source: string): FlowExpression {
  return new Parser(lex(source)).parseExpression();
}

function validate(document: FlowDocument) {
  const fail = (message: string, span: FlowSpan): never => { throw new FlowError('semantic', message, span); };
  const workflows = new Map<string, FlowWorkflow>();
  const calls = new Map<string, Set<string>>();
  for (const workflow of document.workflows) {
    if (workflows.has(workflow.name)) fail(`Duplicate workflow "${workflow.name}".`, workflow.span);
    workflows.set(workflow.name, workflow);
    calls.set(workflow.name, new Set());
  }
  if (!workflows.has(document.entry)) fail(`Unknown entry workflow "${document.entry}".`, document.span);
  const bind = (scope: Set<string>, name: string, span: FlowSpan) => {
    if (scope.has(name)) fail(`Duplicate or shadowed binding "${name}".`, span);
    scope.add(name);
  };
  const expression = (value: FlowExpression, scope: Set<string>): void => {
    switch (value.kind) {
      case 'name':
        if (!scope.has(value.name)) fail(`Unknown or unavailable binding "${value.name}".`, value.span);
        break;
      case 'array': value.items.forEach(item => expression(item, scope)); break;
      case 'object': value.entries.forEach(entry => expression(entry.value, scope)); break;
      case 'member': expression(value.object, scope); expression(value.property, scope); break;
      case 'unary': expression(value.operand, scope); break;
      case 'binary': expression(value.left, scope); expression(value.right, scope); break;
      case 'conditional': expression(value.condition, scope); expression(value.then, scope); expression(value.else, scope); break;
    }
  };
  const block = (value: FlowBlock, outer: Set<string>, workflow: string): void => {
    const scope = new Set(outer);
    for (const step of value.steps) {
      if (scope.has(step.name)) fail(`Duplicate or shadowed binding "${step.name}".`, step.span);
      switch (step.kind) {
        case 'let': expression(step.value, scope); break;
        case 'task':
        case 'call': {
          expression(step.arguments, scope);
          if (step.arguments.kind !== 'object') fail('Task and workflow arguments must be an object literal.', step.arguments.span);
          if (step.kind === 'call' && step.arguments.kind === 'object') {
            const target = workflows.get(step.target);
            if (!target) fail(`Unknown workflow "${step.target}".`, step.span);
            const keys = step.arguments.entries.map(entry => entry.key);
            if (target && (keys.length !== target.parameters.length || target.parameters.some(name => !keys.includes(name)))) {
              fail(`Arguments for "${step.target}" must match its parameters: ${target.parameters.join(', ') || '(none)'}.`, step.arguments.span);
            }
            calls.get(workflow)!.add(step.target);
          }
          break;
        }
        case 'sequence': block(step.body, scope, workflow); break;
        case 'parallel': {
          const names = new Set<string>();
          for (const branch of step.branches) {
            if (names.has(branch.name)) fail(`Duplicate branch "${branch.name}".`, branch.span);
            names.add(branch.name);
            block(branch.body, scope, workflow);
          }
          break;
        }
        case 'if': expression(step.condition, scope); block(step.then, scope, workflow); block(step.else, scope, workflow); break;
        case 'for': {
          expression(step.iterable, scope);
          const inner = new Set(scope);
          bind(inner, step.item, step.span);
          block(step.body, inner, workflow);
          break;
        }
        case 'while': {
          expression(step.initial, scope);
          const inner = new Set(scope);
          bind(inner, step.state, step.span);
          expression(step.condition, inner);
          block(step.body, inner, workflow);
          break;
        }
        case 'try': {
          block(step.body, scope, workflow);
          const inner = new Set(scope);
          bind(inner, step.error, step.span);
          block(step.catch, inner, workflow);
          break;
        }
      }
      bind(scope, step.name, step.span);
    }
    expression(value.result, scope);
  };
  for (const workflow of document.workflows) {
    const scope = new Set<string>();
    workflow.parameters.forEach(name => bind(scope, name, workflow.span));
    block(workflow.body, scope, workflow.name);
  }
  const visiting = new Set<string>(), visited = new Set<string>();
  const visit = (name: string) => {
    if (visiting.has(name)) fail(`Recursive workflow calls are not supported ("${name}").`, workflows.get(name)!.span);
    if (visited.has(name)) return;
    visiting.add(name);
    calls.get(name)!.forEach(visit);
    visiting.delete(name);
    visited.add(name);
  };
  document.workflows.forEach(workflow => visit(workflow.name));
}

function compileBlock(block: FlowBlock, prefix: string): FlowPlanBlock {
  const steps = block.steps.map((step, index): FlowPlanStep => {
    const id = `${prefix}.${index + 1}`;
    switch (step.kind) {
      case 'task':
      case 'call': return { ...step, id, policy: { retries: 0, backoffMs: 0, timeoutMs: 60000, ...step.policy } };
      case 'sequence': return { ...step, id, body: compileBlock(step.body, id) };
      case 'parallel': return { ...step, id, branches: step.branches.map((branch, branchIndex) => ({
        ...branch, body: compileBlock(branch.body, `${id}.b${branchIndex + 1}`),
      })) };
      case 'if': return { ...step, id, then: compileBlock(step.then, `${id}.then`), else: compileBlock(step.else, `${id}.else`) };
      case 'for':
      case 'while': return { ...step, id, body: compileBlock(step.body, `${id}.body`) };
      case 'try': return { ...step, id, body: compileBlock(step.body, `${id}.try`), catch: compileBlock(step.catch, `${id}.catch`) };
      default: return { ...step, id };
    }
  });
  return { ...block, steps };
}

function graphFor(workflow: FlowPlan['workflows'][number], prefix: string): FlowGraph {
  const graph: FlowGraph = { workflow: workflow.name, nodes: [], edges: [] };
  const node = (id: string, kind: string, label: string, span: FlowSpan) => {
    graph.nodes.push({ id, kind, label, span });
    return id;
  };
  const edge = (from: string, to: string, kind: FlowGraphEdge['kind'] = 'next') => graph.edges.push({ from, to, kind });
  const block = (body: FlowPlanBlock, start: string, resultId: string, handler?: string): string => {
    let tail = start;
    for (const step of body.steps) {
      const label = `${step.kind} ${step.name}${step.kind === 'task' || step.kind === 'call' ? `: ${step.target}` : ''}`;
      const head = node(step.id, step.kind, label, step.span);
      edge(tail, head);
      if (handler) edge(head, handler, 'error');
      if (step.kind === 'let' || step.kind === 'task' || step.kind === 'call') { tail = head; continue; }
      const join = node(`${step.id}.end`, 'join', `${step.name} result`, step.span);
      switch (step.kind) {
        case 'sequence': edge(block(step.body, head, `${step.id}.yield`, handler), join); break;
        case 'parallel':
          step.branches.forEach((branch, index) => {
            const entry = node(`${step.id}.branch${index + 1}`, 'branch', branch.name, branch.span);
            edge(head, entry, 'branch');
            edge(block(branch.body, entry, `${entry}.yield`, handler), join, 'join');
          });
          break;
        case 'if':
          for (const choice of ['then', 'else'] as const) {
            const entry = node(`${step.id}.${choice}`, 'branch', choice, step.span);
            edge(head, entry, choice === 'then' ? 'true' : 'false');
            edge(block(step[choice], entry, `${entry}.yield`, handler), join);
          }
          break;
        case 'for':
        case 'while': {
          const entry = node(`${step.id}.body`, 'branch', `iteration (limit ${step.limit})`, step.span);
          edge(head, entry, 'true');
          edge(block(step.body, entry, `${step.id}.yield`, handler), head, 'repeat');
          edge(head, join, 'done');
          break;
        }
        case 'try': {
          const caught = node(`${step.id}.catch`, 'catch', `catch ${step.error}`, step.span);
          edge(block(step.body, head, `${step.id}.try.yield`, caught), join);
          edge(block(step.catch, caught, `${step.id}.catch.yield`, handler), join);
          break;
        }
      }
      tail = join;
    }
    const result = node(resultId, 'yield', 'yield', body.result.span);
    edge(tail, result);
    if (handler) edge(result, handler, 'error');
    return result;
  };
  const start = node(`${prefix}.start`, 'start', workflow.name, workflow.span);
  const end = node(`${prefix}.end`, 'end', 'return', workflow.span);
  edge(block(workflow.body, start, `${prefix}.yield`), end);
  return graph;
}

/** Compile a deterministic, data-only execution plan. This never evaluates expressions or invokes tools. */
export function compileFlow(source: string): FlowPlan {
  const document = parseFlow(source);
  validate(document);
  const workflows = document.workflows.map((workflow, index) => ({
    ...workflow, body: compileBlock(workflow.body, `w${index + 1}`),
  }));
  return { schema: 'flow-plan/1', entry: document.entry, workflows,
    graphs: workflows.map((workflow, index) => graphFor(workflow, `w${index + 1}`)) };
}
