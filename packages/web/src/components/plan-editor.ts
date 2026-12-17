import { css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { LocalizedLitElement } from './localized-element';
import { getCurrentLocale, t } from '../common/Localization';
import {
  localizedPlanDiagramLabels, localizedPlanInstructions, planErrorMessage, planKindLabel, planNodeLabel,
} from '../common/plan-localization';
import {
  planEditorModel, planNodeFields, insertPlanNode,
  movePlanNode, removePlanNode, setPlanOrder, updatePlanNode,
  type PlanEditorModel, type PlanEditorNode,
} from '../common/plan-editing';
import type { PlanCanvas } from './plan-canvas';
import { toolbarButton } from './viewer-toolbar';

const PLAN_NODE_DRAG_TYPE = 'application/x-webexplorer-plan-node';
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;

@customElement('plan-editor')
export class PlanEditor extends LocalizedLitElement {
  static styles = css`
    :host { display: block; min-width: 0; }
    .plan-layout { --viewer-panel-offset: 3rem; }
    .ui-viewer-panels > [hidden] { display: none; }
    .pane-rail { background: var(--background-alt, #fafafa); text-align: center; }
    .pane-rail button { --ui-control-padding: 0.5rem 0.25rem; writing-mode: vertical-rl; margin: 0.125rem; }
    .ui-viewer-panel { --ui-viewer-panel-width: 320px; }
    .palette { --ui-viewer-panel-width: 200px; }
    .palette-items { display: grid; gap: 0.5rem; padding: 0.75rem; }
    .palette-node { display: flex; align-items: center; text-align: start; user-select: none; }
    .palette-node[draggable="true"] { cursor: grab; }
    .palette-hint { margin: 0; padding: 0.75rem; color: var(--text-secondary, #666); font-size: 0.875rem; overflow-wrap: anywhere; }
    .fields { padding: 0.75rem; display: flex; flex-direction: column; gap: 0.75rem; }
    .properties { display: flex; flex-direction: column; gap: 0.75rem; }
    label { display: flex; flex-direction: column; gap: 0.25rem; min-width: 0; overflow-wrap: anywhere; }
    input, select, textarea { box-sizing: border-box; width: 100%; min-width: 0; }
    textarea { min-height: 6rem; resize: vertical; font-family: inherit; }
    .actions { display: flex; flex-wrap: wrap; gap: 0.25rem; }
    .actions button { min-width: 0; }
    .error, .status { padding: 0.75rem; overflow-wrap: anywhere; }
    .error { color: var(--error, #dc2626); }
    .diagram { position: relative; min-width: 0; }
    .diagram-frame { height: max(300px, calc(100dvh - var(--viewer-toolbar-top, 0px) - var(--viewer-toolbar-height, 0px) - 3rem)); min-width: 0; }
    .canvas { width: 100%; height: 100%; }
    .canvas:focus-visible { outline: 2px solid var(--accent, #0066cc); outline-offset: -2px; }
    .diagram-controls { position: relative; z-index: 1; display: flex; align-items: center; gap: 0.5rem; height: 3rem; box-sizing: border-box; padding: 0.25rem 0.75rem; background: var(--background-alt, #fafafa); }
    .diagram-controls output { min-width: 4ch; text-align: center; font-variant-numeric: tabular-nums; }
    .drop-hint { position: absolute; z-index: 1; inset-block-start: 3rem; inset-inline: 0; padding: 0.5rem; pointer-events: none; background: var(--surface, #f5f5f5); color: var(--text, #333); }
    .diagram.drag-over { outline: 2px dashed var(--accent, #0066cc); outline-offset: -2px; }
    .diagram g[role="button"] { cursor: pointer; }
    .diagram g[role="button"]:is(:focus, [aria-pressed="true"]) > :is(path, polygon, ellipse) {
      stroke: var(--accent, #0066cc); stroke-width: 3px;
    }
    h3 { margin: 0; font-size: 0.875rem; overflow-wrap: anywhere; }
  `;

  @property() source = '';
  @property({ type: Boolean }) darkMode = false;
  @state() private selectedId = '';
  @state() private showPanel = true;
  @state() private showPalette = true;
  @state() private fields: Record<string, string> = {};
  @state() private error: unknown = null;
  @state() private diagramError = '';
  @state() private diagramReady = false;
  @state() private zoom = 1;
  @state() private dropHint: { parent: PlanEditorNode; index: number } | null = null;
  private model: PlanEditorModel | null = null;
  private revision = 0;
  private locale = getCurrentLocale();
  private panelFocus: SVGElement | null = null;
  private dragging: { source: string } | null = null;
  private pendingSelection: string | null = null;
  private canvas: PlanCanvas | null = null;

  connectedCallback() {
    super.connectedCallback();
    if (this.hasUpdated) void this.draw();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.revision++;
    this.panelFocus = null;
    this.endDrag();
    this.disposeCanvas();
  }

  protected willUpdate(changed: Map<string, unknown>) {
    if (!changed.has('source')) return;
    try {
      const previous = this.selected?.node;
      this.model = planEditorModel(this.source);
      if (this.pendingSelection) this.selectedId = this.pendingSelection;
      else if (previous) {
        const matches = [...this.model.nodes.values()].filter(item =>
          item.node.instruction === previous.instruction && item.node.notes === previous.notes);
        if (matches.length === 1) this.selectedId = matches[0].id;
      }
      this.pendingSelection = null;
      if (!this.model.nodes.has(this.selectedId)) this.selectedId = this.model.plan.root.id;
      this.resetFields();
      this.error = '';
    } catch (error) {
      this.model = null;
      this.error = error;
    }
  }

  protected updated(changed: Map<string, unknown>) {
    const localeChanged = this.locale !== getCurrentLocale();
    this.locale = getCurrentLocale();
    if (changed.has('source') || changed.has('darkMode') || localeChanged) void this.draw();
    if (changed.has('selectedId') || changed.has('showPanel') || localeChanged) this.updateSelection();
  }

  private updateSelection() {
    for (const element of this.renderRoot.querySelectorAll<SVGElement>('.x6-node')) {
      const id = element.getAttribute('data-cell-id');
      const node = id ? this.model?.nodes.get(id) : undefined;
      if (!node) continue;
      element.setAttribute('role', 'button');
      element.setAttribute('tabindex', '0');
      element.setAttribute('aria-label', `${t('toolbar-edit', 'Edit')} ${planNodeLabel(node.node)}`);
      element.setAttribute('aria-pressed', String(id === this.selectedId && this.showPanel));
    }
  }

  private get selected() { return this.model?.nodes.get(this.selectedId); }

  private zoomDiagram(factor: number) {
    this.canvas?.zoomBy(factor);
  }

  private insertionTarget(node = this.selected): { parent: PlanEditorNode; index: number } | null {
    if (!node) return null;
    return node.node.kind !== 'step' ? { parent: node, index: node.node.children.length }
      : node.parent ? { parent: node.parent, index: node.index } : null;
  }

  private canInsert() {
    return !!this.insertionTarget();
  }

  private insert(target = this.insertionTarget()) {
    if (!this.model || !target) return;
    this.showPanel = true;
    this.commit(() => {
      const inserted = insertPlanNode(this.source, target.parent, target.index, localizedPlanInstructions().step);
      this.selectedId = inserted.id;
      this.pendingSelection = inserted.id;
      return inserted.source;
    });
  }

  private startDrag(event: DragEvent) {
    if (!event.dataTransfer || !this.canInsert()) { event.preventDefault(); return; }
    this.dragging = { source: this.source };
    event.dataTransfer.setData(PLAN_NODE_DRAG_TYPE, 'step');
    event.dataTransfer.effectAllowed = 'copy';
  }

  private endDrag = () => {
    this.dragging = null;
    this.dropHint = null;
  };

  private dragTarget(event: DragEvent) {
    if (!this.dragging || this.dragging.source !== this.source
      || !event.dataTransfer?.types.includes(PLAN_NODE_DRAG_TYPE)) return null;
    const element = event.target instanceof Element ? event.target.closest('.x6-node') : null;
    const id = element?.getAttribute('data-cell-id');
    const target = this.insertionTarget(id ? this.model?.nodes.get(id) : this.selected);
    return target;
  }

  private dragOver = (event: DragEvent) => {
    const target = this.dragTarget(event);
    if (!target || !event.dataTransfer) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    this.dropHint = target;
  };

  private get dropHintText() {
    if (!this.dropHint) return '';
    const { parent, index } = this.dropHint;
    const step = parent.node.children[index];
    return step
      ? `${t('plan-drop-before', 'Insert before')}: ${planNodeLabel(step)}`
      : `${t('plan-drop-append', 'Append to group')}: ${planNodeLabel(parent.node)}`;
  }

  private drop = (event: DragEvent) => {
    const target = this.dragTarget(event);
    const transferred = event.dataTransfer?.getData(PLAN_NODE_DRAG_TYPE);
    this.endDrag();
    if (!target || transferred !== 'step') return;
    event.preventDefault();
    event.stopPropagation();
    this.insert(target);
  };

  private resetFields() {
    const node = this.selected;
    this.fields = node ? planNodeFields(node) : {};
  }

  private select(id: string) {
    this.selectedId = id;
    this.showPanel = true;
    this.resetFields();
    this.error = '';
  }

  private keyDownGraph = (event: KeyboardEvent) => {
    const element = event.target instanceof Element ? event.target.closest('.x6-node') : null;
    const id = element?.getAttribute('data-cell-id');
    if (id && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      event.stopPropagation();
      void this.activateNode(id);
    } else {
      this.canvas?.navigate(event);
    }
  };

  private pointerStart: { x: number; y: number } | null = null;

  // X6's document-level click handling loses node targets across Shadow DOM.
  private clickGraph = (event: MouseEvent) => {
    const start = this.pointerStart;
    this.pointerStart = null;
    if (event.detail > 0 && (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4)) return;
    const element = event.target instanceof Element ? event.target.closest('.x6-node') : null;
    const id = element?.getAttribute('data-cell-id');
    if (id) void this.activateNode(id);
  };

  private async activateNode(id: string) {
    const element = this.renderRoot.querySelector<SVGElement>(`.x6-node[data-cell-id="${id}"]`);
    if (!element) return;
    this.panelFocus = element;
    this.select(id);
    await this.updateComplete;
    if (this.selectedId === id && this.showPanel && this.isConnected) {
      const target = this.renderRoot.querySelector<HTMLElement>('.properties :is(input, textarea)')
        ?? this.renderRoot.querySelector<HTMLElement>('.fields select');
      target?.focus();
    }
  }

  private closePanel = () => {
    this.showPanel = false;
    const target = this.panelFocus?.isConnected ? this.panelFocus
      : this.renderRoot.querySelector<SVGElement>('.diagram g[aria-pressed="true"]')
        ?? this.renderRoot.querySelector<SVGElement>('.diagram g[role="button"]');
    target?.focus({ preventScroll: true });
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
    const model = this.model;
    this.diagramError = '';
    if (!model) {
      this.disposeCanvas();
      this.diagramReady = false;
      return;
    }
    try {
      const { PlanCanvas } = await import('./plan-canvas');
      if (revision !== this.revision || !this.isConnected) return;
      const container = this.renderRoot.querySelector<HTMLElement>('.canvas');
      const frame = this.renderRoot.querySelector<HTMLElement>('.diagram-frame');
      if (!container || !frame) throw new Error('Plan diagram container is unavailable.');
      const previous = this.canvas?.viewport;
      this.disposeCanvas();
      this.canvas = new PlanCanvas(container, frame, model.plan.graph, localizedPlanDiagramLabels, this.darkMode, previous);
      this.canvas.graph.on('scale', ({ sx }) => this.zoom = sx);
      this.zoom = this.canvas.graph.zoom();
      this.updateSelection();
      this.diagramReady = true;
    } catch (error) {
      if (revision === this.revision) {
        this.disposeCanvas();
        this.diagramReady = false;
        this.diagramError = error instanceof Error ? error.message : String(error);
      }
    }
  }

  private disposeCanvas() {
    this.canvas?.dispose();
    this.canvas = null;
    this.panelFocus = null;
  }

  private commit(operation: () => string) {
    try {
      const source = operation();
      this.error = '';
      if (source !== this.source) this.dispatchEvent(new CustomEvent('plan-source-change', {
        detail: source, bubbles: true, composed: true,
      }));
    } catch (error) { this.error = error; }
  }

  private field(key: string, label: string, multiline = false) {
    const input = (event: Event) => { this.fields = { ...this.fields, [key]: (event.target as HTMLInputElement).value }; };
    return html`<label>${label}${multiline
      ? html`<textarea class="ui-control" .value=${this.fields[key] ?? ''} @input=${input}></textarea>`
      : html`<input class="ui-control" .value=${this.fields[key] ?? ''} @input=${input}>`}</label>`;
  }

  private properties() {
    return html`
      ${this.field('instruction', t('plan-instruction', 'What to do'), true)}
      ${this.field('notes', t('plan-notes', 'Notes and extra guidance'), true)}
      <p>${t('plan-notes-hint', 'Add reminders, preferences, or comments in your own words. Others can add their guidance here too.')}</p>`;
  }

  private structure(node: PlanEditorNode) {
    if (!this.model) return nothing;
    const children = [...this.model.nodes.values()].filter(child => child.parent === node);
    return html`
      ${children.map(child => html`<button type="button" class="ui-control" @click=${() => this.select(child.id)}>${planNodeLabel(child.node)}</button>`)}
      ${children.length ? html`
        <label>${t('plan-steps-order', 'Steps in this group')}
          <select class="ui-control" .value=${node.node.order} @change=${(event: Event) => {
            const order = (event.target as HTMLSelectElement).value;
            if (order === 'ordered' || order === 'unordered') this.commit(() => setPlanOrder(this.source, node, order));
          }}>
            <option value="ordered" .selected=${node.node.order === 'ordered'}>${planKindLabel('sequence')}</option>
            <option value="unordered" .selected=${node.node.order === 'unordered'}>${planKindLabel('unordered')}</option>
          </select>
        </label>
      ` : nothing}
      <button type="button" class="ui-control" @click=${() => this.insert(
        { parent: node, index: node.node.children.length })}>${node.parent ? t('plan-add-substep', 'Add substep') : t('plan-add-step', 'Add step')}</button>
      ${node.parent ? html`
        <div class="actions" role="group" aria-label=${planNodeLabel(node.node)}>
          <button type="button" class="ui-control" ?disabled=${node.index === 0} @click=${() => this.commit(
            () => {
              const moved = movePlanNode(this.source, node, -1);
              this.pendingSelection = moved.id;
              return moved.source;
            },
          )}>${t('plan-move-up', 'Move up')}</button>
          <button type="button" class="ui-control" ?disabled=${node.index === node.parent.node.children.length - 1} @click=${() => this.commit(
            () => {
              const moved = movePlanNode(this.source, node, 1);
              this.pendingSelection = moved.id;
              return moved.source;
            },
          )}>${t('plan-move-down', 'Move down')}</button>
          <button type="button" class="ui-control"
            @click=${() => this.commit(() => {
              const source = removePlanNode(this.source, node);
              this.selectedId = node.parent!.id;
              this.pendingSelection = this.selectedId;
              return source;
            })}>${t('plan-remove-step', 'Remove step')}</button>
        </div>
      ` : nothing}
    `;
  }

  render() {
    const node = this.selected;
    return html`
      ${this.error ? html`<div class="error" role="alert">${planErrorMessage(this.error)}</div>` : nothing}
      ${!this.model ? html`<div class="status">${t('plan-fix-source', 'Open Write plan to correct the issue described above.')}</div>` : html`
        <div class="plan-layout ui-viewer-layout">
          <div class="ui-viewer-panels">
          <aside id="plan-node-types" class="ui-viewer-panel palette" ?hidden=${!this.showPalette}
            aria-label=${t('plan-node-types', 'Build your plan')} @keydown=${(event: KeyboardEvent) => {
              if (event.key !== 'Escape') return;
              event.preventDefault(); event.stopPropagation(); void this.collapsePalette();
            }}>
            <div class="ui-viewer-panel-header">
              <span>${t('plan-node-types', 'Build your plan')}</span>
              <button type="button" aria-label=${t('plan-collapse-palette', 'Hide step choices')}
                aria-expanded="true" aria-controls="plan-node-types" @click=${this.collapsePalette}>&lt;</button>
            </div>
            <p class="palette-hint">${t('plan-palette-hint', 'Choose what to add, or drag it into your plan. Select a group to add steps inside it.')}</p>
            <div class="palette-items">
              <button type="button" class="ui-control palette-node"
                draggable=${this.canInsert() ? 'true' : 'false'} ?disabled=${!this.canInsert()}
                title=${planKindLabel('step')}
                @click=${() => this.insert()}
                @dragstart=${(event: DragEvent) => this.startDrag(event)}
                @dragend=${this.endDrag}>${planKindLabel('step')}</button>
            </div>
          </aside>
          ${!this.showPalette ? html`<div class="palette pane-rail ui-sticky-panel">
            <button type="button" class="ui-control" aria-expanded="false" aria-controls="plan-node-types"
              aria-label=${t('plan-expand-palette', 'Show step choices')} @click=${() => this.expandPane('palette')}
            >${t('plan-node-types', 'Build your plan')}</button>
          </div>` : nothing}
          </div>
          <div class="ui-viewer-content diagram ${this.dropHint ? 'drag-over' : ''}"
            role="region" aria-label=${t('plan-canvas', 'Plan canvas')}
            @dragover=${this.dragOver} @drop=${this.drop}
            @dragleave=${(event: DragEvent) => {
              const canvas = event.currentTarget as HTMLElement;
              if (!(event.relatedTarget instanceof Node) || !canvas.contains(event.relatedTarget)) this.dropHint = null;
            }}>
            <div class="diagram-controls" role="group" aria-label=${t('plan-diagram', 'Diagram')}>
              ${toolbarButton(t('zoom-in', 'Zoom in'), () => this.zoomDiagram(1.25), {
                disabled: !this.diagramReady || this.zoom >= MAX_ZOOM, icon: html`+`,
              })}
              ${toolbarButton(t('zoom-out', 'Zoom out'), () => this.zoomDiagram(0.8), {
                disabled: !this.diagramReady || this.zoom <= MIN_ZOOM, icon: html`-`,
              })}
              <output aria-live="polite" aria-atomic="true">${Math.round(this.zoom * 100)}%</output>
              ${toolbarButton(t('reset', 'Reset'), () => this.canvas?.reset(), {
                disabled: !this.diagramReady,
              })}
              ${toolbarButton(t('plan-fit', 'Fit diagram'), () => this.canvas?.fit(), {
                disabled: !this.diagramReady,
              })}
            </div>
            ${this.dropHint ? html`<div class="drop-hint" role="status">${this.dropHintText}</div>` : nothing}
            ${this.diagramError ? html`<div class="error" role="alert">${this.diagramError}</div>` : nothing}
            ${!this.diagramReady && !this.diagramError ? html`<div role="status">${t('loading', 'Loading...')}</div>` : nothing}
            <div class="diagram-frame">
              <div class="canvas" tabindex="0"
                aria-label=${t('plan-canvas', 'Plan canvas')}
                aria-description=${t('plan-navigation-hint', 'Drag the background or use arrow keys to pan. Use Ctrl or Command with the mouse wheel to zoom; Home fits the diagram.')}
                @keydown=${this.keyDownGraph}
                @pointerdown=${(event: PointerEvent) => this.pointerStart = { x: event.clientX, y: event.clientY }}
                @pointercancel=${() => this.pointerStart = null}
                @click=${this.clickGraph}></div>
            </div>
          </div>
          <div class="ui-viewer-panels ui-viewer-panels-end">
          ${node ? html`
            <aside id="plan-node-properties" class="ui-viewer-panel inspector" ?hidden=${!this.showPanel}
              aria-label=${t('plan-properties', 'Step details')} @keydown=${(event: KeyboardEvent) => {
              if (event.key !== 'Escape') return;
              event.preventDefault(); event.stopPropagation(); this.closePanel();
            }}>
              <div class="ui-viewer-panel-header">
                <span>${t('plan-properties', 'Step details')}</span>
                <button type="button" aria-label=${t('toolbar-close-panel', 'Close panel')}
                  aria-expanded="true" aria-controls="plan-node-properties" @click=${this.closePanel}>&gt;</button>
              </div>
              <div class="fields">
                <label>${t('plan-node', 'Choose a step')}
                  <select class="ui-control" .value=${this.selectedId} @change=${(event: Event) => this.select((event.target as HTMLSelectElement).value)}>
                    ${[...this.model.nodes.values()].map(candidate =>
                      html`<option value=${candidate.id} .selected=${candidate.id === this.selectedId}>${planNodeLabel(candidate.node)}</option>`)}
                  </select>
                </label>
                <h3>${planNodeLabel(node.node)}</h3>
                <div class="properties">${this.properties()}</div>
                ${Object.keys(this.fields).length ? html`<button type="button" class="ui-control"
                  @click=${() => this.commit(() => updatePlanNode(this.source, node, this.fields))}
                >${t('plan-apply-node', 'Apply changes')}</button>` : nothing}
                ${node.parent ? html`<button type="button" class="ui-control"
                  @click=${() => this.select(node.parent!.id)}>${t('plan-parent', 'Back to group')}</button>` : nothing}
                ${this.structure(node)}
              </div>
            </aside>` : nothing}
          ${!this.showPanel && node ? html`<div class="inspector pane-rail ui-sticky-panel">
            <button type="button" class="ui-control" aria-expanded="false" aria-controls="plan-node-properties"
              aria-label=${t('plan-expand-properties', 'Show step details')} @click=${() => this.expandPane('inspector')}
            >${t('plan-properties', 'Step details')}</button>
          </div>` : nothing}
          </div>
        </div>
      `}
    `;
  }
}

declare global { interface HTMLElementTagNameMap { 'plan-editor': PlanEditor; } }
