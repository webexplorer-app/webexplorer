import { css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { LocalizedLitElement } from '../localized-element';
import { toolbarSelect, viewerToolbar } from '../viewer-toolbar';
import { t } from '../../common/Localization';
import { compileFlow, MAX_FLOW_BYTES, type FlowPlan } from '../../common/flow';
import { renderFlowDiagram } from '../../common/flow-diagram';

@customElement('flow-viewer')
export class FlowViewer extends LocalizedLitElement {
  static styles = css`
    :host { display: block; min-width: 0; }
    .status, .error { padding: 1rem; overflow-wrap: anywhere; }
    .error { color: var(--error, #dc2626); }
    pre { margin: 0; padding: 1rem; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
    .diagram { overflow: auto; padding: 1rem; min-height: 300px; text-align: center; }
    .diagram svg { max-width: 100%; height: auto; }
  `;

  @property({ attribute: false }) file: File | null = null;
  @property({ type: Boolean }) darkMode = false;
  @state() private mode: 'diagram' | 'source' | 'plan' = 'diagram';
  @state() private selectedWorkflow = '';
  @state() private source = '';
  @state() private plan: FlowPlan | null = null;
  @state() private error = '';
  @state() private diagramError = '';
  @state() private svg = '';
  @state() private loading = false;
  private revision = 0;
  private diagramRevision = 0;

  connectedCallback() {
    super.connectedCallback();
    if (this.hasUpdated) void this.load();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.revision++;
    this.diagramRevision++;
  }

  protected updated(changed: Map<string, unknown>) {
    if (changed.has('file')) void this.load();
    else if (changed.has('darkMode') || changed.has('selectedWorkflow') || changed.has('plan')) void this.draw();
  }

  private async load() {
    const revision = ++this.revision;
    this.diagramRevision++;
    const file = this.file;
    this.source = this.svg = this.error = this.diagramError = '';
    this.plan = null;
    this.loading = !!file;
    if (!file) return;
    try {
      if (file.size > MAX_FLOW_BYTES) throw new Error(t('flow-size-limit', 'Flow source is limited to 1 MiB.'));
      const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (revision !== this.revision || this.file !== file || !this.isConnected) return;
      this.source = source;
      this.plan = compileFlow(source);
      if (!this.plan.workflows.some(workflow => workflow.name === this.selectedWorkflow)) this.selectedWorkflow = this.plan.entry;
    } catch (error) {
      if (revision === this.revision) this.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (revision === this.revision) this.loading = false;
    }
  }

  private async draw() {
    const revision = ++this.diagramRevision;
    const graph = this.plan?.graphs.find(graph => graph.workflow === this.selectedWorkflow);
    this.svg = this.diagramError = '';
    if (!graph) return;
    try {
      const svg = await renderFlowDiagram(graph, this.darkMode);
      if (revision !== this.diagramRevision || !this.isConnected) return;
      this.svg = svg;
    } catch (error) {
      if (revision === this.diagramRevision) this.diagramError = error instanceof Error ? error.message : String(error);
    }
  }

  render() {
    return html`
      ${viewerToolbar({
        view: html`
          ${toolbarSelect(t('toolbar-view-mode', 'View mode'), this.mode, [
            { value: 'diagram', label: t('flow-diagram', 'Diagram') },
            { value: 'source', label: t('flow-source', 'Source') },
            { value: 'plan', label: t('flow-plan', 'Compiled plan') },
          ], mode => this.mode = mode)}
          ${this.mode === 'diagram' && this.plan ? toolbarSelect(
            t('flow-workflow', 'Workflow'), this.selectedWorkflow,
            this.plan.workflows.map(workflow => ({ value: workflow.name, label: workflow.name })),
            name => this.selectedWorkflow = name,
          ) : nothing}
        `,
      })}
      ${this.loading ? html`<div class="status" role="status">${t('loading', 'Loading...')}</div>` : nothing}
      ${this.error ? html`<div class="error" role="alert">${this.error}</div>` : nothing}
      ${this.mode === 'source' ? html`<pre class="source">${this.source}</pre>` : nothing}
      ${this.mode === 'plan' && this.plan ? html`<pre class="plan">${JSON.stringify(this.plan, null, 2)}</pre>` : nothing}
      ${this.mode === 'diagram' && this.plan ? html`
        ${this.diagramError ? html`<div class="error" role="alert">${this.diagramError}</div>` : nothing}
        ${!this.svg && !this.diagramError ? html`<div class="status" role="status">${t('loading', 'Loading...')}</div>` : nothing}
        <div class="diagram" role="img" aria-label=${`${t('flow-diagram', 'Diagram')}: ${this.selectedWorkflow}`}
          .innerHTML=${this.svg}></div>
      ` : nothing}
    `;
  }
}

declare global { interface HTMLElementTagNameMap { 'flow-viewer': FlowViewer; } }
