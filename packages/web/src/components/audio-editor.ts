import { css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { LocalizedLitElement } from './localized-element';
import { toolbarButton, viewerToolbar } from './viewer-toolbar';
import { EditingExitController } from './editing-exit';
import { EditingDraftController } from './editing-draft';
import { t } from '../common/Localization';
import { confirmDiscardChanges, persistEditedFile, protectUnsavedChanges, type SaveFileHandler } from '../common/editing';
import { hasEditingFeature, type EditingFeature } from '../common/editing-features';
import { openWav, type WavDocument } from '../common/wav-editing';

@customElement('audio-editor')
export class AudioEditor extends LocalizedLitElement {
  static styles = css`
    :host { display: block; min-width: 0; }
    [hidden] { display: none !important; }
    .status, .error, .warning { padding: 0.75rem 1rem; overflow-wrap: anywhere; }
    .error { color: var(--error, #dc2626); }
    .controls { display: flex; flex-wrap: wrap; gap: 1rem; padding: 1rem; }
    input { width: 120px; }
    input, button { color: var(--text, #222); background: var(--background, #fff); }
  `;
  @property({ attribute: false }) file: File | null = null;
  @property({ attribute: false }) editingFeatures: readonly EditingFeature[] | null = null;
  @property({ attribute: false }) saveFile: SaveFileHandler | null = null;
  @state() private editing = false;
  @state() private started = false;
  @state() private busy = false;
  @state() private dirty = false;
  @state() private start = '0';
  @state() private end = '0';
  @state() private error = '';
  @state() private notice = '';
  private document: WavDocument | null = null;
  @state() private history: File[] = [];
  @state() private index = 0;
  private savedIndex = 0;
  private baseline: File | null = null;
  private committed: File | null = null;
  private revision = 0;
  private removeProtection: (() => void) | null = null;
  readonly draftSync = new EditingDraftController(this,
    () => ({ file: this.file, key: this.history[this.index], dirty: this.dirty, busy: this.busy,
      error: this.error, initialized: this.started,
      editing: this.editing ? { active: true, mode: 'trim' } : { active: false, mode: null } }),
    async () => {
      const file = this.history[this.index] ?? this.file;
      if (!file) throw new Error('No audio file is available.');
      return file;
    }, { prepare: file => this.prepareHostEdit(file), save: () => this.save(true) });
  private exit = new EditingExitController(this, {
    dirty: () => this.uncommitted,
    busy: () => this.busy,
    discard: () => this.discard(true),
    leave: () => this.leave(),
  });

  connectedCallback() {
    super.connectedCallback();
    this.removeProtection = protectUnsavedChanges(() => this.dirty, () => this.busy);
    this.addEventListener('keydown', this.shortcut);
    if (this.started || this.busy) void this.load(this.history[this.index] ?? this.file);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.revision++;
    this.document = null;
    this.removeProtection?.();
    this.removeProtection = null;
    this.removeEventListener('keydown', this.shortcut);
  }

  protected willUpdate(changed: Map<string, unknown>) {
    if (!changed.has('file')) return;
    this.exit.reset();
    this.revision++;
    this.document = null;
    this.history = this.file ? [this.file] : [];
    this.committed = this.baseline = this.file;
    this.index = this.savedIndex = 0;
    this.editing = this.started = this.busy = this.dirty = false;
    this.start = this.end = '0';
    this.error = this.notice = '';
  }

  private async load(file: File | null | undefined) {
    if (!file) return false;
    const original = this.file;
    const revision = ++this.revision;
    this.busy = true;
    this.error = '';
    try {
      const document = await openWav(file);
      if (revision !== this.revision || this.file !== original || !this.isConnected) return false;
      this.document = document;
      this.start = '0';
      this.end = String(document.frames);
      this.started = true;
      return true;
    } catch (error) {
      if (revision === this.revision) this.error = error instanceof Error ? error.message : String(error);
      return false;
    } finally { if (revision === this.revision) this.busy = false; }
  }

  private edit = async () => {
    if (this.busy || !hasEditingFeature(this.editingFeatures, 'trim')) return;
    this.editing = true;
    if (!this.document) await this.load(this.history[this.index] ?? this.file);
  };

  private apply = async () => {
    if (this.busy || !hasEditingFeature(this.editingFeatures, 'trim') || !this.document) return;
    const start = Number(this.start);
    const end = Number(this.end);
    try {
      if (!/^\d+$/.test(this.start) || !/^\d+$/.test(this.end)) {
        throw new Error(t('editing-audio-range', 'Choose a non-empty range within the current audio.'));
      }
      if (start === 0 && end === this.document.frames) { this.error = ''; return; }
      const file = this.document.trim(start, end);
      if (!await this.load(file)) return;
      if (this.savedIndex > this.index) this.savedIndex = -1;
      this.history = [...this.history.slice(0, this.index + 1), file];
      this.index++;
      if (this.history.length > 20) { this.history.shift(); this.index--; this.savedIndex--; }
      this.dirty = this.index !== this.savedIndex;
      this.notice = '';
    } catch (error) { this.error = error instanceof Error ? error.message : String(error); }
  };

  private async prepareHostEdit(file: File) {
    const document = await openWav(file);
    return { apply: () => {
      if (this.savedIndex > this.index) this.savedIndex = -1;
      this.history = [...this.history.slice(0, this.index + 1), file];
      this.index++;
      this.document = document;
      if (this.history.length > 20) { this.history.shift(); this.index--; this.savedIndex--; }
      this.start = '0';
      this.end = String(document.frames);
      this.editing = this.started = this.dirty = true;
      this.error = this.notice = '';
    } };
  }

  private async moveHistory(offset: number) {
    const index = this.index + offset;
    if (this.busy || !hasEditingFeature(this.editingFeatures, 'trim') || index < 0 || index >= this.history.length) return;
    if (!await this.load(this.history[index])) return;
    this.index = index;
    this.dirty = this.index !== this.savedIndex;
    this.notice = '';
  }

  private get uncommitted() { return (this.history[this.index] ?? this.file) !== this.committed; }

  private discard = async (confirmed = false) => {
    if (this.busy || !this.committed || (!confirmed && (!this.uncommitted || !confirmDiscardChanges()))) return false;
    if (!await this.load(this.committed)) return false;
    this.history = [this.committed];
    this.index = 0;
    this.savedIndex = this.committed === this.baseline ? 0 : -1;
    this.dirty = this.savedIndex !== 0;
    this.notice = '';
    return true;
  };

  private leave = () => {
    if (this.busy) return false;
    const file = this.history[this.index] ?? this.file;
    if (!file) return false;
    this.dispatchEvent(new CustomEvent('source-preview', { detail: file, bubbles: true, composed: true }));
    this.committed = file;
    this.editing = false;
    return true;
  };

  private save = async (force = false) => {
    if (force && !this.started) await this.edit();
    if (this.busy || !hasEditingFeature(this.editingFeatures, 'trim') || (!this.dirty && !force) || !this.document) return false;
    const revision = this.revision;
    const file = this.history[this.index];
    const index = this.index;
    this.busy = !!this.saveFile;
    try {
      const notice = await persistEditedFile(file, this.renderRoot, this.saveFile);
      if (revision !== this.revision || !this.isConnected || this.history[this.index] !== file || this.index !== index) return false;
      this.baseline = file;
      this.savedIndex = this.index;
      this.dirty = false;
      this.error = '';
      this.notice = notice;
      this.draftSync.saved(file);
      return true;
    } catch (error) { if (revision === this.revision) this.error = error instanceof Error ? error.message : String(error); return false; }
    finally { if (revision === this.revision) this.busy = false; }
  };

  private shortcut = (event: KeyboardEvent) => {
    if ((!this.editing && !this.started) || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
    event.preventDefault();
    event.stopPropagation();
    if (this.editing) void this.leave();
    else void this.save(true);
  };

  render() {
    return html`
      ${viewerToolbar({
        exclusive: this.editing,
        edit: this.editing && this.started ? html`
          ${toolbarButton(t('editing-undo', 'Undo'), () => this.moveHistory(-1), { disabled: this.busy || !this.document || this.index === 0 })}
          ${toolbarButton(t('editing-redo', 'Redo'), () => this.moveHistory(1), { disabled: this.busy || !this.document || this.index === this.history.length - 1 })}
          ${toolbarButton(t('editing-discard', 'Discard changes'), () => this.discard(), { disabled: this.busy || !this.document || !this.uncommitted })}
        ` : nothing,
        actions: !this.editing ? html`
          ${toolbarButton(t('toolbar-edit', 'Edit'), this.edit, { disabled: this.busy })}
          ${this.started ? toolbarButton(t('editing-save-as', 'Save As'), () => this.save(true), { disabled: this.busy || !this.document }) : nothing}
        ` : html`
          ${this.started ? toolbarButton(t('editing-commit', 'Commit'), () => this.leave(), { disabled: this.busy || !this.document }) : nothing}
          ${toolbarButton(t('editing-exit', 'Exit'), this.exit.request, { disabled: this.busy })}
        `,
        info: this.started ? html`${this.dirty ? t('editing-unsaved', 'Unsaved changes') : t('editing-unchanged', 'No unsaved changes')}` : nothing,
      })}
      ${this.exit.render(this.error)}
      ${this.error ? html`<div class="error" role="alert">${this.error}</div>` : nothing}
      ${this.notice ? html`<div class="status" role="status">${this.notice}</div>` : nothing}
      <div ?hidden=${!this.editing}>
        <div class="warning">${t('editing-audio-warning', 'Trim keeps original WAV samples without re-encoding. Export drops ancillary metadata. Ranges are sample frames, with an exclusive end; press Apply trim to change the draft.')}</div>
        ${this.busy ? html`<div class="status" role="status">${t('loading', 'Loading')}</div>` : nothing}
        ${this.document ? html`
          <div class="status">${this.document.frames} ${t('editing-audio-frames', 'frames')} /
            ${this.document.sampleRate} Hz / ${this.document.channels} ${t('editing-audio-channels', 'channels')}</div>
          <div class="controls">
            <label>${t('editing-audio-start', 'Start frame')}<input type="number" min="0" step="1"
              .value=${this.start} ?disabled=${this.busy}
              @input=${(event: Event) => this.start = (event.target as HTMLInputElement).value}></label>
            <label>${t('editing-audio-end', 'End frame (exclusive)')}<input type="number" min="1" step="1"
              .value=${this.end} ?disabled=${this.busy}
              @input=${(event: Event) => this.end = (event.target as HTMLInputElement).value}></label>
            <button ?disabled=${this.busy || !this.document.frames} @click=${this.apply}>${t('editing-audio-apply', 'Apply trim')}</button>
          </div>
        ` : nothing}
      </div>
      <div ?hidden=${this.editing}><slot></slot></div>
    `;
  }
}

declare global { interface HTMLElementTagNameMap { 'audio-editor': AudioEditor; } }
