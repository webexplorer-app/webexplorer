export interface FlowPosition {
  offset: number;
  line: number;
  column: number;
}

export interface FlowSpan {
  start: FlowPosition;
  end: FlowPosition;
}

export interface FlowDiagnostic {
  code: string;
  message: string;
  span: FlowSpan;
}

type Located<T> = T & { span: FlowSpan };

export type FlowExpression = Located<
  | { kind: 'literal'; value: string | number | boolean | null }
  | { kind: 'name'; name: string }
  | { kind: 'array'; items: FlowExpression[] }
  | { kind: 'object'; entries: { key: string; value: FlowExpression }[] }
  | { kind: 'member'; object: FlowExpression; property: FlowExpression }
  | { kind: 'unary'; operator: string; operand: FlowExpression }
  | { kind: 'binary'; operator: string; left: FlowExpression; right: FlowExpression }
  | { kind: 'conditional'; condition: FlowExpression; then: FlowExpression; else: FlowExpression }
>;

export interface FlowPolicy {
  retries: number;
  backoffMs: number;
  timeoutMs: number;
}

export type FlowStep<Block, Policy = Partial<FlowPolicy>> = Located<
  | { kind: 'let'; name: string; value: FlowExpression }
  | { kind: 'task'; name: string; target: string; arguments: FlowExpression; policy: Policy }
  | { kind: 'call'; name: string; target: string; arguments: FlowExpression; policy: Policy }
  | { kind: 'sequence'; name: string; body: Block }
  | { kind: 'parallel'; name: string; branches: Located<{ name: string; body: Block }>[] }
  | { kind: 'if'; name: string; condition: FlowExpression; then: Block; else: Block }
  | { kind: 'for'; name: string; item: string; iterable: FlowExpression; limit: number; limitSpan: FlowSpan; body: Block }
  | { kind: 'while'; name: string; state: string; initial: FlowExpression; condition: FlowExpression; limit: number; limitSpan: FlowSpan; body: Block }
  | { kind: 'try'; name: string; body: Block; error: string; catch: Block }
> & { nameSpan: FlowSpan };

export interface FlowBlock {
  steps: FlowStep<FlowBlock>[];
  result: FlowExpression;
  span: FlowSpan;
  yieldSpan: FlowSpan;
}

export interface FlowWorkflow {
  name: string;
  parameters: string[];
  body: FlowBlock;
  span: FlowSpan;
}

export interface FlowDocument {
  version: 1;
  entry: string;
  workflows: FlowWorkflow[];
  span: FlowSpan;
}

export type FlowPlanStep = FlowStep<FlowPlanBlock, FlowPolicy> & { id: string };

export interface FlowPlanBlock {
  steps: FlowPlanStep[];
  result: FlowExpression;
  span: FlowSpan;
  yieldSpan: FlowSpan;
}

export interface FlowPlanWorkflow {
  name: string;
  parameters: string[];
  body: FlowPlanBlock;
  span: FlowSpan;
}

export interface FlowGraphNode {
  id: string;
  kind: string;
  label: string;
  span: FlowSpan;
}

export interface FlowGraphEdge {
  from: string;
  to: string;
  kind: 'next' | 'true' | 'false' | 'branch' | 'join' | 'repeat' | 'done' | 'error';
}

export interface FlowGraph {
  workflow: string;
  nodes: FlowGraphNode[];
  edges: FlowGraphEdge[];
}

export interface FlowPlan {
  schema: 'flow-plan/1';
  entry: string;
  workflows: FlowPlanWorkflow[];
  graphs: FlowGraph[];
}
