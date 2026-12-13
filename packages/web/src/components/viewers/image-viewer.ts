import { html, css } from 'lit';
import { LocalizedLitElement } from '../localized-element';
import { customElement, property, state } from 'lit/decorators.js';
import { viewerToolbar, previewSourceSelect } from '../viewer-toolbar';

@customElement('image-viewer')
export class ImageViewer extends LocalizedLitElement {
  static styles = css`
    :host {
      display: block;
    }

    .toolbar {
      position: sticky;
      top: 0;
      z-index: 10;
    }

    .source-container {
      padding: 1rem;
      font-family: var(--font-mono, ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace);
      font-size: 0.875rem;
      line-height: 1.6;
      white-space: pre-wrap;
      background: var(--surface-alt, #f5f5f5);
      border: 1px solid var(--border, #ddd);
      border-radius: 4px;
      margin: 1rem;
      overflow: auto;
    }

    .image-viewer {
      display: flex;
      justify-content: center;
      align-items: center;
    }
    img {
      max-width: 100%;
      object-fit: contain;
    }
  `;

  @property({ attribute: false })
  file: File | null = null;

  @state()
  private imageUrl = '';

  @state()
  private sourceText = '';

  @state()
  private showSource = false;

  @state()
  private isSvg = false;

  connectedCallback() {
    super.connectedCallback();
    if (this.hasUpdated && this.file && !this.imageUrl) this.imageUrl = URL.createObjectURL(this.file);
  }

  updated(changedProperties: Map<string, unknown>) {
    if (changedProperties.has('file') && this.file) {
      if (this.imageUrl) {
        URL.revokeObjectURL(this.imageUrl);
        this.imageUrl = '';
      }
      this.imageUrl = URL.createObjectURL(this.file);
      this.isSvg = this.file.type === 'image/svg+xml' || this.file.name.endsWith('.svg');
      if (this.isSvg) {
        this.file.text().then(text => { this.sourceText = text; });
      }
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.imageUrl) {
      URL.revokeObjectURL(this.imageUrl);
    }
  }

  render() {
    if (!this.file) return html``;

    return html`
      ${this.isSvg ? html`
        ${viewerToolbar({
          view: previewSourceSelect(this.showSource, () => this.showSource = false, () => this.showSource = true),
        })}
      ` : ''}
      ${this.showSource && this.isSvg
        ? html`<div class="source-container">${this.sourceText}</div>`
        : html`
          <div class="image-viewer">
            <img alt=${this.file.name} src=${this.imageUrl} />
          </div>
        `
      }
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'image-viewer': ImageViewer;
  }
}
