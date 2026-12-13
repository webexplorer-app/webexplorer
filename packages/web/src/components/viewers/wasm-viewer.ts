import { html, css } from 'lit';
import { LocalizedLitElement } from '../localized-element';
import { customElement, property, state } from 'lit/decorators.js';
import { wasmSource } from '../../common/wasm-editing';
import { t } from '../../common/Localization';

@customElement('wasm-viewer')
export class WasmViewer extends LocalizedLitElement {
  static styles = css`
    :host {
      display: block;
    }
    .wasm-viewer {
      font-family: var(--font-mono, monospace);
      white-space: pre-wrap;
      word-wrap: break-word;
      font-size: 0.875rem;
      background: var(--code-background, #f5f5f5);
      color: var(--code-text, #333);
      overflow-x: auto;
    }
  `;

  @property({ attribute: false })
  file: File | null = null;

  @state()
  private code = '';

  @state()
  private error = '';
  @state() private loading = false;
  private revision = 0;

  connectedCallback() {
    super.connectedCallback();
    if (this.hasUpdated && this.file) void this.loadWasm();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.revision++;
  }

  updated(changedProperties: Map<string, unknown>) {
    if (changedProperties.has('file')) {
      void this.loadWasm();
    }
  }

  private async loadWasm() {
    const revision = ++this.revision;
    const file = this.file;
    this.code = this.error = '';
    this.loading = !!file;
    if (!file) return;
    try {
      const code = await wasmSource(file, false);
      if (revision === this.revision && this.file === file && this.isConnected) this.code = code;
    } catch (error) {
      if (revision === this.revision) this.error = error instanceof Error ? error.message : String(error);
    } finally { if (revision === this.revision) this.loading = false; }
  }

  render() {
    return html`
      <div class="wasm-viewer">
        ${this.loading ? html`<div role="status">${t('loading', 'Loading')}</div>` : ''}
        ${this.error ? html`<div role="alert">${this.error}</div>` : ''}
        <p>${this.code}</p>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'wasm-viewer': WasmViewer;
  }
}
