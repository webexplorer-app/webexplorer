import type { FlowGraph } from './flow-types';

function quote(value: string) {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\x00-\x1f]/g, ' ')}"`;
}

/** Only generated node IDs and quoted labels enter DOT; source cannot set SVG attributes or links. */
export function flowDiagramDot(graph: FlowGraph, dark = false): string {
  const text = dark ? '#eeeeee' : '#222222';
  const surface = dark ? '#252525' : '#f5f5f5';
  const border = dark ? '#999999' : '#666666';
  const nodes = graph.nodes.map(node => {
    const shape = ['if', 'for', 'while'].includes(node.kind) ? 'diamond'
      : node.kind === 'start' || node.kind === 'end' ? 'oval' : 'box';
    return `${quote(node.id)} [label=${quote(node.label)}, shape=${shape}];`;
  });
  const edges = graph.edges.map(edge =>
    `${quote(edge.from)} -> ${quote(edge.to)} [label=${quote(edge.kind === 'next' ? '' : edge.kind)}${edge.kind === 'error' ? ', style=dashed, color="#cc5555"' : ''}];`);
  return `digraph Flow {
    graph [bgcolor="transparent", rankdir=TB, pad=0.25];
    node [fontname="sans-serif", fontsize=12, style="rounded,filled", fillcolor="${surface}", fontcolor="${text}", color="${border}"];
    edge [fontname="sans-serif", fontsize=10, fontcolor="${text}", color="${border}"];
    ${nodes.join('\n')}
    ${edges.join('\n')}
  }`;
}

export async function renderFlowDiagram(graph: FlowGraph, dark = false): Promise<string> {
  const { Graphviz } = await import('@hpcc-js/wasm-graphviz');
  const graphviz = await Graphviz.load();
  return graphviz.layout(flowDiagramDot(graph, dark), 'svg', 'dot');
}
