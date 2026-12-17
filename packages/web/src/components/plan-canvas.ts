import { Graph } from '@antv/x6';
import { content as canvasStyles } from '@antv/x6/es/style/raw';
import { graphlib, layout, type GraphLabel, type NodeLabel, type EdgeLabel } from '@dagrejs/dagre';
import type { PlanGraph, PlanDiagramLabels } from '../common/plan-types';

const stylesheet = new CSSStyleSheet();
stylesheet.replaceSync(canvasStyles);

interface PlanCanvasViewport {
  zoom: number;
  position: { tx: number; ty: number };
}

export class PlanCanvas {
  readonly graph: Graph;
  private resizeObserver: ResizeObserver | null = null;
  private readonly rootId: string;

  constructor(
    container: HTMLElement, frame: HTMLElement, plan: PlanGraph,
    labels: PlanDiagramLabels, dark: boolean, viewport?: PlanCanvasViewport,
  ) {
    if (!plan.nodes.length) throw new Error('A Plan diagram must have a goal.');
    this.rootId = plan.nodes[0].id;
    this.graph = createGraph(container, plan, labels, dark);
    try {
      if (viewport) {
        this.graph.zoomTo(viewport.zoom);
        this.graph.translate(viewport.position.tx, viewport.position.ty);
      }
      let needsFit = !viewport;
      const resize = () => {
        if (frame.clientWidth > 0 && frame.clientHeight > 0) {
          this.graph.resize(frame.clientWidth, frame.clientHeight);
          if (needsFit) {
            needsFit = false;
            this.fit();
          }
        }
      };
      resize();
      this.resizeObserver = new ResizeObserver(resize);
      this.resizeObserver.observe(frame);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  get viewport(): PlanCanvasViewport {
    return { zoom: this.graph.zoom(), position: this.graph.translate() };
  }

  zoomBy(factor: number) {
    this.graph.zoomTo(Math.min(4, Math.max(0.25, this.graph.zoom() * factor)));
  }

  fit() {
    this.graph.zoomToFit({ padding: 24, minScale: 0.25, maxScale: 1 });
    this.graph.centerContent();
  }

  reset() {
    this.graph.zoomTo(1);
    this.graph.centerCell(this.graph.getCellById(this.rootId));
  }

  navigate(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40],
    };
    if (moves[event.key]) this.graph.translateBy(...moves[event.key]);
    else if (event.key === '+' || event.key === '=') this.zoomBy(1.25);
    else if (event.key === '-') this.zoomBy(0.8);
    else if (event.key === 'Home') this.fit();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  dispose() {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.graph.dispose();
  }
}

function createGraph(
  container: HTMLElement, plan: PlanGraph, labels: PlanDiagramLabels, dark: boolean,
): Graph {
  const root = container.getRootNode();
  if (root instanceof ShadowRoot && !root.adoptedStyleSheets.includes(stylesheet)) {
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, stylesheet];
  }
  const positions = new graphlib.Graph<GraphLabel, NodeLabel, EdgeLabel>();
  positions.setGraph({ rankdir: 'TB', nodesep: 32, ranksep: 64, marginx: 24, marginy: 24 });
  for (const node of plan.nodes) positions.setNode(node.id, { width: 240, height: 88 });
  for (const edge of plan.edges) positions.setEdge(edge.from, edge.to, { width: 100, height: 20 });
  const children = new Map<string, string[]>();
  for (const edge of plan.edges) {
    const siblings = children.get(edge.from) ?? [];
    siblings.push(edge.to);
    children.set(edge.from, siblings);
  }
  layout(positions, {
    constraints: [...children.values()].flatMap(siblings =>
      siblings.slice(1).map((right, index) => ({ left: siblings[index], right }))),
  });
  const color = dark ? '#eeeeee' : '#222222';
  const border = dark ? '#999999' : '#666666';
  const nodes = plan.nodes.map(node => {
    const position = positions.node(node.id);
    if (position.x === undefined || position.y === undefined) throw new Error('Plan layout did not position a step.');
    return {
      id: node.id, shape: 'rect',
      x: position.x - position.width / 2, y: position.y - position.height / 2,
      width: position.width, height: position.height, label: labels.node(node),
      attrs: {
        root: { role: 'img', 'aria-label': labels.node(node) },
        body: { rx: 8, ry: 8, fill: dark ? '#252525' : '#f5f5f5', stroke: border },
        label: { fill: color, fontSize: 14, fontFamily: 'system-ui, sans-serif',
          textWrap: { width: -24, height: -16, ellipsis: true } },
      },
    };
  });
  const edges = plan.edges.map((edge, index) => ({
    id: `edge${index}`, source: edge.from, target: edge.to,
    vertices: positions.edge(edge.from, edge.to).points?.slice(1, -1),
    connector: { name: 'rounded' },
    attrs: { line: { stroke: border, strokeDasharray: edge.kind === 'ordered' ? '' : '6 4',
      targetMarker: { name: 'block', width: 8, height: 6 } } },
    labels: [{ attrs: {
      label: { text: labels.edge(edge), fill: color, fontSize: 12, fontFamily: 'system-ui, sans-serif' },
      body: { fill: dark ? '#111111' : '#ffffff' },
    } }],
  }));
  const graph = new Graph({
    container, width: container.clientWidth, height: container.clientHeight,
    async: false, interacting: false, panning: true,
    mousewheel: { enabled: true, modifiers: ['ctrl', 'meta'], minScale: 0.25, maxScale: 4 },
    scaling: { min: 0.25, max: 4 },
  });
  try {
    graph.fromJSON({ nodes, edges });
    return graph;
  } catch (error) {
    graph.dispose();
    throw error;
  }
}
