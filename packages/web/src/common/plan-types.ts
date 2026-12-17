export interface PlanPosition {
  offset: number;
  line: number;
  column: number;
}

export interface PlanSpan {
  start: PlanPosition;
  end: PlanPosition;
}

export interface PlanDiagnostic {
  code: string;
  message: string;
  span: PlanSpan;
}

export type PlanOrder = 'ordered' | 'unordered';
export type PlanKind = 'step' | 'sequence' | 'unordered';

export interface PlanNode {
  kind: PlanKind;
  id: string;
  instruction: string;
  notes: string;
  order: PlanOrder;
  children: PlanNode[];
  span: PlanSpan;
  indent: number;
}

export interface PlanDocument {
  version: 1;
  root: PlanNode;
  span: PlanSpan;
}

export interface PlanGraphNode {
  id: string;
  kind: string;
  label: string;
  span: PlanSpan;
}

export interface PlanGraphEdge {
  from: string;
  to: string;
  kind: PlanOrder;
  index: number;
}

export interface PlanGraph {
  nodes: PlanGraphNode[];
  edges: PlanGraphEdge[];
}

export interface PlanDiagramLabels {
  node: (node: PlanGraphNode) => string;
  edge: (edge: PlanGraphEdge) => string;
}

export interface CompiledPlan {
  schema: 'plan/1';
  root: PlanNode;
  graph: PlanGraph;
}
