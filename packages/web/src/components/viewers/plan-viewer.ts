import { css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { LocalizedLitElement } from '../localized-element';
import { toolbarButton, toolbarSelect, viewerToolbar } from '../viewer-toolbar';
import { getCurrentLocale, t } from '../../common/Localization';
import { localizedPlanDiagramLabels, planErrorMessage } from '../../common/plan-localization';
import { compilePlan, MAX_PLAN_BYTES, type CompiledPlan } from '../../common/plan';
import type { PlanCanvas } from '../plan-canvas';

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;

@customElement('plan-viewer')
export class PlanViewer extends LocalizedLitElement {
  static styles = css`
    :host { display: block; min-width: 0; }
    [hidden] { display: none !important; }
    .status, .error { padding: 1rem; overflow-wrap: anywhere; }
    .error { color: var(--error, #dc2626); }
    pre { margin: 0; padding: 1rem; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
    .diagram-frame { height: max(300px, calc(100dvh - var(--viewer-toolbar-top, 0px) - var(--viewer-toolbar-height, 0px))); min-width: 0; }
    .diagram { width: 100%; height: 100%; }
    .diagram:focus-visible { outline: 2px solid var(--accent, #0066cc); outline-offset: -2px; }
    .zoom-level { min-width: 4ch; text-align: center; font-variant-numeric: tabular-nums; }
  `;

  @property({ attribute: false }) file: File | null = null;
  @property({ type: Boolean }) darkMode = false;
  @state() private mode: 'diagram' | 'source' = 'diagram';
  @state() private source = '';
  @state() private plan: CompiledPlan | null = null;
  @state() private error: unknown = null;
  @state() private diagramError = '';
  @state() private diagramReady = false;
  @state() private loading = false;
  @state() private zoom = 1;
  private revision = 0;
  private diagramRevision = 0;
  private locale = getCurrentLocale();
  private canvas: PlanCanvas | null = null;

  connectedCallback() {
    super.connectedCallback();
    if (this.hasUpdated) void this.load();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.revision++;
    this.diagramRevision++;
    this.disposeCanvas();
  }

  protected updated(changed: Map<string, unknown>) {
    const localeChanged = this.locale !== getCurrentLocale();
    this.locale = getCurrentLocale();
    if (changed.has('file')) void this.load();
    else if (changed.has('darkMode') || changed.has('plan') || changed.has('mode') || localeChanged) void this.draw();
  }

  private zoomDiagram(factor: number) {
    this.canvas?.zoomBy(factor);
  }

  private fitDiagram() {
    this.canvas?.fit();
  }

  private resetDiagram() {
    this.canvas?.reset();
  }

  private navigateDiagram(event: KeyboardEvent) {
    this.canvas?.navigate(event);
  }

  private disposeCanvas() {
    this.canvas?.dispose();
    this.canvas = null;
  }

  private async load() {
    const revision = ++this.revision;
    this.diagramRevision++;
    const file = this.file;
    this.disposeCanvas();
    this.source = this.error = this.diagramError = '';
    this.diagramReady = false;
    this.plan = null;
    this.zoom = 1;
    this.loading = !!file;
    if (!file) return;
    try {
      if (file.size > MAX_PLAN_BYTES) throw new Error(t('plan-size-limit', 'Plan source is limited to 1 MiB.'));
      const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (revision !== this.revision || this.file !== file || !this.isConnected) return;
      this.source = source;
      this.plan = compilePlan(source);
    } catch (error) {
      if (revision === this.revision) this.error = error;
    } finally {
      if (revision === this.revision) this.loading = false;
    }
  }

  private async draw() {
    const revision = ++this.diagramRevision;
    const plan = this.plan;
    if (!plan || this.mode !== 'diagram') return;
    this.diagramError = '';
    try {
      const { PlanCanvas } = await import('../plan-canvas');
      if (revision !== this.diagramRevision || !this.isConnected) return;
      const container = this.renderRoot.querySelector<HTMLElement>('.diagram');
      const frame = this.renderRoot.querySelector<HTMLElement>('.diagram-frame');
      if (!container || !frame) throw new Error('Plan diagram container is unavailable.');
      const previous = this.canvas?.viewport;
      this.disposeCanvas();
      this.canvas = new PlanCanvas(container, frame, plan.graph, localizedPlanDiagramLabels, this.darkMode, previous);
      this.canvas.graph.on('scale', ({ sx }) => this.zoom = sx);
      this.zoom = this.canvas.graph.zoom();
      this.diagramReady = true;
    } catch (error) {
      if (revision === this.diagramRevision) {
        this.disposeCanvas();
        this.diagramReady = false;
        this.diagramError = error instanceof Error ? error.message : String(error);
      }
    }
  }

  render() {
    return html`
      ${viewerToolbar({
        view: html`
          ${toolbarSelect(t('toolbar-view-mode', 'View mode'), this.mode, [
            { value: 'diagram', label: t('plan-diagram', 'Diagram') },
            { value: 'source', label: t('plan-source', 'Read plan') },
          ], mode => this.mode = mode)}
          ${this.mode === 'diagram' ? html`
            ${toolbarButton(t('zoom-in', 'Zoom in'), () => this.zoomDiagram(1.25), {
              disabled: !this.diagramReady || this.zoom >= MAX_ZOOM, icon: html`+`,
            })}
            ${toolbarButton(t('zoom-out', 'Zoom out'), () => this.zoomDiagram(0.8), {
              disabled: !this.diagramReady || this.zoom <= MIN_ZOOM, icon: html`-`,
            })}
            <output class="zoom-level" aria-live="polite" aria-atomic="true">${Math.round(this.zoom * 100)}%</output>
            ${toolbarButton(t('reset', 'Reset'), () => this.resetDiagram(), {
              disabled: !this.diagramReady,
            })}
            ${toolbarButton(t('plan-fit', 'Fit diagram'), () => this.fitDiagram(), {
              disabled: !this.diagramReady,
            })}
          ` : nothing}
        `,
      })}
      ${this.loading ? html`<div class="status" role="status">${t('loading', 'Loading...')}</div>` : nothing}
      ${this.error ? html`<div class="error" role="alert">${planErrorMessage(this.error)}</div>` : nothing}
      ${this.mode === 'source' ? html`
        <pre class="source">${this.source}</pre>
        ${this.plan ? html`<details>
          <summary>${t('plan-technical-details', 'Technical details')}</summary>
          <pre class="plan">${JSON.stringify(this.plan, null, 2)}</pre>
        </details>` : nothing}
      ` : nothing}
      ${this.plan ? html`
        <div ?hidden=${this.mode !== 'diagram'}>
        ${this.diagramError ? html`<div class="error" role="alert">${this.diagramError}</div>` : nothing}
        ${!this.diagramReady && !this.diagramError ? html`<div class="status" role="status">${t('loading', 'Loading...')}</div>` : nothing}
        <div class="diagram-frame">
          <div class="diagram" role="img" aria-label=${`${t('plan-diagram', 'Diagram')}: ${this.plan.root.instruction}`}
            tabindex="0" aria-description=${t('plan-navigation-hint', 'Drag the background or use arrow keys to pan. Use Ctrl or Command with the mouse wheel to zoom; Home fits the diagram.')}
            @keydown=${this.navigateDiagram}></div>
        </div>
        </div>
      ` : nothing}
    `;
  }
}

declare global { interface HTMLElementTagNameMap { 'plan-viewer': PlanViewer; } }
