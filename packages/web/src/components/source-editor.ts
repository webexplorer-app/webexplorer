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
import { EditingDraftController } from './editing-draft';
import { t } from '../common/Localization';
import { parseNaoDocument } from '../common/naodoc';
import { compilePlan, PlanError } from '../common/plan';
import { planErrorMessage } from '../common/plan-localization';
import { planLanguage } from './plan-language';
import { confirmDiscardChanges, persistEditedFile, MAX_EDIT_BYTES, protectUnsavedChanges, type SaveFileHandler } from '../common/editing';
import { hasEditingFeature, JSON_EDITING_FORMATS as JSON_FORMATS, supportsJsonEditing, type EditingFeature } from '../common/editing-features';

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
  @property({ type: Boolean }) darkMode = false;
  @property({ attribute: false }) editingFeatures: readonly EditingFeature[] | null = null;
  @property({ attribute: false }) saveFile: SaveFileHandler | null = null;
  @state() private editing = false;
  @state() private started = false;
  @state() private loading = false;
  @state() private dirty = false;
  @state() private canUndo = false;
  @state() private canRedo = false;
  @state() private error: string | PlanError = '';
  @state() private notice = '';
  @state() private structuredMode: 'notebook' | 'json' | 'plan' | null = null;
  private editor: EditorView | null = null;
  private retainedState: EditorState | null = null;
  private baseline = '';
  private publishedDraft: string | null = null;
  private draft = '';
  private separator = '\n';
  private revision = 0;
  private modeRevision = 0;
  private diagnosticsCache: { source: string; format: string; name: string;
    result: { status: 'ready' | 'error'; message?: string } } | null = null;
  private removeProtection: (() => void) | null = null;
  readonly draftSync = new EditingDraftController(this,
    () => ({ file: this.file, key: this.started ? this.draft : this.file, dirty: this.dirty, busy: this.loading,
      error: this.errorMessage, initialized: this.started,
      editing: this.editing
        ? { active: true, mode: this.structuredMode === 'plan' ? 'plan-visual' : this.structuredMode ?? 'source' }
        : { active: false, mode: null },
      render: this.draftDiagnostics() }),
    async () => {
      if (!this.file) throw new Error('No source file is available.');
      if (!this.started) return this.file;
      if (this.format === 'wasm') return (await import('../common/wasm-editing')).compileWasm(this.draft, this.file);
      return this.draftFile();
    }, { prepare: file => this.prepareHostEdit(file), save: () => this.save(true) });
  private exit = new EditingExitController(this, {
    dirty: () => this.uncommitted,
    busy: () => this.loading,
    discard: () => this.discard(true),
    leave: () => this.leave(),
  });

  connectedCallback() {
    super.connectedCallback();
    this.removeProtection = protectUnsavedChanges(() => this.dirty, () => this.loading);
    this.addEventListener('keydown', this.structuredShortcut);
    if (this.started) { this.loading = false; void this.restoreEditor(); }
    else if (this.loading) { this.loading = false; void this.enterEditing(); }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.revision++;
    this.modeRevision++;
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
    } else if (changed.has('editingFeatures') && this.editing && !this.canEditMode(this.structuredMode)) {
      void this.enterEditing();
    }
  }

  private language(): Extension[] {
    const extension = this.file?.name.split('.').pop()?.toLowerCase();
    if (this.format === 'plan') return [planLanguage];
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
        EditorState.transactionFilter.of(transaction => transaction.docChanged
          && (this.loading || !this.canEditMode(this.structuredMode)) ? [] : transaction),
        EditorView.contentAttributes.of({ 'aria-label': t('editing-source', 'Source editor') }),
        EditorView.updateListener.of(update => {
          if (update.docChanged) {
            this.draft = update.state.sliceDoc();
            this.dirty = this.draft !== this.baseline;
            this.draftSync.refresh();
            this.error = this.notice = '';
            this.requestUpdate();
          }
          this.canUndo = undoDepth(update.state) > 0;
          this.canRedo = redoDepth(update.state) > 0;
        }),
        EditorView.domEventHandlers({
          keydown: event => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
              event.preventDefault();
              event.stopPropagation();
              void this.leave();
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

  private canEditMode(mode: 'notebook' | 'json' | 'plan' | null) {
    return hasEditingFeature(this.editingFeatures, mode === 'plan' ? 'plan-visual' : mode ?? 'source')
      && (mode !== 'plan' || this.format === 'plan') && (mode !== 'notebook' || this.format === 'notebook')
      && (mode !== 'json' || supportsJsonEditing(this.format, this.file));
  }

  private async edit(mode: 'notebook' | 'json' | 'plan' | null = null) {
    if (this.loading || !this.canEditMode(mode)) return;
    this.modeRevision++;
    this.structuredMode = mode;
    this.editing = true;
    if (this.started) {
      await this.updateComplete;
      if (!mode) this.editor?.focus();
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
      if (!mode) this.editor?.focus();
    } catch (error) {
      if (revision !== this.revision) return;
      console.error('Failed to open source editor:', error);
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (revision === this.revision) this.loading = false;
    }
  }

  private async editStructured(mode: 'notebook' | 'json' | 'plan') {
    if (this.loading || !this.canEditMode(mode)) return;
    const file = this.file;
    const entering = this.edit(mode);
    const modeRevision = this.modeRevision;
    await entering;
    if (modeRevision !== this.modeRevision || this.loading || !this.started || this.file !== file || !this.isConnected) return;
    const revision = this.revision;
    try {
      if (mode === 'notebook') await import('./notebook-editor');
      else if (mode === 'plan') await import('./plan-editor');
      else await import('./json-editor');
      if (modeRevision !== this.modeRevision || revision !== this.revision || this.file !== file || !this.isConnected || !this.canEditMode(mode)) return;
      this.structuredMode = mode;
    } catch (error) { this.reportError(error); }
  }

  private structuredShortcut = (event: KeyboardEvent) => {
    if (!this.started || !this.canEditMode(this.structuredMode) || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (!['s', 'z', 'y'].includes(key)) return;
    if (key !== 's' && (!this.editing || !this.structuredMode)) return;
    event.preventDefault();
    event.stopPropagation();
    if (this.loading) return;
    if (key === 's') {
      if (this.editing) void this.leave();
      else void this.save(true);
    } else if (this.editor) {
      if (key === 'y' || event.shiftKey) redo(this.editor);
      else undo(this.editor);
    }
  };

  private structuredChange(event: CustomEvent<string>) {
    event.stopPropagation();
    if (!this.editor || this.loading || !this.structuredMode || !this.canEditMode(this.structuredMode)) return;
    this.editor.dispatch({
      changes: { from: 0, to: this.editor.state.doc.length, insert: event.detail },
      annotations: this.structuredMode === 'json' || this.structuredMode === 'plan' ? isolateHistory.of('full') : [],
    });
  }

  private supportsJsonFields() {
    return this.canEditMode('json');
  }

  private enterEditing() {
    if (!this.started && this.format === 'plan' && this.canEditMode('plan')) return this.editStructured('plan');
    if (this.structuredMode && this.canEditMode(this.structuredMode)) return this.editStructured(this.structuredMode);
    if (this.canEditMode(null)) return this.edit();
    const mode = (['json', 'notebook', 'plan'] as const).find(mode => this.canEditMode(mode));
    if (mode) return this.editStructured(mode);
  }

  private validate() {
    if (new TextEncoder().encode(this.draft).byteLength > MAX_EDIT_BYTES) {
      throw new Error(t('editing-size-limit', 'Source editing is limited to 5 MB; the original will not be truncated.'));
    }
    const source = this.draft.replace(/^\uFEFF/, '');
    const extension = this.file?.name.split('.').pop()?.toLowerCase();
    if (this.format === 'plan') {
      compilePlan(source);
    } else if (JSON_FORMATS.has(this.format) || ['json', 'tmj', 'gltf'].includes(extension ?? '')) {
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

  private draftDiagnostics(): { status: 'ready' | 'error' | 'not-reported'; message?: string } {
    const name = this.file?.name ?? '';
    if (!this.started || !(this.format === 'plan' || this.format === 'drawio' || JSON_FORMATS.has(this.format)
      || /\.(json|tmj|gltf|xml|svg|tmx)$/i.test(name))) return { status: 'not-reported' };
    const cached = this.diagnosticsCache;
    if (cached?.source === this.draft && cached.format === this.format && cached.name === name) return cached.result;
    let result: { status: 'ready' | 'error'; message?: string };
    try { this.validate(); result = { status: 'ready' }; }
    catch (error) { result = { status: 'error', message: error instanceof Error ? error.message : String(error) }; }
    this.diagnosticsCache = { source: this.draft, format: this.format, name, result };
    return result;
  }

  private async prepareHostEdit(file: File) {
    if (file.size > MAX_EDIT_BYTES) throw new Error('Source editing is limited to 5 MB.');
    const source = this.format === 'wasm'
      ? await (await import('../common/wasm-editing')).wasmSource(file)
      : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
    const endings = source.match(/\r\n|\r|\n/g) ?? [];
    if (endings.some(ending => ending !== (this.started ? this.separator : endings[0]))) {
      throw new Error('Host edits must preserve the document line endings.');
    }
    await this.enterEditing();
    if (!this.editor || !this.started) throw new Error(this.errorMessage || 'The source editor is not ready.');
    if (endings.some(ending => ending !== this.separator)) throw new Error('Host edits must preserve the document line endings.');
    return { apply: () => {
      if (!this.editor) throw new Error('The source editor is not ready.');
      this.editor.dispatch({
        changes: { from: 0, to: this.editor.state.doc.length, insert: source },
        annotations: isolateHistory.of('full'),
      });
    } };
  }

  private get errorMessage() {
    return this.error instanceof PlanError ? planErrorMessage(this.error) : this.error;
  }

  private reportError(error: unknown) {
    console.error('Source editing failed:', error);
    this.error = error instanceof PlanError ? error : error instanceof Error ? error.message : String(error);
  }

  private publishPreview(file: File) {
    this.publishedDraft = this.draft;
    this.dispatchEvent(new CustomEvent<File>('source-preview', { detail: file, bubbles: true, composed: true }));
  }

  private get uncommitted() { return this.started && this.draft !== this.publishedDraft; }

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

  private async save(force = false) {
    if (force && !this.started) await this.enterEditing();
    if (!this.started || this.loading || (!this.dirty && !force) || !this.canEditMode(this.structuredMode)) return false;
    if (this.format === 'wasm') {
      return this.publishWasm(true);
    }
    const revision = this.revision;
    const original = this.file;
    const draft = this.draft;
    this.loading = !!this.saveFile;
    try {
      this.validate();
      const file = this.draftFile();
      const notice = await persistEditedFile(file, this.renderRoot, this.saveFile);
      if (revision !== this.revision || this.file !== original || this.draft !== draft || !this.isConnected) return false;
      this.baseline = draft;
      this.dirty = false;
      this.error = '';
      this.notice = notice;
      this.draftSync.saved(file);
      return true;
    } catch (error) { if (revision === this.revision) this.reportError(error); return false; }
    finally { if (revision === this.revision) this.loading = false; }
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
        const notice = await persistEditedFile(file, this.renderRoot, this.saveFile);
        if (revision !== this.revision || this.file !== original || this.draft !== draft || !this.isConnected) return false;
        this.baseline = draft;
        this.dirty = false;
        this.notice = notice;
        this.draftSync.saved(file);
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
    if (this.loading || (!confirmed && (!this.uncommitted || !confirmDiscardChanges()))) return false;
    this.draft = this.publishedDraft ?? this.baseline;
    this.editor?.setState(this.editorState());
    this.dirty = this.draft !== this.baseline;
    this.canUndo = this.canRedo = false;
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
        view: this.editing && (this.supportsJsonFields() || this.format === 'notebook' || this.format === 'plan') ? toolbarSelect(
          t('editing-mode', 'Editing mode'), this.structuredMode ?? 'source', [
            ...(this.canEditMode(null) ? [{ value: 'source', label: this.format === 'plan' ? t('plan-write', 'Write plan') : t('editing-edit', 'Edit source') }] : []),
            ...(this.canEditMode('notebook') ? [{ value: 'notebook', label: t('editing-notebook', 'Edit notebook cells') }] : []),
            ...(this.supportsJsonFields() ? [{ value: 'json', label: t('editing-json-fields', 'Edit JSON fields') }] : []),
            ...(this.canEditMode('plan') ? [{ value: 'plan', label: t('plan-visual', 'Arrange steps') }] : []),
          ], mode => mode === 'source' ? this.edit() : mode === 'json' || mode === 'notebook' || mode === 'plan' ? this.editStructured(mode) : undefined,
          this.loading,
        ) : nothing,
        edit: this.editing ? html`
          ${this.started ? html`
            ${toolbarButton(t('editing-undo', 'Undo'), () => { if (this.editor) undo(this.editor); }, { disabled: this.loading || !this.editing || !this.canUndo })}
            ${toolbarButton(t('editing-redo', 'Redo'), () => { if (this.editor) redo(this.editor); }, { disabled: this.loading || !this.editing || !this.canRedo })}
            ${toolbarButton(t('editing-discard', 'Discard changes'), () => this.discard(), { disabled: this.loading || !this.uncommitted })}
          ` : nothing}
        ` : nothing,
        actions: !this.editing ? html`
          ${([null, 'json', 'notebook', 'plan'] as const).some(mode => this.canEditMode(mode))
            ? toolbarButton(t('toolbar-edit', 'Edit'), () => this.enterEditing(), { disabled: this.loading }) : nothing}
          ${this.started ? toolbarButton(t('editing-save-as', 'Save As'), () => this.save(true), { disabled: this.loading }) : nothing}
        ` : html`
          ${this.started ? toolbarButton(t('editing-commit', 'Commit'), () => this.leave(), { disabled: this.loading }) : nothing}
          ${toolbarButton(t('editing-exit', 'Exit'), this.exit.request, { disabled: this.loading })}
        `,
        info: this.started ? html`${this.dirty ? t('editing-unsaved', 'Unsaved changes') : t('editing-unchanged', 'No unsaved changes')}` : nothing,
      })}
      ${this.exit.render(this.errorMessage)}
      ${this.loading ? html`<div class="status" role="status">${t('loading', 'Loading')}</div>` : nothing}
      ${this.error ? html`<div class="error" role="alert">${this.errorMessage}</div>` : nothing}
      ${this.notice ? html`<div class="status" role="status">${this.notice}</div>` : nothing}
      ${this.editing && this.format === 'wasm' ? html`<div class="status">${t('editing-wasm-warning', 'WAT is a generated source representation. Save As rebuilds WebAssembly; custom/debug sections may change or be lost. Modules are never executed.')}</div>` : nothing}
      <div class="editor" ?hidden=${!this.editing || !!this.structuredMode || !this.started || this.loading || !this.canEditMode(null)}></div>
      ${this.format === 'notebook' && this.started && this.structuredMode === 'notebook' ? html`
        <notebook-editor ?hidden=${!this.editing || this.loading} .source=${this.draft}
          @notebook-source-change=${this.structuredChange}></notebook-editor>` : nothing}
      ${this.started && this.structuredMode === 'json' ? html`
        <json-editor ?hidden=${!this.editing || this.loading} .source=${this.draft}
          @json-source-change=${this.structuredChange}></json-editor>` : nothing}
      ${this.started && this.structuredMode === 'plan' ? html`
        <plan-editor ?hidden=${!this.editing || this.loading} .source=${this.draft} .darkMode=${this.darkMode}
          @plan-source-change=${this.structuredChange}></plan-editor>` : nothing}
      <div ?hidden=${this.editing}><slot></slot></div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap { 'source-editor': SourceEditor; }
}
