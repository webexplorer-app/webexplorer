import { getBundle, t } from './Localization';
import { defaultPlanInstructions } from './plan-editing';
import { PlanError, type PlanKind, type PlanNode } from './plan';
import type { PlanDiagramLabels } from './plan-types';

export function planKindLabel(kind: PlanKind): string {
  return t(`plan-kind-${kind}`, kind);
}

export function planNodeLabel(node: Pick<PlanNode, 'kind' | 'instruction'>): string {
  return node.instruction.split('\n').find(line => line.trim())?.trim() ?? planKindLabel(node.kind);
}

export function planErrorMessage(error: unknown): string {
  if (!(error instanceof PlanError) || !error.messageKey) return error instanceof Error ? error.message : String(error);
  const bundle = getBundle();
  const message = bundle.getMessage(error.messageKey);
  const text = message?.value ? bundle.formatPattern(message.value, error.messageArgs) : error.diagnostic.message;
  const { line, column } = error.diagnostic.span.start;
  return `${line}:${column}: ${text}`;
}

export function localizedPlanInstructions(): typeof defaultPlanInstructions {
  return {
    step: t('plan-default-step', defaultPlanInstructions.step),
  };
}

export const localizedPlanDiagramLabels: PlanDiagramLabels = {
  node(node) {
    return node.kind === 'sequence' || node.kind === 'unordered' ? `${planKindLabel(node.kind)}\n${node.label}` : node.label;
  },
  edge: edge => edge.kind === 'ordered' ? String(edge.index + 1) : t('plan-kind-unordered', 'Any order'),
};
