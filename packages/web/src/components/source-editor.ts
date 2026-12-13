import { css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { basicSetup } from 'codemirror';
import { json } from '@codemirror/lang-json';
import { xml } from '@codemirror/lang-xml';
import { markdown } from '@codemirror/lang-markdown';
import { javascript } from '@codemirror/lang-javascript';
import { LocalizedLitElement } from './localized-element';
import { toolbarButton, toolbarSelect, viewerToolbar } from './viewer-toolbar';
import { EditingExitController } from './editing-exit';
import { t } from '../common/Localization';
import { parseNaoDocument } from '../common/naodoc';
import { confirmDiscardChanges, downloadEditedFile, MAX_EDIT_BYTES, protectUnsavedChanges } from '../common/editing';

const JSON_FORMATS = new Set(['naodoc', 'vega', 'geojson', 'excalidraw', 'notebook', 'clipboard']);

@customElement('source-editor')
export class SourceEditor extends LocalizedLitElement {
  static styles = css`
    :host { display: block; min-width: 0; }
    [hidden] { display: none !important; }
    .status, .error { padding: 0.75rem 1rem; overflow-wrap: anywhere; }
    .error { color: var(--error, #dc2626); }
    .editor { border-block: 1px solid var(--border, #ddd); }
    .cm-editor { min-height: 320px; max-height: 75vh; color: var(--text, #222); background: var(--background, #fff); }
    .cm-scroller { overflow: auto; }
    .cm-gutters { color: var(--text-secondary, #666); background: var(--surface, #f5f5f5); border-color: var(--border, #ddd); }
    .cm-cursor { border-left-color: var(--text, #222); }
  `;

  @property({ attribute: false }) file: File | null = null;
  @property() format = 'code';
  @state() private editing = false;
  @state() private started = false;
  @state() private loading = false;
  @state() private dirty = false;
  @state() private canUndo = false;
  @state() private canRedo = false;
  @state() private error = '';
  @state() private notice = '';
  @state() private structuredMode: 'notebook' | 'json' | null = null;
  private editor: EditorView | null = null;
  private retainedState: EditorState | null = null;
  private baseline = '';
  private publishedDraft: string | null = null;
  private draft = '';
  private separator = '\n';
  private revision = 0;
  private removeProtection: (() => void) | null = null;
  private exit = new EditingExitController(this, {
    dirty: () => this.dirty,
    busy: () => this.loading,
    save: () => this.save(),
    discard: () => this.discard(true),
    leave: () => this.leave(),
  });

  connectedCallback() {
    super.connectedCallback();
    this.removeProtection = protectUnsavedChanges(() => this.dirty);
    this.addEventListener('keydown', this.structuredShortcut);
    if (this.started) void this.restoreEditor();
    else if (this.loading) void this.edit();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.revision++;
    this.retainedState = this.editor?.state ?? this.retainedState;
    this.editor?.destroy();
    this.editor = null;
    this.removeProtection?.();
    this.removeProtection = null;
    this.removeEventListener('keydown', this.structuredShortcut);
  }

  updated(changed: Map<string, unknown>) {
    if (changed.has('file')) {
      this.exit.reset();
      this.revision++;
      this.editor?.destroy();
      this.editor = null;
      this.retainedState = null;
      this.baseline = this.draft = '';
      this.publishedDraft = null;
      this.editing = this.started = this.loading = this.dirty = this.canUndo = this.canRedo = false;
      this.error = this.notice = '';
      this.structuredMode = null;
    }
  }

  private language(): Extension[] {
    const extension = this.file?.name.split('.').pop()?.toLowerCase();
    if (JSON_FORMATS.has(this.format) || ['json', 'tmj', 'gltf'].includes(extension ?? '')) return [json()];
    if (this.format === 'drawio' || ['xml', 'svg', 'tmx'].includes(extension ?? '')) return [xml()];
    if (this.format === 'markdown') return [markdown()];
    if (['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs'].includes(extension ?? '')) {
      return [javascript({ typescript: extension === 'ts' || extension === 'tsx', jsx: true })];
    }
    return [];
  }

  private editorState() {
    return EditorState.create({
      doc: this.draft,
      extensions: [
        basicSetup, ...this.language(), EditorState.lineSeparator.of(this.separator),
        EditorView.contentAttributes.of({ 'aria-label': t('editing-source', 'Source editor') }),
        EditorView.updateListener.of(update => {
          if (update.docChanged) {
            this.draft = update.state.sliceDoc();
            this.dirty = this.draft !== this.baseline;
            this.error = this.notice = '';
            if (this.structuredMode) this.requestUpdate();
          }
          this.canUndo = undoDepth(update.state) > 0;
          this.canRedo = redoDepth(update.state) > 0;
        }),
        EditorView.domEventHandlers({
          keydown: event => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
              event.preventDefault();
              event.stopPropagation();
              this.save();
              return true;
            }
            return false;
          },
        }),
      ],
    });
  }

  private mountEditor(state: EditorState) {
    const parent = this.renderRoot.querySelector<HTMLElement>('.editor');
    if (!parent) throw new Error('Source editor container is unavailable');
    this.editor = new EditorView({ state, parent });
  }

  private async restoreEditor() {
    const revision = this.revision;
    try {
      await this.updateComplete;
      if (revision !== this.revision || !this.isConnected || this.editor) return;
      this.mountEditor(this.retainedState ?? this.editorState());
    } catch (error) { this.reportError(error); }
  }

  private async edit() {
    this.structuredMode = null;
    this.editing = true;
    if (this.started) {
      await this.updateComplete;
      this.editor?.focus();
      return;
    }
    const file = this.file;
    if (!file) return;
    const revision = ++this.revision;
    this.loading = true;
    this.error = '';
    try {
      if (file.size > MAX_EDIT_BYTES) throw new Error(t('editing-size-limit', 'Source editing is limited to 5 MB; the original will not be truncated.'));
      const source = this.format === 'wasm'
        ? await (await import('../common/wasm-editing')).wasmSource(file)
        : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
      if (revision !== this.revision) return;
      const endings = source.match(/\r\n|\r|\n/g) ?? [];
      this.separator = endings[0] ?? '\n';
      if (endings.some(ending => ending !== this.separator)) {
        throw new Error(t('editing-line-endings', 'Mixed line endings are not supported for editing. The original is unchanged.'));
      }
      this.baseline = this.draft = source;
      this.publishedDraft = source;
      this.started = true;
      this.loading = false;
      await this.updateComplete;
      if (revision !== this.revision) return;
      this.mountEditor(this.editorState());
      this.editor?.focus();
    } catch (error) {
      if (revision !== this.revision) return;
      console.error('Failed to open source editor:', error);
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (revision === this.revision) this.loading = false;
    }
  }

  private async editStructured(mode: 'notebook' | 'json') {
    const file = this.file;
    await this.edit();
    if (this.loading || !this.started || this.file !== file || !this.isConnected) return;
    const revision = this.revision;
    try {
      if (mode === 'notebook') await import('./notebook-editor');
      else await import('./json-editor');
      if (revision !== this.revision || this.file !== file || !this.isConnected) return;
      this.structuredMode = mode;
    } catch (error) { this.reportError(error); }
  }

  private structuredShortcut = (event: KeyboardEvent) => {
    if (!this.editing || !this.structuredMode || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (!['s', 'z', 'y'].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (this.loading) return;
    if (key === 's') void this.save();
    else if (this.editor) {
      if (key === 'y' || event.shiftKey) redo(this.editor);
      else undo(this.editor);
    }
  };

  private structuredChange(event: CustomEvent<string>) {
    event.stopPropagation();
    if (!this.editor || this.loading) return;
    this.editor.dispatch({
      changes: { from: 0, to: this.editor.state.doc.length, insert: event.detail },
      annotations: this.structuredMode === 'json' ? isolateHistory.of('full') : [],
    });
  }

  private supportsJsonFields() {
    return JSON_FORMATS.has(this.format) || ['json', 'tmj', 'gltf'].includes(this.file?.name.split('.').pop()?.toLowerCase() ?? '');
  }

  private enterEditing() {
    if (this.structuredMode) return this.editStructured(this.structuredMode);
    return this.edit();
  }

  private validate() {
    if (new TextEncoder().encode(this.draft).byteLength > MAX_EDIT_BYTES) {
      throw new Error(t('editing-size-limit', 'Source editing is limited to 5 MB; the original will not be truncated.'));
    }
    const source = this.draft.replace(/^\uFEFF/, '');
    const extension = this.file?.name.split('.').pop()?.toLowerCase();
    if (JSON_FORMATS.has(this.format) || ['json', 'tmj', 'gltf'].includes(extension ?? '')) {
      const data: unknown = JSON.parse(source);
      if (this.format === 'naodoc') parseNaoDocument(data);
    } else if (this.format === 'drawio' || ['xml', 'svg', 'tmx'].includes(extension ?? '')) {
      const document = new DOMParser().parseFromString(source, 'application/xml');
      if (document.querySelector('parsererror')) throw new Error(t('editing-invalid-xml', 'Invalid XML'));
    }
  }

  private draftFile() {
    if (!this.file) throw new Error('No source file is available');
    return new File([this.draft], this.file.name, { type: this.file.type });
  }

  private reportError(error: unknown) {
    console.error('Source editing failed:', error);
    this.error = error instanceof Error ? error.message : String(error);
  }

  private publishPreview(file: File) {
    this.publishedDraft = this.draft;
    this.dispatchEvent(new CustomEvent<File>('source-preview', { detail: file, bubbles: true, composed: true }));
  }

  private async leave() {
    if (this.loading) return false;
    if (!this.started) {
      this.editing = false;
      return true;
    }
    if (this.draft === this.publishedDraft) {
      this.editing = false;
      return true;
    }
    if (this.format === 'wasm') {
      return this.publishWasm(false);
    }
    try {
      this.validate();
      this.publishPreview(this.draftFile());
      this.editing = false;
      this.error = '';
      return true;
    } catch (error) { this.reportError(error); return false; }
  }

  private async save() {
    if (!this.started || this.loading || !this.dirty) return false;
    if (this.format === 'wasm') {
      return this.publishWasm(true);
    }
    try {
      this.validate();
      const file = this.draftFile();
      downloadEditedFile(file, this.renderRoot);
      this.baseline = this.draft;
      this.dirty = false;
      this.error = '';
      this.notice = t('editing-download-started', 'Download started. The original file is unchanged.');
      if (!this.editing) this.publishPreview(file);
      return true;
    } catch (error) { this.reportError(error); return false; }
  }

  private async publishWasm(download: boolean) {
    const original = this.file;
    if (!original) return false;
    const revision = this.revision;
    const draft = this.draft;
    this.loading = true;
    this.error = '';
    try {
      const file = await (await import('../common/wasm-editing')).compileWasm(draft, original);
      if (revision !== this.revision || this.file !== original || this.draft !== draft || !this.isConnected) return false;
      if (download) {
        downloadEditedFile(file, this.renderRoot);
        this.baseline = draft;
        this.dirty = false;
        this.notice = t('editing-download-started', 'Download started. The original file is unchanged.');
        if (!this.editing) this.publishPreview(file);
      } else {
        this.publishPreview(file);
        this.editing = false;
      }
      return true;
    } catch (error) {
      if (revision === this.revision) this.reportError(error);
      return false;
    } finally { if (revision === this.revision) this.loading = false; }
  }

  private discard(confirmed = false) {
    if (this.loading || (!confirmed && (!this.dirty || !confirmDiscardChanges()))) return false;
    this.draft = this.baseline;
    this.editor?.setState(this.editorState());
    this.dirty = this.canUndo = this.canRedo = false;
    this.error = this.notice = '';
    if (!this.editing) {
      if (this.format === 'wasm') void this.publishWasm(false);
      else this.publishPreview(this.draftFile());
    }
    return true;
  }

  render() {
    return html`
      ${viewerToolbar({
        exclusive: this.editing,
        view: this.editing && (this.supportsJsonFields() || this.format === 'notebook') ? toolbarSelect(
          t('editing-mode', 'Editing mode'), this.structuredMode ?? 'source', [
            { value: 'source', label: t('editing-edit', 'Edit source') },
            ...(this.format === 'notebook' ? [{ value: 'notebook', label: t('editing-notebook', 'Edit notebook cells') }] : []),
            ...(this.supportsJsonFields() ? [{ value: 'json', label: t('editing-json-fields', 'Edit JSON fields') }] : []),
          ], mode => mode === 'source' ? this.edit() : mode === 'json' || mode === 'notebook' ? this.editStructured(mode) : undefined,
          this.loading,
        ) : nothing,
        edit: this.editing ? html`
          ${this.started ? html`
            ${toolbarButton(t('editing-undo', 'Undo'), () => { if (this.editor) undo(this.editor); }, { disabled: this.loading || !this.editing || !this.canUndo })}
            ${toolbarButton(t('editing-redo', 'Redo'), () => { if (this.editor) redo(this.editor); }, { disabled: this.loading || !this.editing || !this.canRedo })}
            ${toolbarButton(t('editing-discard', 'Discard changes'), () => this.discard(), { disabled: this.loading || !this.dirty })}
          ` : nothing}
        ` : nothing,
        actions: !this.editing ? toolbarButton(t('toolbar-edit', 'Edit'), () => this.enterEditing(), { disabled: this.loading }) : html`
          ${this.started ? toolbarButton(t('editing-save-as', 'Save As'), () => this.save(), { disabled: this.loading || !this.dirty }) : nothing}
          ${toolbarButton(t('editing-exit', 'Exit'), this.exit.request, { disabled: this.loading })}
        `,
        info: this.started ? html`${this.dirty ? t('editing-unsaved', 'Unsaved changes') : t('editing-unchanged', 'No unsaved changes')}` : nothing,
      })}
      ${this.exit.render(this.error)}
      ${this.loading ? html`<div class="status" role="status">${t('loading', 'Loading')}</div>` : nothing}
      ${this.error ? html`<div class="error" role="alert">${this.error}</div>` : nothing}
      ${this.notice ? html`<div class="status" role="status">${this.notice}</div>` : nothing}
      ${this.editing && this.format === 'wasm' ? html`<div class="status">${t('editing-wasm-warning', 'WAT is a generated source representation. Save As rebuilds WebAssembly; custom/debug sections may change or be lost. Modules are never executed.')}</div>` : nothing}
      <div class="editor" ?hidden=${!this.editing || !!this.structuredMode || !this.started || this.loading}></div>
      ${this.format === 'notebook' && this.started && this.structuredMode === 'notebook' ? html`
        <notebook-editor ?hidden=${!this.editing || this.loading} .source=${this.draft}
          @notebook-source-change=${this.structuredChange}></notebook-editor>` : nothing}
      ${this.started && this.structuredMode === 'json' ? html`
        <json-editor ?hidden=${!this.editing || this.loading} .source=${this.draft}
          @json-source-change=${this.structuredChange}></json-editor>` : nothing}
      <div ?hidden=${this.editing}><slot></slot></div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap { 'source-editor': SourceEditor; }
}
