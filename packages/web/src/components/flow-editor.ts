import { css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { LocalizedLitElement } from './localized-element';
import { t } from '../common/Localization';
import {
  flowCallTarget, flowEditorModel, flowNodeFields, flowStepKinds, insertFlowBranch, insertFlowStep,
  moveFlowBranch, moveFlowStep, removeFlowBranch, removeFlowStep, renameFlowStep, updateFlowNode,
  type FlowBlockNode, type FlowEditorModel, type FlowEditorNode, type FlowStepKind,
} from '../common/flow-editing';
import { renderFlowDiagram } from '../common/flow-diagram';

const FLOW_NODE_DRAG_TYPE = 'application/x-webexplorer-flow-node';

@customElement('flow-editor')
export class FlowEditor extends LocalizedLitElement {
  static styles = css`
    :host { display: block; min-width: 0; }
    .flow-layout { display: grid; grid-template-columns: var(--palette-width, 200px) minmax(0, 1fr) var(--inspector-width, 320px); min-height: 65vh; align-items: stretch; }
    .flow-layout.palette-closed { --palette-width: 40px; }
    .flow-layout.panel-closed { --inspector-width: 40px; }
    .flow-layout > [hidden] { display: none; }
    .pane-rail { background: var(--background-alt, #fafafa); text-align: center; }
    .pane-rail button { --ui-control-padding: 0.5rem 0.25rem; writing-mode: vertical-rl; margin: 0.125rem; }
    .ui-viewer-panel { --ui-viewer-panel-width: 320px; }
    .flow-layout > .ui-viewer-panel { width: auto; max-width: none; }
    .palette { grid-column: 1; grid-row: 1; }
    .inspector { grid-column: 3; grid-row: 1; }
    .palette-items { display: grid; gap: 0.5rem; padding: 0.75rem; }
    .palette-node { display: flex; align-items: center; text-align: start; user-select: none; }
    .palette-node[draggable="true"] { cursor: grab; }
    .palette-hint { margin: 0; padding: 0.75rem; color: var(--text-secondary, #666); font-size: 0.875rem; overflow-wrap: anywhere; }
    @media (max-width: 60rem) {
      .flow-layout { grid-template-columns: minmax(0, 1fr); }
      .flow-layout > :is(.ui-viewer-panel, .pane-rail) { position: static; }
      .pane-rail button { --ui-control-padding: inherit; writing-mode: horizontal-tb; }
      .palette { grid-column: 1; grid-row: 1; }
      .palette-items { grid-template-columns: repeat(auto-fit, minmax(100px, 1fr)); }
      .flow-layout > .diagram { grid-column: 1; grid-row: 2; min-height: 320px; }
      .inspector { grid-column: 1; grid-row: 3; }
    }
    .fields { padding: 0.75rem; display: flex; flex-direction: column; gap: 0.75rem; }
    .properties { display: flex; flex-direction: column; gap: 0.75rem; }
    label { display: flex; flex-direction: column; gap: 0.25rem; min-width: 0; overflow-wrap: anywhere; }
    input, select, textarea { box-sizing: border-box; width: 100%; min-width: 0; }
    textarea { min-height: 6rem; resize: vertical; font-family: var(--font-mono, monospace); }
    .actions { display: flex; flex-wrap: wrap; gap: 0.25rem; }
    .actions button { min-width: 0; }
    .error, .status { padding: 0.75rem; overflow-wrap: anywhere; }
    .error { color: var(--error, #dc2626); }
    .diagram { grid-column: 2; grid-row: 1; position: relative; overflow: auto; min-width: 0; padding: 0.75rem; }
    .drop-hint { position: absolute; inset-block-start: 0; inset-inline: 0; padding: 0.5rem; pointer-events: none; background: var(--surface, #f5f5f5); color: var(--text, #333); }
    .diagram.drag-over { outline: 2px dashed var(--accent, #0066cc); outline-offset: -2px; }
    .diagram svg { max-width: 100%; min-width: 420px; height: auto; }
    .diagram g[role="button"] { cursor: pointer; }
    .diagram g[role="button"]:is(:focus, [aria-pressed="true"]) > :is(path, polygon, ellipse) {
      stroke: var(--accent, #0066cc); stroke-width: 3px;
    }
    h3 { margin: 0; font-size: 0.875rem; overflow-wrap: anywhere; }
  `;

  @property() source = '';
  @property({ type: Boolean }) darkMode = false;
  @state() private workflow = 0;
  @state() private selectedId = 'block:w1';
  @state() private showPanel = true;
  @state() private showPalette = true;
  @state() private fields: Record<string, string> = {};
  @state() private binding = '';
  @state() private newKind: FlowStepKind = 'task';
  @state() private error = '';
  @state() private diagramError = '';
  @state() private svg = '';
  @state() private dropHint = '';
  private model: FlowEditorModel | null = null;
  private revision = 0;
  private panelFocus: SVGElement | null = null;
  private dragging: { kind: FlowStepKind; source: string; workflow: number } | null = null;

  connectedCallback() {
    super.connectedCallback();
    if (this.hasUpdated) void this.draw();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.revision++;
    this.panelFocus = null;
    this.endDrag();
  }

  protected willUpdate(changed: Map<string, unknown>) {
    if (!changed.has('source')) return;
    try {
      this.model = flowEditorModel(this.source);
      this.workflow = Math.min(this.workflow, this.model.plan.workflows.length - 1);
      if (!this.hasUpdated) this.workflow = this.model.plan.workflows.findIndex(workflow => workflow.name === this.model!.plan.entry);
      if (!this.model.nodes.has(this.selectedId) || this.model.nodes.get(this.selectedId)?.workflow !== this.workflow) {
        this.selectedId = `block:w${this.workflow + 1}`;
      }
      this.resetFields();
      this.error = '';
    } catch (error) {
      this.model = null;
      this.error = error instanceof Error ? error.message : String(error);
    }
  }

  protected updated(changed: Map<string, unknown>) {
    if (changed.has('source') || changed.has('workflow') || changed.has('darkMode')) void this.draw();
    if (changed.has('svg') || changed.has('selectedId') || changed.has('showPanel')) {
      for (const element of this.renderRoot.querySelectorAll<SVGElement>('.diagram g.node')) {
        const graphId = element.querySelector('title')?.textContent ?? '';
        const id = this.model?.graphNodes.get(graphId);
        const node = id ? this.model?.nodes.get(id) : undefined;
        if (!node) continue;
        const kind = this.model?.plan.graphs[this.workflow].nodes.find(candidate => candidate.id === graphId)?.kind;
        const label = kind && ['yield', 'join', 'end'].includes(kind) ? `${node.label} (${kind})` : node.label;
        element.setAttribute('role', 'button');
        element.setAttribute('tabindex', '0');
        element.setAttribute('aria-label', `${t('toolbar-edit', 'Edit')} ${label}`);
        element.setAttribute('aria-pressed', String(id === this.selectedId && this.showPanel));
      }
    }
  }

  private get selected() { return this.model?.nodes.get(this.selectedId); }

  private insertionTarget(node = this.selected): { block: FlowBlockNode; index: number } | null {
    if (!node) return null;
    return node.kind === 'block' ? { block: node, index: node.block.steps.length } : { block: node.parent, index: node.index };
  }

  private canInsert(kind: FlowStepKind) {
    return !!this.model && (kind !== 'call' || !!flowCallTarget(this.model, this.workflow));
  }

  private insert(kind: FlowStepKind, target = this.insertionTarget()) {
    if (!this.model || !target || !this.canInsert(kind)) return;
    this.showPanel = true;
    this.commit(() => insertFlowStep(this.source, this.model!, target.block, kind, target.index),
      `step:${target.block.id.slice('block:'.length)}.${target.index + 1}`);
  }

  private startDrag(event: DragEvent, kind: FlowStepKind) {
    if (!event.dataTransfer || !this.canInsert(kind)) { event.preventDefault(); return; }
    this.dragging = { kind, source: this.source, workflow: this.workflow };
    event.dataTransfer.setData(FLOW_NODE_DRAG_TYPE, kind);
    event.dataTransfer.effectAllowed = 'copy';
  }

  private endDrag = () => {
    this.dragging = null;
    this.dropHint = '';
  };

  private dragTarget(event: DragEvent) {
    if (!this.dragging || this.dragging.source !== this.source || this.dragging.workflow !== this.workflow
      || !event.dataTransfer?.types.includes(FLOW_NODE_DRAG_TYPE)) return null;
    const element = event.target instanceof Element ? event.target.closest('g.node') : null;
    const id = this.model?.graphNodes.get(element?.querySelector('title')?.textContent ?? '');
    return this.insertionTarget(id ? this.model?.nodes.get(id) : this.selected);
  }

  private dragOver = (event: DragEvent) => {
    const target = this.dragTarget(event);
    if (!target || !event.dataTransfer) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    const step = target.block.block.steps[target.index];
    this.dropHint = step
      ? `${t('flow-drop-before', 'Insert before')}: ${step.kind} ${step.name}`
      : `${t('flow-drop-append', 'Append to block')}: ${target.block.label}`;
  };

  private drop = (event: DragEvent) => {
    const target = this.dragTarget(event);
    const kind = this.dragging?.kind;
    const transferred = event.dataTransfer?.getData(FLOW_NODE_DRAG_TYPE);
    this.endDrag();
    if (!target || !kind || transferred !== kind) return;
    event.preventDefault();
    event.stopPropagation();
    this.insert(kind, target);
  };

  private resetFields() {
    const node = this.selected;
    this.fields = node ? flowNodeFields(this.source, node) : {};
    this.binding = node?.kind === 'step' ? node.step.name : '';
  }

  private select(id: string) {
    this.selectedId = id;
    this.showPanel = true;
    this.resetFields();
    this.error = '';
  }

  private selectGraph = async (event: Event) => {
    if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return;
    const element = event.target instanceof Element ? event.target.closest<SVGElement>('g.node') : null;
    const id = this.model?.graphNodes.get(element?.querySelector('title')?.textContent ?? '');
    if (!element || !id) return;
    event.preventDefault();
    event.stopPropagation();
    this.panelFocus = element;
    this.select(id);
    await this.updateComplete;
    if (this.selectedId === id && this.showPanel && this.isConnected) {
      const target = this.renderRoot.querySelector<HTMLElement>('.properties :is(input, textarea)')
        ?? this.renderRoot.querySelector<HTMLElement>('.fields select');
      target?.focus();
    }
  };

  private closePanel = () => {
    this.showPanel = false;
    const target = this.panelFocus?.isConnected ? this.panelFocus
      : this.renderRoot.querySelector<SVGElement>('.diagram g[aria-pressed="true"]')
        ?? this.renderRoot.querySelector<SVGElement>('.diagram g[role="button"]');
    target?.focus();
  };

  private collapsePalette = async () => {
    this.showPalette = false;
    this.endDrag();
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLButtonElement>('.palette.pane-rail button')?.focus();
  };

  private expandPane = async (pane: 'palette' | 'inspector') => {
    if (pane === 'palette') this.showPalette = true;
    else this.showPanel = true;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLButtonElement>(`aside.${pane} .ui-viewer-panel-header button`)?.focus();
  };

  private async draw() {
    const revision = ++this.revision;
    const graph = this.model?.plan.graphs[this.workflow];
    this.svg = this.diagramError = '';
    if (!graph) return;
    try {
      const svg = await renderFlowDiagram(graph, this.darkMode);
      if (revision !== this.revision || !this.isConnected) return;
      this.svg = svg;
    } catch (error) {
      if (revision === this.revision) this.diagramError = error instanceof Error ? error.message : String(error);
    }
  }

  private commit(operation: () => string, selectedId = this.selectedId) {
    try {
      const source = operation();
      this.selectedId = selectedId;
      this.error = '';
      if (source !== this.source) this.dispatchEvent(new CustomEvent('flow-source-change', {
        detail: source, bubbles: true, composed: true,
      }));
    } catch (error) { this.error = error instanceof Error ? error.message : String(error); }
  }

  private field(key: string, label: string, multiline = false) {
    const input = (event: Event) => { this.fields = { ...this.fields, [key]: (event.target as HTMLInputElement).value }; };
    return html`<label>${label}${multiline
      ? html`<textarea class="ui-control" .value=${this.fields[key] ?? ''} @input=${input}></textarea>`
      : html`<input class="ui-control" .value=${this.fields[key] ?? ''} @input=${input}>`}</label>`;
  }

  private properties(node: FlowEditorNode) {
    if (node.kind === 'block') return this.field('result', t('flow-yield', 'Yield expression'), true);
    const step = node.step;
    switch (step.kind) {
      case 'let': return this.field('value', t('flow-value', 'Value expression'), true);
      case 'task':
      case 'call': return html`
        ${this.field('target', step.kind === 'task' ? t('flow-tool', 'Tool identifier') : t('flow-workflow', 'Workflow'))}
        ${this.field('arguments', t('flow-arguments', 'Arguments'), true)}
        ${this.field('retries', t('flow-retries', 'Retries'))}
        ${this.field('backoffMs', t('flow-backoff', 'Backoff (ms)'))}
        ${this.field('timeoutMs', t('flow-timeout', 'Timeout (ms)'))}`;
      case 'if': return this.field('condition', t('flow-condition', 'Condition'), true);
      case 'for': return html`${this.field('iterable', t('flow-iterable', 'Items expression'), true)}
        ${this.field('limit', t('flow-limit', 'Iteration limit'))}`;
      case 'while': return html`${this.field('initial', t('flow-initial', 'Initial state'), true)}
        ${this.field('condition', t('flow-condition', 'Condition'), true)}
        ${this.field('limit', t('flow-limit', 'Iteration limit'))}`;
      default: return nothing;
    }
  }

  private structure(node: FlowEditorNode) {
    if (!this.model) return nothing;
    const children = [...this.model.nodes.values()].filter(child => child.parent === node);
    return html`
      ${children.map(child => html`<button type="button" class="ui-control" @click=${() => this.select(child.id)}>${child.label}</button>`)}
      ${node.kind === 'block' ? html`
        <label>${t('flow-step-kind', 'New step type')}
          <select class="ui-control" .value=${this.newKind} @change=${(event: Event) => {
            const value = (event.target as HTMLSelectElement).value;
            const kind = flowStepKinds.find(kind => kind === value);
            if (kind) this.newKind = kind;
          }}>${flowStepKinds.map(kind => html`<option value=${kind} .selected=${kind === this.newKind}>${kind}</option>`)}</select>
        </label>
        <button type="button" class="ui-control" @click=${() => this.commit(
          () => insertFlowStep(this.source, this.model!, node, this.newKind),
          `step:${node.id.slice('block:'.length)}.${node.block.steps.length + 1}`,
        )}>${t('flow-add-step', 'Add step')}</button>
      ` : html`
        <div class="actions" role="group" aria-label=${node.step.name}>
          <button type="button" class="ui-control" ?disabled=${node.index === 0} @click=${() => this.commit(
            () => moveFlowStep(this.source, node, -1), `step:${node.step.id.replace(/\.\d+$/, `.${node.index}`)}`,
          )}>${t('flow-move-up', 'Move up')}</button>
          <button type="button" class="ui-control" ?disabled=${node.index === node.parent.block.steps.length - 1} @click=${() => this.commit(
            () => moveFlowStep(this.source, node, 1), `step:${node.step.id.replace(/\.\d+$/, `.${node.index + 2}`)}`,
          )}>${t('flow-move-down', 'Move down')}</button>
          <button type="button" class="ui-control" @click=${() => this.commit(
            () => removeFlowStep(this.source, node), node.parent.id,
          )}>${t('flow-remove-step', 'Remove step')}</button>
        </div>
        ${node.step.kind === 'parallel' ? html`
          ${node.step.branches.map((branch, index, branches) => html`
            <h3>${branch.name}</h3>
            <div class="actions" role="group" aria-label=${branch.name}>
              <button type="button" class="ui-control" ?disabled=${index === 0} @click=${() => this.commit(
                () => moveFlowBranch(this.source, node, index, -1),
              )}>${t('flow-move-up', 'Move up')}</button>
              <button type="button" class="ui-control" ?disabled=${index === branches.length - 1} @click=${() => this.commit(
                () => moveFlowBranch(this.source, node, index, 1),
              )}>${t('flow-move-down', 'Move down')}</button>
              <button type="button" class="ui-control" ?disabled=${branches.length <= 2} @click=${() => this.commit(
                () => removeFlowBranch(this.source, node, index),
              )}>${t('flow-remove-branch', 'Remove branch')}</button>
            </div>`)}
          <button type="button" class="ui-control" @click=${() => this.commit(
            () => insertFlowBranch(this.source, node),
          )}>${t('flow-add-branch', 'Add branch')}</button>
        ` : nothing}
      `}
    `;
  }

  render() {
    const node = this.selected;
    return html`
      ${this.error ? html`<div class="error" role="alert">${this.error}</div>` : nothing}
      ${!this.model ? html`<div class="status">${t('flow-fix-source', 'Fix the source in Source mode to use visual editing.')}</div>` : html`
        <div class="flow-layout ${this.showPanel && node ? '' : 'panel-closed'} ${this.showPalette ? '' : 'palette-closed'}">
          <aside id="flow-node-types" class="ui-viewer-panel palette" ?hidden=${!this.showPalette}
            aria-label=${t('flow-node-types', 'Node types')} @keydown=${(event: KeyboardEvent) => {
              if (event.key !== 'Escape') return;
              event.preventDefault(); event.stopPropagation(); void this.collapsePalette();
            }}>
            <div class="ui-viewer-panel-header">
              <span>${t('flow-node-types', 'Node types')}</span>
              <button type="button" aria-label=${t('flow-collapse-palette', 'Collapse node types')}
                aria-expanded="true" aria-controls="flow-node-types" @click=${this.collapsePalette}>&lt;</button>
            </div>
            <p class="palette-hint">${t('flow-palette-hint', 'Drag a node onto the canvas or click to insert. Drop on a step to insert before it, or on a block to append.')}</p>
            <div class="palette-items">
              ${flowStepKinds.map(kind => html`<button type="button" class="ui-control palette-node"
                draggable=${this.canInsert(kind) ? 'true' : 'false'} ?disabled=${!this.canInsert(kind)}
                title=${kind === 'call' && !this.canInsert(kind) ? t('flow-call-helper', 'Add a non-recursive helper workflow in Source mode to use call nodes.') : kind}
                @click=${() => this.insert(kind)}
                @dragstart=${(event: DragEvent) => this.startDrag(event, kind)}
                @dragend=${this.endDrag}>${kind}</button>`)}
            </div>
          </aside>
          ${!this.showPalette ? html`<div class="palette pane-rail ui-sticky-panel">
            <button type="button" class="ui-control" aria-expanded="false" aria-controls="flow-node-types"
              aria-label=${t('flow-expand-palette', 'Expand node types')} @click=${() => this.expandPane('palette')}
            >${t('flow-node-types', 'Node types')}</button>
          </div>` : nothing}
          <div class="ui-viewer-content diagram ${this.dropHint ? 'drag-over' : ''}"
            role="region" aria-label=${t('flow-canvas', 'Workflow canvas')}
            @click=${this.selectGraph} @keydown=${this.selectGraph}
            @dragover=${this.dragOver} @drop=${this.drop}
            @dragleave=${(event: DragEvent) => {
              const canvas = event.currentTarget as HTMLElement;
              if (!(event.relatedTarget instanceof Node) || !canvas.contains(event.relatedTarget)) this.dropHint = '';
            }}>
            ${this.dropHint ? html`<div class="drop-hint" role="status">${this.dropHint}</div>` : nothing}
            ${this.diagramError ? html`<div class="error" role="alert">${this.diagramError}</div>` : nothing}
            ${!this.svg && !this.diagramError ? html`<div role="status">${t('loading', 'Loading...')}</div>` : nothing}
            <div .innerHTML=${this.svg}></div>
          </div>
          ${node ? html`
            <aside id="flow-node-properties" class="ui-viewer-panel inspector" ?hidden=${!this.showPanel}
              aria-label=${t('flow-properties', 'Node properties')} @keydown=${(event: KeyboardEvent) => {
              if (event.key !== 'Escape') return;
              event.preventDefault(); event.stopPropagation(); this.closePanel();
            }}>
              <div class="ui-viewer-panel-header">
                <span>${t('flow-properties', 'Node properties')}</span>
                <button type="button" aria-label=${t('toolbar-close-panel', 'Close panel')}
                  aria-expanded="true" aria-controls="flow-node-properties" @click=${this.closePanel}>&gt;</button>
              </div>
              <div class="fields">
                <label>${t('flow-workflow', 'Workflow')}
                  <select class="ui-control" .value=${String(this.workflow)} @change=${(event: Event) => {
                    this.workflow = Number((event.target as HTMLSelectElement).value);
                    this.select(`block:w${this.workflow + 1}`);
                  }}>${this.model.plan.workflows.map((workflow, index) => html`<option value=${index} .selected=${index === this.workflow}>${workflow.name}</option>`)}</select>
                </label>
                <label>${t('flow-node', 'Node')}
                  <select class="ui-control" .value=${this.selectedId} @change=${(event: Event) => this.select((event.target as HTMLSelectElement).value)}>
                    ${[...this.model.nodes.values()].filter(candidate => candidate.workflow === this.workflow).map(candidate =>
                      html`<option value=${candidate.id} .selected=${candidate.id === this.selectedId}>${candidate.label}</option>`)}
                  </select>
                </label>
                <h3>${node.label}</h3>
                ${node.kind === 'step' ? html`
                  <label>${t('flow-binding', 'Binding name')}<input class="ui-control" .value=${this.binding}
                    @input=${(event: Event) => this.binding = (event.target as HTMLInputElement).value}></label>
                  <button type="button" class="ui-control" @click=${() => this.commit(
                    () => renameFlowStep(this.source, this.model!, node, this.binding),
                  )}>${t('flow-rename', 'Rename binding')}</button>
                ` : nothing}
                <div class="properties">${this.properties(node)}</div>
                ${Object.keys(this.fields).length ? html`<button type="button" class="ui-control"
                  @click=${() => this.commit(() => updateFlowNode(this.source, node, this.fields))}
                >${t('flow-apply-node', 'Apply node')}</button>` : nothing}
                ${node.parent ? html`<button type="button" class="ui-control"
                  @click=${() => this.select(node.parent!.id)}>${t('flow-parent', 'Parent block')}</button>` : nothing}
                ${this.structure(node)}
              </div>
            </aside>` : nothing}
          ${!this.showPanel && node ? html`<div class="inspector pane-rail ui-sticky-panel">
            <button type="button" class="ui-control" aria-expanded="false" aria-controls="flow-node-properties"
              aria-label=${t('flow-expand-properties', 'Expand node properties')} @click=${() => this.expandPane('inspector')}
            >${t('flow-properties', 'Node properties')}</button>
          </div>` : nothing}
        </div>
      `}
    `;
  }
}

declare global { interface HTMLElementTagNameMap { 'flow-editor': FlowEditor; } }
