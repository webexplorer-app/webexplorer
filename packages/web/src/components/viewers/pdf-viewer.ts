import { html, css, nothing, render as renderTemplate } from 'lit';
import { live } from 'lit/directives/live.js';
import { StyledLitElement } from '../styled-element';
import { controlStyles, panelStyles, toolbarStyles } from '../component-styles';
import { customElement, property, state } from 'lit/decorators.js';
import { WebWorkerEngine } from '@unionpdf/engines';
import {
  PdfApplicatinPluginKey,
  PdfApplicationContext,
  PdfApplicationMode,
  PdfEditorTool,
  MemoryPdfApplicationConfigurationProvider,
  type PdfToolbarElement,
  type PdfApplicatinPluginConfiguration,
} from '@unionpdf/webcomponents';
import { hasEditingFeature, type EditingFeature } from '../../common/editing-features';
import { confirmDiscardChanges, persistEditedFile, protectUnsavedChanges, type SaveFileHandler } from '../../common/editing';
import { t } from '../../common/Localization';
import { EditingDraftController } from '../editing-draft';
import { toolbarButton, toolbarButtonGroup } from '../viewer-toolbar';

const PDF_EDITING_FEATURES: Record<PdfEditorTool, EditingFeature> = {
  [PdfEditorTool.Annotation]: 'annotation',
  [PdfEditorTool.FillForm]: 'form',
  [PdfEditorTool.Extract]: 'extract',
  [PdfEditorTool.Stamp]: 'stamp',
};

function taskResult<T>(task: { wait: (resolve: (value: T) => void, reject: (error: unknown) => void) => unknown }) {
  return new Promise<T>((resolve, reject) => task.wait(resolve, failure => {
    const reason = typeof failure === 'object' && failure !== null && 'reason' in failure ? failure.reason : failure;
    reject(reason instanceof Error ? reason : new Error(
      typeof reason === 'object' && reason !== null && 'message' in reason && typeof reason.message === 'string'
        ? reason.message : 'The PDF operation failed.', { cause: failure }));
  }));
}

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
      position: relative;
      display: flex;
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }
    .pdf-body > .ui-viewer-panel {
      position: absolute;
      top: 0;
      inset-inline-start: var(--ui-gap, 0.5rem);
      z-index: 2;
      max-width: calc(50% - 2 * var(--ui-gap, 0.5rem));
      max-height: max(0px, calc(100% - 2 * var(--ui-gap, 0.5rem)));
    }
    .pdf-body > .pdf-sidebar { inset-inline-start: auto; inset-inline-end: var(--ui-gap, 0.5rem); }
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
      position: relative;
      z-index: 3;
      flex-shrink: 0;
    }
    .save-status { padding: 0.5rem 1rem; margin: 0; }
    .save-error { color: var(--error, #dc2626); }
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
  @property({ attribute: false }) editingFeatures: readonly EditingFeature[] | null = null;
  @property({ attribute: false }) saveFile: SaveFileHandler | null = null;
  @state() private saving = false;
  @state() private saveError = '';
  @state() private saveNotice = '';
  private configuration = new MemoryPdfApplicationConfigurationProvider();
  private context: PdfApplicationContext | null = null;
  private removeProtection: (() => void) | null = null;
  private revision = 0;
  private documentFile: File | null = null;
  private savedDocumentFile: File | null = null;
  private changingDocument = false;
  private hostHistory: Array<{ file: File; operations: ReturnType<PdfApplicationContext['editor']['queryByPageIndex']> }> = [];
  @state() private hostIndex = 0;
  private hostBaseline = 0;
  private nativeHistoryKey = '';
  private nativeOperations: ReturnType<PdfApplicationContext['editor']['queryByPageIndex']> = [];
  private operations() {
    const operations = this.context?.doc?.pages.flatMap(page => this.context!.editor.queryByPageIndex(page.index)) ?? [];
    const ids = new Set(operations.map(operation => operation.id));
    const retained = this.nativeOperations.filter(operation => ids.has(operation.id));
    const known = new Set(retained.map(operation => operation.id));
    this.nativeOperations = [...retained, ...operations.filter(operation => !known.has(operation.id))];
    return this.nativeOperations;
  }
  private operationKey(operations: ReturnType<PdfApplicationContext['editor']['queryByPageIndex']>) {
    return JSON.stringify(operations.map(operation => ({ ...operation, page: operation.page.index })));
  }
  private get draftDirty() { return this.hostIndex !== this.hostBaseline || this.context?.editor.queryStatus() === 1; }
  readonly draftSync = new EditingDraftController(this,
    () => ({
      file: this.file,
      key: JSON.stringify([this.pdfFile?.id, this.hostIndex, this.operations()]),
      dirty: this.draftDirty,
      busy: this.loading || this.saving || !this.context?.doc || !!this.context.editor.isCommitting,
      error: this.saveError || this.error, initialized: !!this.context?.doc,
      editing: this.context?.mode === PdfApplicationMode.Edit
        ? { active: true, mode: PDF_EDITING_FEATURES[this.context.editor.tool] }
        : { active: false, mode: null },
      render: { status: this.error ? 'error' : this.context?.doc ? 'ready' : 'initializing', message: this.error || undefined },
    }),
    () => this.exportDraft(), { prepare: file => this.prepareHostEdit(file), save: () => this.saveWithHost('commit') });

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
    this.addEventListener('click', this.handleEditingClick, true);
    this.addEventListener('keydown', this.handleSaveShortcut, true);
    this.removeProtection = protectUnsavedChanges(
      () => !!this.saveFile && this.draftDirty, () => this.saving,
    );
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.revision++;
    this.removeProtection?.();
    this.removeProtection = null;
    this.addContext(null);
    this.removeEventListener('click', this.handleEditingClick, true);
    this.removeEventListener('keydown', this.handleSaveShortcut, true);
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

  protected willUpdate(changes: Map<string, unknown>) {
    if (changes.has('editingFeatures')) {
      const plugins = this.configuration.get().plugins;
      const enabled = Object.values(PDF_EDITING_FEATURES).some(feature => hasEditingFeature(this.editingFeatures, feature));
      plugins[PdfApplicatinPluginKey.Editor] = { isEnabled: enabled,
        isVisible: enabled && plugins[PdfApplicatinPluginKey.Editor].isVisible };
      this.configuration.broadcast();
    }
  }

  private addContext(context: PdfApplicationContext | null) {
    if (context === this.context) return;
    for (const key of ['mode', 'editorTool', 'editor', 'strings', 'doc']) this.context?.unsubscribe(key, this.enforceEditingPolicy);
    this.context = context;
    for (const key of ['mode', 'editorTool', 'editor', 'strings', 'doc']) context?.subscribe(key, this.enforceEditingPolicy);
  }

  private enforceEditingPolicy = () => {
    const ctx = this.context;
    if (!ctx) return;
    this.draftSync.refresh();
    if (!this.changingDocument && this.hostHistory.length && this.hostIndex < this.hostHistory.length - 1
      && !ctx.editor.canRedo && this.operationKey(this.operations()) !== this.operationKey(this.hostHistory[this.hostIndex].operations)) {
      this.hostHistory = this.hostHistory.slice(0, this.hostIndex + 1);
      if (this.hostBaseline > this.hostIndex) this.hostBaseline = -1;
    }
    const historyKey = JSON.stringify([ctx.doc?.id, ctx.editor.canUndo, ctx.editor.canRedo]);
    if (historyKey !== this.nativeHistoryKey) { this.nativeHistoryKey = historyKey; this.requestUpdate(); }
    if (ctx.mode === PdfApplicationMode.Edit && !hasEditingFeature(this.editingFeatures, PDF_EDITING_FEATURES[ctx.editor.tool])) {
      const tool = [PdfEditorTool.Annotation, PdfEditorTool.FillForm, PdfEditorTool.Extract, PdfEditorTool.Stamp]
        .find(tool => hasEditingFeature(this.editingFeatures, PDF_EDITING_FEATURES[tool]));
      if (tool === undefined) ctx.hidePlugin(PdfApplicatinPluginKey.Editor);
      else ctx.editor.setTool(tool);
    }
    const toolbar = this.renderRoot.querySelector('pdf-toolbar');
    if (toolbar) this.renderHostHistory(toolbar);
    for (const button of toolbar?.shadowRoot?.querySelectorAll<HTMLButtonElement>('button[data-editor-tool]') ?? []) {
      const feature = PDF_EDITING_FEATURES[Number(button.dataset.editorTool) as PdfEditorTool];
      button.hidden = !feature || !hasEditingFeature(this.editingFeatures, feature);
      if (button.hidden || this.saving) button.disabled = true;
    }
    for (const button of toolbar?.shadowRoot?.querySelectorAll<HTMLButtonElement>(
      `button[data-plugin-key="${PdfApplicatinPluginKey.Editor}"], button[data-plugin-key="${PdfApplicatinPluginKey.Downloader}"]`,
    ) ?? []) button.disabled = this.saving;
  };

  private renderHostHistory(toolbar: Element) {
    const root = toolbar.shadowRoot;
    let container = root?.querySelector<HTMLElement>('[data-host-history]');
    if (!this.hostHistory.length) { container?.remove(); return; }
    if (!container) {
      const actions = root?.querySelector('.pdf__toolbar__side--right .pdf__toolbar__menu__items');
      if (!actions) return;
      container = document.createElement('div');
      container.dataset.hostHistory = '';
      container.className = 'pdf__toolbar__item__group';
      actions.append(container);
    }
    renderTemplate(toolbarButtonGroup(t('editing-host-history', 'Host edits'), html`
      ${toolbarButton(t('editing-undo-host', 'Undo host edit'), () => this.moveHostHistory(-1),
        { disabled: this.saving || this.hostIndex === 0 || !!this.context?.editor.canUndo })}
      ${toolbarButton(t('editing-redo-host', 'Redo host edit'), () => this.moveHostHistory(1),
        { disabled: this.saving || this.hostIndex >= this.hostHistory.length - 1 || !!this.context?.editor.canRedo })}
      ${toolbarButton(t('editing-save-as', 'Save As'), () => this.saveWithHost('commit'),
        { disabled: this.saving || !this.draftDirty })}
      ${toolbarButton(t('editing-discard', 'Discard changes'), () => this.discardHostEdits(),
        { disabled: this.saving || !this.draftDirty })}
    `), container);
  }

  private handleEditingClick = (event: Event) => {
    const button = event.composedPath().find(element => element instanceof HTMLButtonElement);
    if (!(button instanceof HTMLButtonElement)) return;
    const tool = button.dataset.editorTool;
    const action = button.dataset.editorAction;
    const extraction = button.dataset.action;
    const download = button.dataset.pluginKey === String(PdfApplicatinPluginKey.Downloader);
    if (this.saving || (tool !== undefined && !hasEditingFeature(this.editingFeatures, PDF_EDITING_FEATURES[Number(tool) as PdfEditorTool]))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (this.saveFile && (action === 'commit' || download || extraction === 'extract-pages' || extraction === 'extract-text')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (extraction?.startsWith('extract-') && !hasEditingFeature(this.editingFeatures, 'extract')) return;
      void this.saveWithHost(action === 'commit' ? 'commit' : extraction === 'extract-text' ? 'text' : extraction === 'extract-pages' ? 'pages' : 'copy');
    }
  };

  private handleSaveShortcut = (event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && this.hostHistory.length) {
      if (event.composedPath().some(element => element instanceof HTMLElement
        && (element.isContentEditable || element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement))) return;
      const redo = event.shiftKey;
      if ((!redo && !this.context?.editor.canUndo && this.hostIndex > 0)
        || (redo && !this.context?.editor.canRedo && this.hostIndex < this.hostHistory.length - 1)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        void this.moveHostHistory(redo ? 1 : -1);
        return;
      }
    }
    if (!this.saveFile || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!this.saving && this.context?.mode === PdfApplicationMode.Edit && this.draftDirty) {
      void this.saveWithHost('commit');
    }
  };

  private async prepareHostEdit(file: File) {
    const ctx = this.context;
    const engine = ctx?.engine;
    if (!ctx?.doc || !engine) throw new Error('The PDF document is not ready.');
    const content = await file.arrayBuffer();
    const doc = await taskResult(engine.openDocument({ id: crypto.randomUUID(), name: file.name, content }, ''));
    let applied = false;
    const previous = ctx.doc;
    return { apply: () => {
      if (!this.hostHistory.length) {
        this.hostHistory = [{ file: this.documentFile ?? this.file!, operations: structuredClone(this.operations()) }];
      } else {
        this.hostHistory[this.hostIndex] = { file: this.documentFile ?? this.file!, operations: structuredClone(this.operations()) };
      }
      if (this.hostBaseline > this.hostIndex) this.hostBaseline = -1;
      this.hostHistory = [...this.hostHistory.slice(0, this.hostIndex + 1), { file, operations: [] }];
      this.hostIndex++;
      if (this.hostHistory.length > 20) { this.hostHistory.shift(); this.hostIndex--; this.hostBaseline--; }
      this.documentFile = file;
      this.changingDocument = true;
      ctx.doc = doc;
      this.changingDocument = false;
      ctx.currPageIndex = 0;
      this.saveError = this.error = '';
      applied = true;
    }, dispose: async () => {
      try { await taskResult(engine.closeDocument(applied ? previous : doc)); }
      catch (error) {
        if (!applied) throw error;
        console.error('Failed to release the previous PDF document:', error);
        this.saveError = 'The edit was applied, but releasing the previous PDF document failed.';
      }
    } };
  }

  private async discardHostEdits() {
    if (this.saving || !this.savedDocumentFile || !confirmDiscardChanges()) return;
    const ctx = this.context;
    this.saving = true;
    if (ctx) { ctx.editor.isCommitting = true; ctx.notify('editor'); }
    try {
      const prepared = await this.prepareHostEdit(this.savedDocumentFile);
      try {
        prepared.apply();
        this.hostHistory = [];
        this.hostIndex = this.hostBaseline = 0;
        this.draftSync.refresh();
      } finally { await prepared.dispose?.(); }
    } catch (error) {
      console.error('Failed to discard PDF host edits:', error);
      this.saveError = error instanceof Error ? error.message : String(error);
    } finally {
      this.saving = false;
      if (ctx) { ctx.editor.isCommitting = false; ctx.notify('editor'); }
    }
  }

  private async moveHostHistory(offset: number) {
    const ctx = this.context;
    const engine = ctx?.engine;
    const entry = this.hostHistory[this.hostIndex + offset];
    if (!ctx?.doc || !engine || !entry || this.saving) return;
    const previous = ctx.doc;
    this.saving = true;
    ctx.editor.isCommitting = true;
    ctx.notify('editor');
    try {
      const content = await entry.file.arrayBuffer();
      const doc = await taskResult(engine.openDocument({ id: crypto.randomUUID(), name: entry.file.name, content }, ''));
      this.hostHistory[this.hostIndex] = { file: this.documentFile!, operations: structuredClone(this.operations()) };
      this.changingDocument = true;
      ctx.doc = doc;
      ctx.editor.isCommitting = false;
      for (const operation of entry.operations) {
        const page = doc.pages.find(page => page.index === operation.page.index);
        if (page) ctx.editor.exec({ ...structuredClone(operation), page });
      }
      this.documentFile = entry.file;
      this.hostIndex += offset;
      this.changingDocument = false;
      ctx.currPageIndex = 0;
      ctx.editor.isCommitting = true;
      await taskResult(engine.closeDocument(previous));
      this.draftSync.refresh();
    } catch (error) {
      console.error('Failed to restore PDF draft:', error);
      this.saveError = error instanceof Error ? error.message : String(error);
    } finally {
      this.changingDocument = false;
      this.saving = false;
      ctx.editor.isCommitting = false;
      ctx.notify('editor');
    }
  }

  private async exportDraft() {
    const ctx = this.context;
    const engine = ctx?.engine;
    const doc = ctx?.doc;
    if (!ctx || !engine || !doc) throw new Error('The PDF document is not ready.');
    let temporary: PdfApplicationContext | null = null;
    try {
      let bytes = await taskResult(engine.saveAsCopy(doc));
      if (ctx.editor.queryStatus() === 1) {
        temporary = new PdfApplicationContext();
        temporary.engine = engine;
        temporary.doc = await taskResult(engine.openDocument({ id: crypto.randomUUID(), name: doc.name, content: bytes }, ctx.password));
        for (const page of doc.pages) {
          const targetPage = temporary.doc.pages.find(candidate => candidate.index === page.index);
          if (!targetPage) throw new Error('The temporary PDF is missing a page.');
          for (const operation of ctx.editor.queryByPageIndex(page.index)) {
            temporary.editor.exec({ ...structuredClone(operation), page: targetPage });
          }
        }
        await temporary.editor.commit();
        bytes = await taskResult(engine.saveAsCopy(temporary.doc));
      }
      return new File([bytes], doc.name || this.file!.name, { type: 'application/pdf' });
    } finally {
      try {
        if (temporary?.doc) await taskResult(engine.closeDocument(temporary.doc));
      } finally { temporary?.destroy(); }
    }
  }

  private async saveWithHost(kind: 'commit' | 'copy' | 'pages' | 'text') {
    const ctx = this.context;
    const engine = ctx?.engine;
    const doc = ctx?.doc;
    const original = this.file;
    const save = this.saveFile;
    if (!ctx || !engine || !doc || !original || !save || this.saving) return false;
    const revision = this.revision;
    const current = () => revision === this.revision && this.isConnected && this.context === ctx && ctx.doc === doc && this.file === original;
    const indexes = [...this.renderRoot.querySelector('pdf-editor')?.shadowRoot?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? []]
      .flatMap((input, index) => input.checked && doc.pages[index] ? [doc.pages[index].index] : []);
    if ((kind === 'pages' || kind === 'text') && !indexes.length) return;
    this.saving = true;
    this.saveError = this.saveNotice = '';
    this.renderRoot.querySelector('pdf-toolbar')?.shadowRoot?.querySelector('[data-embed-save-error]')?.remove();
    ctx.editor.isCommitting = true;
    ctx.notify('editor');
    let committedFile: { id: string; name: string; content: ArrayBuffer } | null = null;
    try {
      let result: File;
      if (kind === 'pages' || kind === 'text') {
        const bytes = kind === 'text' ? await taskResult(engine.extractText(doc, indexes)) : await taskResult(engine.extractPages(doc, indexes));
        result = new File([bytes], `${doc.name.replace(/\.pdf$/i, '')}-extracted.${kind === 'text' ? 'txt' : 'pdf'}`,
          { type: kind === 'text' ? 'text/plain' : 'application/pdf' });
      } else {
        result = kind === 'commit' ? await this.exportDraft()
          : new File([await taskResult(engine.saveAsCopy(doc))], doc.name || original.name, { type: 'application/pdf' });
      }
      if (!current()) return;
      const notice = await persistEditedFile(result, this.renderRoot, save);
      if (!current()) return;
      this.saveNotice = notice;
      if (kind === 'commit') {
        committedFile = { id: crypto.randomUUID(), name: result.name, content: await result.arrayBuffer() };
        this.documentFile = result;
        this.savedDocumentFile = result;
        this.hostHistory = [];
        this.hostIndex = this.hostBaseline = 0;
      }
      return true;
    } catch (error) {
      if (current()) {
        console.error('Failed to save PDF with host:', error);
        const message = error instanceof Error ? error.message : String(error);
        const warning = this.renderRoot.querySelector('pdf-toolbar')?.shadowRoot
          ?.querySelector('[role="dialog"]:not([hidden])')?.firstElementChild;
        if (warning) {
          const alert = document.createElement('p');
          alert.setAttribute('role', 'alert');
          alert.dataset.embedSaveError = '';
          alert.textContent = message;
          warning.append(alert);
        } else this.saveError = message;
      }
      return false;
    } finally {
      if (current()) {
        this.saving = false;
        ctx.editor.isCommitting = false;
        ctx.notify('editor');
        if (committedFile) {
          this.pdfFile = committedFile;
          ctx.hidePlugin(PdfApplicatinPluginKey.Editor);
        }
      }
    }
  }

  private injectThemes() {
    const root = this.shadowRoot;
    if (!root) return;
    const toolbar = root.querySelector('pdf-toolbar');
    if (toolbar) {
      this.addContext((toolbar as PdfToolbarElement).ctx);
      injectThemeStyles(toolbar, THEME_OVERRIDE_TOOLBAR);
      this.syncToolbarButtons(toolbar);
      this.enforceEditingPolicy();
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
    const file = this.file;
    if (!file) return;
    const revision = ++this.revision;

    this.loading = true;
    this.error = '';
    this.sidebarVisible = false;
    this.editorVisible = false;
    this.saving = false;
    this.saveError = this.saveNotice = '';
    this.documentFile = file;
    this.savedDocumentFile = file;
    this.hostHistory = [];
    this.hostIndex = this.hostBaseline = 0;
    this.addContext(null);

    try {
      const arrayBuffer = await file.arrayBuffer();
      if (revision !== this.revision || this.file !== file || !this.isConnected) return;
      this.pdfFile = {
        id: crypto.randomUUID(),
        name: file.name,
        content: arrayBuffer,
      };
    } catch (e) {
      if (revision !== this.revision) return;
      console.error('Failed to read PDF file:', e);
      this.error = 'Failed to read PDF file';
    } finally {
      if (revision === this.revision) this.loading = false;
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
          .engine=${live(this.engine)}
          .file=${live(this.pdfFile)}
          .password=${''}
          .configProvider=${live(this.configuration)}
          @pdf-open-success=${this.onOpenSuccess}
          @pdf-open-failure=${this.onOpenFailure}
        >
          <pdf-toolbar @pdf-toolbar-plugins-change=${this.onPluginsChange}></pdf-toolbar>
          ${this.saving ? html`<p class="save-status" role="status">${t('editing-host-saving', 'Waiting for the host to save the file...')}</p>` : nothing}
          ${this.saveError ? html`<p class="save-status save-error" role="alert">${this.saveError}</p>` : nothing}
          ${this.saveNotice ? html`<p class="save-status" role="status">${this.saveNotice}</p>` : nothing}
          <div class="pdf-body">
            <!-- Keep native editor shortcuts listening on the pages' ancestor. -->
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
