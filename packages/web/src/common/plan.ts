import { commonmarkLanguage } from '@codemirror/lang-markdown';
import type {
  CompiledPlan, PlanDiagnostic, PlanDocument, PlanGraph,
  PlanNode, PlanOrder, PlanPosition, PlanSpan,
} from './plan-types';

export type * from './plan-types';
export const MAX_PLAN_BYTES = 1024 * 1024;
type MarkdownNode = ReturnType<typeof commonmarkLanguage.parser.parse>['topNode'];

export class PlanError extends Error {
  readonly diagnostic: PlanDiagnostic;
  constructor(code: string, message: string, span: PlanSpan,
    readonly messageKey?: string, readonly messageArgs?: Record<string, string>) {
    super(`${span.start.line}:${span.start.column}: ${message}`);
    this.name = 'PlanError';
    this.diagnostic = { code, message, span };
  }
}

class Parser {
  private starts = [0];
  private count = 1;
  private bom: number;

  constructor(private source: string) {
    this.bom = source.startsWith('\uFEFF') ? 1 : 0;
    if (new TextEncoder().encode(source).length > MAX_PLAN_BYTES) {
      this.fail('plan-size-limit', 'Plan source is limited to 1 MiB.', 0);
    }
    for (let i = 0; i < source.length; i++) if (source[i] === '\n') this.starts.push(i + 1);
    if (this.starts.length - (source.endsWith('\n') ? 1 : 0) > 20000) {
      this.fail('plan-error-lines', 'This plan is too long; use at most 20,000 lines.', 0);
    }
  }

  private position(offset: number): PlanPosition {
    let low = 0, high = this.starts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (this.starts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return { offset, line: low + 1, column: [...this.source.slice(this.starts[low], offset)].length + 1 };
  }

  private span(start: number, end: number): PlanSpan {
    return { start: this.position(start), end: this.position(end) };
  }

  private fail(key: string, message: string, offset: number): never {
    throw new PlanError('syntax', message, this.span(offset, offset), key);
  }

  private text(block: MarkdownNode, indent: number) {
    const from = block.from + this.bom, to = block.to + this.bom;
    const escapes: { from: number; to: number }[] = [];
    const cursor = block.cursor();
    while (cursor.next() && cursor.from < block.to) {
      if (cursor.name === 'Escape') escapes.push({ from: cursor.from + this.bom, to: cursor.to + this.bom });
    }
    let text = this.source.slice(from, to);
    for (const escape of escapes.reverse()) {
      text = text.slice(0, escape.from - from) + text.slice(escape.from - from + 1);
    }
    return text.replace(/\r\n/g, '\n').replace(/\r$/, '').split('\n')
      .map((line, index) => index && line.startsWith(' '.repeat(indent)) ? line.slice(indent) : line).join('\n');
  }

  private quote(block: MarkdownNode, indent: number) {
    const lines = this.source.slice(block.from + this.bom, block.to + this.bom).replace(/\r\n/g, '\n').replace(/\r$/, '').split('\n');
    return lines.map((line, index) => {
      if (index && line.startsWith(' '.repeat(indent))) line = line.slice(indent);
      return line.replace(/^> ?/, '');
    }).join('\n');
  }

  parse(): PlanDocument {
    const document = commonmarkLanguage.parser.parse(this.source.slice(this.bom)).topNode;
    const heading = document.firstChild;
    if (heading?.name !== 'ATXHeading1') this.fail('plan-error-markdown-root', 'Start with "# " followed by the goal of your plan.', this.bom);
    let title = this.text(heading, 0).replace(/^#(?:[ \t]+|$)/, '');
    if (heading.getChildren('HeaderMark').length > 1) title = title.replace(/[ \t]+#+[ \t]*$/, '');
    title = title.trim();
    if (!title) this.fail('plan-error-instruction-required', 'Describe what to do before continuing.', heading.from + this.bom);
    const root: PlanNode = {
      id: 'plan', kind: 'sequence', order: 'ordered', instruction: title, notes: '', children: [], indent: 0,
      span: this.span(heading.from + this.bom, this.source.length),
    };
    this.contents(heading.nextSibling, root, 1, 0);
    return { version: 1, root, span: this.span(0, this.source.length) };
  }

  private contents(block: MarkdownNode | null, node: PlanNode, depth: number, contentIndent: number) {
    const paragraphs: string[] = node.instruction ? [node.instruction] : [];
    const notes: string[] = [];
    let order: PlanOrder | undefined;
    for (; block; block = block.nextSibling) {
      if (block.name === 'ListMark') continue;
      if (block.name === 'Paragraph') paragraphs.push(this.text(block, contentIndent));
      else if (block.name === 'Blockquote') notes.push(this.quote(block, contentIndent));
      else if (block.name === 'OrderedList' || block.name === 'BulletList') {
        const nextOrder = block.name === 'OrderedList' ? 'ordered' : 'unordered';
        if (order && order !== nextOrder) this.fail('plan-error-markdown-mixed',
          'Use one list style for sibling steps. Nest a list to give a group a different order.', block.from + this.bom);
        order = nextOrder;
        node.order = order;
        for (let item = block.firstChild; item; item = item.nextSibling) {
          if (depth >= 48) this.fail('plan-error-depth', 'This plan has too many nested groups; use at most 48 levels.', item.from + this.bom);
          if (++this.count > 400) this.fail('plan-error-nodes', 'A plan can contain at most 400 steps and groups.', item.from + this.bom);
          const from = item.from + this.bom;
          const lineStart = this.source.lastIndexOf('\n', from - 1) + 1;
          const indent = from - lineStart;
          const mark = item.firstChild;
          const afterMark = (mark?.to ?? item.from) + this.bom;
          const padding = /^[ \t]+/.exec(this.source.slice(afterMark))?.[0] ?? '';
          if (this.source.slice(lineStart, from).includes('\t') || padding.includes('\t')) this.fail('plan-error-indent',
            'Use spaces, not tabs, to arrange the steps.', from);
          const to = item.to + this.bom;
          const newline = this.source.indexOf('\n', to);
          const end = newline < 0 ? this.source.length : newline + 1;
          const child: PlanNode = {
            id: node.id === 'plan' ? `step${node.children.length + 1}` : `${node.id}_${node.children.length + 1}`,
            kind: 'step', order: 'ordered', instruction: '', notes: '', children: [], indent,
            span: this.span(lineStart, end),
          };
          node.children.push(child);
          this.contents(item.firstChild, child, depth + 1, afterMark + padding.length - lineStart);
        }
      } else this.fail('plan-error-markdown-block',
        'Use a goal heading, paragraphs, lists, and quoted notes. Put examples or extra guidance in a quote.', block.from + this.bom);
    }
    node.instruction = paragraphs.join('\n\n');
    node.notes = notes.join('\n\n');
    if (!node.instruction.trim()) this.fail('plan-error-instruction-required', 'Describe what to do before continuing.', node.span.start.offset);
    node.kind = node.children.length || node.id === 'plan' ? node.order === 'ordered' ? 'sequence' : 'unordered' : 'step';
  }
}

export function parsePlan(source: string): PlanDocument {
  return new Parser(source).parse();
}

export function compilePlan(source: string): CompiledPlan {
  const { root } = parsePlan(source);
  const graph: PlanGraph = { nodes: [], edges: [] };
  const visit = (node: PlanNode) => {
    graph.nodes.push({ id: node.id, kind: node.kind, label: node.instruction, span: node.span });
    node.children.forEach((child, index) => {
      graph.edges.push({ from: node.id, to: child.id, kind: node.order, index });
      visit(child);
    });
  };
  visit(root);
  return { schema: 'plan/1', root, graph };
}
