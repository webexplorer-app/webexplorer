import { html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { LocalizedLitElement } from '../localized-element';
import { marked } from 'marked';
import { t } from '../../common/Localization';
import { viewerToolbar, previewSourceSelect, toolbarButton } from '../viewer-toolbar';

@customElement('markdown-viewer')
export class MarkdownViewer extends LocalizedLitElement {
  static styles = css`
    :host {
      display: block;
    }
    .markdown-viewer {
      display: flex;
      flex-direction: column;
      height: 100%;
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
      flex: 1;
    }

    .markdown-layout.has-panel {
      --panel-space: max(0px, calc(100dvh - var(--viewer-toolbar-top, 0px) - var(--viewer-toolbar-height, 0px)));
      height: min(75vh, var(--panel-space));
      min-height: min(320px, 75vh, var(--panel-space));
    }
    .markdown-layout > .ui-viewer-panel { max-height: max(0px, calc(100% - 2 * var(--ui-gap, 0.5rem))); }
    .ui-viewer-panel .markdown-container {
      padding: 1rem;
      border: none;
      border-radius: 0;
    }

    .markdown-container {
      border: 1px solid var(--border, #ddd);
      border-radius: 4px;
      padding: 2rem;
      color: var(--text, #333);
      line-height: 1.6;
      overflow: auto;
    }

    
    /* Markdown styling */
    .markdown-container h1 {
      font-size: 2rem;
      border-bottom: 1px solid var(--border, #ddd);
      padding-bottom: 0.5rem;
      margin-top: 0;
    }
    .markdown-container h2 {
      font-size: 1.5rem;
      border-bottom: 1px solid var(--border-light, #eee);
      padding-bottom: 0.3rem;
    }
    .markdown-container h3 { font-size: 1.25rem; }
    .markdown-container h4 { font-size: 1rem; }
    
    .markdown-container code {
      background: var(--surface-alt, #f5f5f5);
      padding: 0.2rem 0.4rem;
      border-radius: 3px;
      font-family: var(--font-mono, ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace);
      font-size: 0.875em;
    }
    
    .markdown-container pre {
      background: var(--surface-alt, #f5f5f5);
      padding: 1rem;
      border-radius: 4px;
      overflow-x: auto;
    }
    
    .markdown-container pre code {
      background: none;
      padding: 0;
    }
    
    .markdown-container blockquote {
      border-left: 4px solid var(--primary, #0066CC);
      margin-left: 0;
      padding-left: 1rem;
      color: var(--text-secondary, #666);
    }
    
    .markdown-container table {
      border-collapse: collapse;
      width: 100%;
      margin: 1rem 0;
    }
    
    .markdown-container th,
    .markdown-container td {
      border: 1px solid var(--border, #ddd);
      padding: 0.5rem;
      text-align: left;
    }
    
    .markdown-container th {
      background: var(--surface-alt, #f5f5f5);
    }
    
    .markdown-container img {
      max-width: 100%;
    }
    
    .markdown-container a {
      color: var(--primary, #0066CC);
    }
    
    .markdown-container ul,
    .markdown-container ol {
      padding-left: 2rem;
    }
    
    .markdown-container hr {
      border: none;
      border-top: 1px solid var(--border, #ddd);
      margin: 1.5rem 0;
    }
    
    .loading {
      display: flex;
      justify-content: center;
      align-items: center;
      padding: 2rem;
      color: var(--text-secondary, #666);
    }
    .error {
      color: var(--error, #dc2626);
      padding: 1rem;
    }
  `;

  @property({ attribute: false })
  file: File | null = null;

  @state()
  private loading = true;

  @state()
  private error: string | null = null;

  @state()
  private htmlContent = '';

  @state()
  private sourceText = '';

  @state()
  private viewMode: 'source' | 'preview' = 'source';

  @state()
  private showPreviewPanel = false;
  private previewFocus: HTMLElement | null = null;

  updated(changedProperties: Map<string, unknown>) {
    if (changedProperties.has('file') && this.file) {
      this.showPreviewPanel = false;
      this.previewFocus = null;
      this.loadMarkdown();
    }
  }

  private async loadMarkdown() {
    if (!this.file) return;

    this.loading = true;
    this.error = null;

    try {
      const text = await this.file.text();
      this.sourceText = text;
      this.htmlContent = await marked.parse(text);
      this.loading = false;
    } catch (e) {
      console.error('Failed to parse markdown:', e);
      this.error = `${t('loading-failure', 'Failed to load document')}: ${e instanceof Error ? e.message : 'Unknown error'}`;
      this.loading = false;
    }
  }

  private togglePreview = (event: MouseEvent) => {
    const button = event.currentTarget;
    if (button instanceof HTMLElement) {
      const toggle = button.closest('.ui-toolbar')?.querySelector<HTMLElement>('.ui-toolbar-tools .ui-toolbar-menu-toggle');
      this.previewFocus = toggle?.getClientRects().length ? toggle : button;
    }
    this.showPreviewPanel = !this.showPreviewPanel;
  };

  private closePreview = () => {
    this.showPreviewPanel = false;
    this.previewFocus?.focus();
  };

  render() {
    if (!this.file) {
      return html`<div class="markdown-viewer">${t('no-file-selected', 'No file selected')}</div>`;
    }

    if (this.loading) {
      return html`<div class="markdown-viewer"><div class="loading">${t('loading', 'Loading...')}</div></div>`;
    }

    if (this.error) {
      return html`<div class="markdown-viewer"><div class="error">${this.error}</div></div>`;
    }

    return html`
      <div class="markdown-viewer">
        ${viewerToolbar({
          view: previewSourceSelect(this.viewMode === 'source', () => {
            this.viewMode = 'preview';
            this.showPreviewPanel = false;
          }, () => this.viewMode = 'source'),
          tools: this.viewMode === 'source' ? toolbarButton(t('toolbar-preview-panel', 'Preview panel'), this.togglePreview,
            { pressed: this.showPreviewPanel }) : nothing,
        })}
        <div class="markdown-layout ui-viewer-layout ${this.showPreviewPanel ? 'has-panel' : ''}">
          ${this.showPreviewPanel ? html`
            <aside class="ui-viewer-panel" aria-label=${t('preview', 'Preview')}
              @keydown=${(event: KeyboardEvent) => {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();
                this.closePreview();
              }}>
              <div class="ui-viewer-panel-header">
                <span>${t('preview', 'Preview')}</span>
                <button type="button" aria-label=${t('toolbar-close-panel', 'Close panel')}
                  @click=${this.closePreview}>X</button>
              </div>
              <div class="markdown-container" .innerHTML=${this.htmlContent}></div>
            </aside>` : nothing}
          <div class="ui-viewer-content">
            ${this.viewMode === 'source'
              ? html`<div class="source-container">${this.sourceText}</div>`
              : html`<div class="markdown-container" .innerHTML=${this.htmlContent}></div>`}
          </div>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'markdown-viewer': MarkdownViewer;
  }
}
