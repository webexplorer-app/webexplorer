import { html, css } from 'lit';
import { StyledLitElement } from '../styled-element';
import { controlStyles, panelStyles, toolbarStyles } from '../component-styles';
import { customElement, property, state } from 'lit/decorators.js';
import { WebWorkerEngine } from '@unionpdf/engines';
import {
  PdfApplicatinPluginKey,
  type PdfApplicatinPluginConfiguration,
} from '@unionpdf/webcomponents';

const SIDEBAR_PLUGIN_KEYS = [
  PdfApplicatinPluginKey.Thumbnails,
  PdfApplicatinPluginKey.Bookmarks,
  PdfApplicatinPluginKey.Search,
  PdfApplicatinPluginKey.Metadata,
  PdfApplicatinPluginKey.Attachments,
  PdfApplicatinPluginKey.Signatures,
];

/**
 * Theme-adaptive styles injected into unionpdf shadow roots.
 * These override the hardcoded light-only colors in @unionpdf/webcomponents.
 */
const THEME_OVERRIDE_TOOLBAR = `
  ${toolbarStyles.cssText}
  ${controlStyles.cssText}
  .pdf__toolbar {
    display: flex;
  }
  .pdf__toolbar__item__group {
    display: flex;
    align-items: center;
    gap: var(--ui-gap, 0.5rem);
  }
  input[type="number"] {
    width: 4.5rem;
  }
  .pdf__toolbar__warning__content {
    background: var(--background, #fff);
    color: var(--text, #333);
    border-color: var(--border, #ddd);
    border-radius: var(--ui-dialog-radius, 12px);
  }
  @container pdf-toolbar (max-width: 48rem) {
    .pdf__toolbar__menu__items > .pdf__toolbar__item__group {
      padding: var(--ui-toolbar-padding, 0.5rem 0.75rem);
      border-color: var(--border, #ddd);
      border-radius: var(--ui-radius, 6px);
      background: var(--surface, #f5f5f5);
      color: var(--text, #333);
      box-shadow: var(--shadow-md, 0 4px 6px rgba(0, 0, 0, 0.1));
    }
  }
`;

const THEME_OVERRIDE_PANEL = `
  ${panelStyles.cssText}
  ${controlStyles.cssText}
  :host {
    color: var(--text, #333);
    font-family: inherit;
  }
  a { color: var(--text-link, #0066cc); }
  span { color: var(--text-secondary, #666); }
  table { color: var(--text, #333); }
  td, th {
    border-color: var(--border, #ddd);
    color: var(--text, #333);
  }
  :host(pdf-editor) .pdf__editor__panel { max-height: none; overflow: visible; }
  :host(pdf-editor) h3 {
    margin: -8px -8px 8px;
    padding: var(--ui-toolbar-padding, 0.5rem 0.75rem);
    border-block-end: 1px solid var(--border, #ddd);
    background: var(--surface, #f5f5f5);
    color: var(--text, #333);
    font-size: var(--ui-font-size, 0.875rem);
  }
`;

const THEME_OVERRIDE_DIALOG = `
  ${controlStyles.cssText}
  :host { color: var(--text, #333); font-family: var(--ui-font, system-ui, sans-serif); }
  :is(.pdf__downloader__dialog, .pdf__printer__dialog) { background: var(--ui-overlay, rgba(0, 0, 0, 0.6)); }
  :is(.pdf__downloader__content, .pdf__printer__content) {
    box-sizing: border-box;
    max-width: calc(100vw - 2rem);
    max-height: calc(100vh - 2rem);
    background: var(--background, #fff);
    color: var(--text, #333);
    border: 1px solid var(--border, #ddd);
    border-radius: var(--ui-dialog-radius, 12px);
    box-shadow: var(--shadow-lg, 0 10px 15px rgba(0, 0, 0, 0.1));
  }
  .pdf__downloader__content p { color: var(--text-secondary, #666); }
  .pdf__downloader__content a { background: var(--accent, #0066cc); color: var(--text-inverse, #fff); border-color: var(--accent, #0066cc); }
  .pdf__downloader__content a:hover { background: var(--accent-hover, #0052a3); color: var(--text-inverse, #fff); }
`;

/** Cache parsed CSSStyleSheets so we don't re-create them every time. */
const sheetCache = new WeakMap<Element, CSSStyleSheet>();

/**
 * Inject theme styles into a custom element's open shadow root using
 * adoptedStyleSheets. Unlike appended <style> elements, adopted sheets
 * survive innerHTML clears (e.g. when unionpdf toolbar re-renders on
 * every config broadcast).
 */
function injectThemeStyles(el: Element, cssText: string) {
  const shadow = el.shadowRoot;
  if (!shadow) return;
  if (sheetCache.has(el)) return; // already injected

  const sheet = new CSSStyleSheet();
  sheet.replaceSync(cssText);
  shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
  sheetCache.set(el, sheet);
}

@customElement('pdf-viewer')
export class PdfViewer extends StyledLitElement {
  static styles = css`
    :host {
      display: block;
      width: 100%;
      height: 100%;
    }
    .pdf-container {
      width: 100%;
      height: 100%;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }
    .pdf-container pdf-application {
      display: block;
      width: 100%;
      height: 100%;
    }
    .pdf-body {
      display: flex;
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }
    .pdf-sidebar {
      width: 240px;
      flex-shrink: 0;
      overflow-y: auto;
      border-right: 1px solid var(--border, #ddd);
      background: var(--background-alt, #fafafa);
    }
    .pdf-sidebar[hidden], pdf-editor[hidden] {
      display: none;
    }
    .pdf-main {
      flex: 1;
      min-width: 0;
      overflow: hidden;
    }
    pdf-toolbar {
      flex-shrink: 0;
    }
    pdf-pages {
      display: block;
      width: 100%;
      height: 100%;
    }
    pdf-thumbnails,
    pdf-bookmarks,
    pdf-search,
    pdf-metadata,
    pdf-attachments,
    pdf-signatures {
      display: block;
      width: 100%;
    }
  `;

  @property({ attribute: false })
  file: File | null = null;

  @state()
  private engine: WebWorkerEngine | null = null;

  @state()
  private pdfFile: { id: string; name: string; content: ArrayBuffer } | null = null;

  @state()
  private loading = false;

  @state()
  private error = '';

  @state()
  private sidebarVisible = false;
  @state()
  private editorVisible = false;

  private worker: Worker | null = null;

  connectedCallback() {
    super.connectedCallback();
    this.initEngine();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.destroyEngine();
  }

  private initEngine() {
    try {
      this.worker = new Worker(
        new URL('../../worker/PdfWorker.ts', import.meta.url),
        { type: 'module' }
      );
      this.engine = new WebWorkerEngine(this.worker);
      this.engine.initialize();
    } catch (e) {
      console.error('Failed to initialize PDF engine:', e);
      this.error = 'Failed to initialize PDF engine';
    }
  }

  private destroyEngine() {
    if (this.engine) {
      this.engine.destroy();
      this.engine = null;
    }
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pdfFile = null;
  }

  updated(changedProperties: Map<string, unknown>) {
    if (changedProperties.has('file') && this.file) {
      this.loadFile();
    }
    this.injectThemes();
  }

  private injectThemes() {
    const root = this.shadowRoot;
    if (!root) return;
    const toolbar = root.querySelector('pdf-toolbar');
    if (toolbar) {
      injectThemeStyles(toolbar, THEME_OVERRIDE_TOOLBAR);
      this.syncToolbarButtons(toolbar);
    }

    const panels = root.querySelectorAll(
      'pdf-thumbnails, pdf-bookmarks, pdf-search, pdf-metadata, pdf-attachments, pdf-signatures, pdf-editor'
    );
    panels.forEach((el) => injectThemeStyles(el, THEME_OVERRIDE_PANEL));
    root.querySelectorAll('pdf-downloader, pdf-printer').forEach(el => injectThemeStyles(el, THEME_OVERRIDE_DIALOG));
  }

  private syncToolbarButtons(toolbar: Element) {
    for (const key of SIDEBAR_PLUGIN_KEYS) {
      const button = toolbar.shadowRoot?.querySelector(`button[data-plugin-key="${key}"]`);
      if (button) button.setAttribute('aria-pressed', String(button.classList.contains('active')));
    }
  }

  private async loadFile() {
    if (!this.file) return;

    this.loading = true;
    this.error = '';
    this.sidebarVisible = false;
    this.editorVisible = false;

    try {
      const arrayBuffer = await this.file.arrayBuffer();
      this.pdfFile = {
        id: crypto.randomUUID(),
        name: this.file.name,
        content: arrayBuffer,
      };
    } catch (e) {
      console.error('Failed to read PDF file:', e);
      this.error = 'Failed to read PDF file';
    } finally {
      this.loading = false;
    }
  }

  private onOpenSuccess = () => {
    this.error = '';
    // Panels may not have their shadow roots ready on first render
    requestAnimationFrame(() => this.injectThemes());
  };

  private onOpenFailure = (e: Event) => {
    const detail = (e as CustomEvent).detail;
    console.error('Failed to open PDF:', detail);
    this.error = 'Failed to open PDF document';
  };

  private onPluginsChange = (event: CustomEvent<{
    plugins: Record<PdfApplicatinPluginKey, PdfApplicatinPluginConfiguration>;
  }>) => {
    const toolbar = this.renderRoot.querySelector('pdf-toolbar');
    if (toolbar) this.syncToolbarButtons(toolbar);
    const editor = event.detail.plugins[PdfApplicatinPluginKey.Editor];
    this.editorVisible = editor.isEnabled && editor.isVisible;
    this.sidebarVisible = SIDEBAR_PLUGIN_KEYS.some(key => {
      const plugin = event.detail.plugins[key];
      return plugin.isEnabled && plugin.isVisible;
    });
  };

  render() {
    if (this.error) {
      return html`<div class="pdf-container"><p>${this.error}</p></div>`;
    }

    if (!this.file || this.loading || !this.engine || !this.pdfFile) {
      return html`<loading-spinner></loading-spinner>`;
    }

    return html`
      <div class="pdf-container">
        <pdf-application
          .engine=${this.engine}
          .file=${this.pdfFile}
          .password=${''}
          @pdf-open-success=${this.onOpenSuccess}
          @pdf-open-failure=${this.onOpenFailure}
        >
          <pdf-toolbar @pdf-toolbar-plugins-change=${this.onPluginsChange}></pdf-toolbar>
          <div class="pdf-body">
            <!-- Keep the editor beside pages so native keyboard shortcuts include the document. -->
            <pdf-editor class="ui-viewer-panel" ?hidden=${!this.editorVisible}></pdf-editor>
            <div class="pdf-sidebar ui-viewer-panel" ?hidden=${!this.sidebarVisible}>
              <pdf-thumbnails></pdf-thumbnails>
              <pdf-bookmarks></pdf-bookmarks>
              <pdf-search></pdf-search>
              <pdf-metadata></pdf-metadata>
              <pdf-attachments></pdf-attachments>
              <pdf-signatures></pdf-signatures>
            </div>
            <div class="pdf-main">
              <pdf-pages></pdf-pages>
            </div>
          </div>
          <pdf-downloader></pdf-downloader>
          <pdf-printer></pdf-printer>
        </pdf-application>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'pdf-viewer': PdfViewer;
  }
}
