import { css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { LocalizedLitElement } from './localized-element';
import { toolbarButton, viewerToolbar } from './viewer-toolbar';
import { EditingExitController } from './editing-exit';
import { EditingDraftController } from './editing-draft';
import { t } from '../common/Localization';
import { confirmDiscardChanges, persistEditedFile, protectUnsavedChanges, type SaveFileHandler } from '../common/editing';
import { hasEditingFeature, type EditingFeature } from '../common/editing-features';
import { exportRaster, openRasterImage, renderRaster, type ImageOperation } from '../common/image-editing';

@customElement('image-editor')
export class ImageEditor extends LocalizedLitElement {
  static styles = css`
    :host { display: block; min-width: 0; }
    [hidden] { display: none !important; }
    .status, .error { padding: 0.75rem 1rem; overflow-wrap: anywhere; }
    .error { color: var(--error, #dc2626); }
    .image-layout { min-height: min(320px, 70vh); }
    fieldset { min-width: 0; display: flex; flex-direction: column; gap: 0.75rem; margin: 0.75rem; padding: 0; border: 0; }
    fieldset label { display: flex; flex-direction: column; gap: 0.25rem; }
    input { width: 100%; box-sizing: border-box; }
    input, button { color: var(--text, #222); background: var(--background, #fff); }
    .canvas { display: flex; justify-content: center; overflow: auto; }
    canvas { max-width: 100%; max-height: 70vh; object-fit: contain; }
  `;

  @property({ attribute: false }) file: File | null = null;
  @property({ attribute: false }) editingFeatures: readonly EditingFeature[] | null = null;
  @property({ attribute: false }) saveFile: SaveFileHandler | null = null;
  @state() private editing = false;
  @state() private started = false;
  @state() private busy = false;
  @state() private dirty = false;
  @state() private error = '';
  @state() private notice = '';
  @state() private canvas: HTMLCanvasElement | null = null;
  @state() private width = '';
  @state() private height = '';
  @state() private cropX = '0';
  @state() private cropY = '0';
  @state() private cropWidth = '';
  @state() private cropHeight = '';
  @state() private panel: 'resize' | 'crop' | null = null;
  private panelFocus: HTMLElement | null = null;
  private bitmap: ImageBitmap | null = null;
  private history: ImageOperation[][] = [[]];
  private bases = new WeakMap<ImageOperation[], File>();
  private bitmapFile: File | null = null;
  private baseline = this.history[0];
  private committed = this.history[0];
  private index = 0;
  private savedIndex = 0;
  private revision = 0;
  private removeProtection: (() => void) | null = null;
  readonly draftSync = new EditingDraftController(this,
    () => ({ file: this.file, key: this.history[this.index], dirty: this.dirty, busy: this.busy,
      error: this.error, initialized: this.started,
      editing: this.editing ? { active: true, mode: this.panel } : { active: false, mode: null } }),
    async () => {
      if (!this.file) throw new Error('No image file is available.');
      if (!this.history[this.index].length) return this.bases.get(this.history[this.index]) ?? this.file;
      if (!this.canvas) throw new Error('The image canvas is unavailable.');
      return exportRaster(this.canvas, this.file);
    }, { prepare: file => this.prepareHostEdit(file), save: () => this.saveFromHost() });
  private exit = new EditingExitController(this, {
    dirty: () => this.uncommitted,
    busy: () => this.busy,
    discard: () => this.discard(true),
    leave: () => this.publish(false),
  });

  connectedCallback() {
    super.connectedCallback();
    this.removeProtection = protectUnsavedChanges(() => this.dirty, () => this.busy);
    this.addEventListener('keydown', this.shortcut);
    if (this.started || this.busy) void this.load();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.revision++;
    this.removeProtection?.();
    this.removeProtection = null;
    this.removeEventListener('keydown', this.shortcut);
    this.panel = null;
    this.panelFocus = null;
    this.release();
  }

  protected willUpdate(changed: Map<string, unknown>) {
    if (changed.has('editingFeatures') && this.panel && !hasEditingFeature(this.editingFeatures, this.panel)) this.closePanel();
    if (!changed.has('file')) return;
    this.exit.reset();
    this.revision++;
    this.release();
    this.history = [[]];
    this.bases = new WeakMap();
    this.bitmapFile = null;
    this.committed = this.baseline = this.history[0];
    this.index = this.savedIndex = 0;
    this.editing = this.started = this.busy = this.dirty = false;
    this.error = this.notice = '';
    this.panel = null;
    this.panelFocus = null;
  }

  private togglePanel(tool: 'resize' | 'crop', event: MouseEvent) {
    if (this.busy || !hasEditingFeature(this.editingFeatures, tool)) return;
    if (this.panel === tool) {
      this.closePanel();
      return;
    }
    const button = event.currentTarget;
    if (button instanceof HTMLElement) {
      const toggle = button.closest('.ui-toolbar')?.querySelector<HTMLElement>('.ui-toolbar-tools .ui-toolbar-menu-toggle');
      this.panelFocus = toggle?.getClientRects().length ? toggle : button;
    }
    this.panel = tool;
  }

  private closePanel = () => {
    this.panel = null;
    this.panelFocus?.focus();
    this.panelFocus = null;
  };

  private release() {
    this.bitmap?.close();
    this.bitmap = null;
    if (this.canvas) this.canvas.width = this.canvas.height = 0;
    this.canvas = null;
  }

  private fields() {
    this.width = this.cropWidth = String(this.canvas?.width ?? '');
    this.height = this.cropHeight = String(this.canvas?.height ?? '');
    this.cropX = this.cropY = '0';
  }

  private async load(index = this.index) {
    const original = this.file;
    const file = this.bases.get(this.history[index]) ?? original;
    if (!file) return false;
    const revision = ++this.revision;
    this.busy = true;
    this.error = '';
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await openRasterImage(file);
      if (revision !== this.revision || this.file !== original || !this.isConnected) return false;
      const canvas = renderRaster(bitmap, this.history[index]);
      this.release();
      this.bitmap = bitmap;
      this.bitmapFile = file;
      bitmap = null;
      this.canvas = canvas;
      this.started = true;
      this.fields();
      return true;
    } catch (error) {
      if (revision === this.revision) this.error = error instanceof Error ? error.message : String(error);
      return false;
    } finally {
      bitmap?.close();
      if (revision === this.revision) this.busy = false;
    }
  }

  private edit = async () => {
    if (this.busy || !(['rotate', 'flip', 'resize', 'crop'] as const).some(feature => hasEditingFeature(this.editingFeatures, feature))) return;
    this.editing = true;
    if (!this.bitmap) await this.load();
  };

  private apply(operation: ImageOperation) {
    if (this.busy || !hasEditingFeature(this.editingFeatures, operation.kind) || !this.bitmap || !this.canvas) return;
    if ((operation.kind === 'resize' || (operation.kind === 'crop' && operation.x === 0 && operation.y === 0))
      && operation.width === this.canvas.width && operation.height === this.canvas.height) return;
    try {
      const operations = [...this.history[this.index], operation];
      const base = this.bases.get(this.history[this.index]);
      if (base) this.bases.set(operations, base);
      const canvas = renderRaster(this.bitmap, operations);
      if (this.savedIndex > this.index) this.savedIndex = -1;
      this.history = [...this.history.slice(0, this.index + 1), operations];
      this.index++;
      if (this.history.length > 20) { this.history.shift(); this.index--; this.savedIndex--; }
      this.canvas.width = this.canvas.height = 0;
      this.canvas = canvas;
      this.dirty = this.index !== this.savedIndex;
      this.error = this.notice = '';
      this.fields();
    } catch (error) { this.error = error instanceof Error ? error.message : String(error); }
  }

  private integer(value: string) {
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new Error(t('editing-image-dimensions', 'Use positive integer dimensions up to 8192 per side and 16,777,216 pixels.'));
    }
    return Number(value);
  }

  private resize = () => {
    try { this.apply({ kind: 'resize', width: this.integer(this.width), height: this.integer(this.height) }); }
    catch (error) { this.error = error instanceof Error ? error.message : String(error); }
  };

  private crop = () => {
    try { this.apply({ kind: 'crop', x: this.integer(this.cropX), y: this.integer(this.cropY),
      width: this.integer(this.cropWidth), height: this.integer(this.cropHeight) }); }
    catch (error) { this.error = error instanceof Error ? error.message : String(error); }
  };

  private async moveHistory(offset: number) {
    const index = this.index + offset;
    if (this.busy || !this.bitmap || index < 0 || index >= this.history.length) return;
    try {
      const file = this.bases.get(this.history[index]) ?? this.file;
      if (file !== this.bitmapFile) {
        if (!await this.load(index)) return;
      } else {
        const canvas = renderRaster(this.bitmap, this.history[index]);
        if (this.canvas) this.canvas.width = this.canvas.height = 0;
        this.canvas = canvas;
      }
      this.index = index;
      this.dirty = this.index !== this.savedIndex;
      this.error = this.notice = '';
      this.fields();
    } catch (error) { this.error = error instanceof Error ? error.message : String(error); }
  }

  private get uncommitted() { return this.history[this.index] !== this.committed; }

  private discard = async (confirmed = false) => {
    if (this.busy || !this.bitmap || (!confirmed && (!this.uncommitted || !confirmDiscardChanges()))) return false;
    try {
      const previousHistory = this.history;
      this.history = [this.committed];
      if ((this.bases.get(this.committed) ?? this.file) === this.bitmapFile) {
        const canvas = renderRaster(this.bitmap, this.committed);
        if (this.canvas) this.canvas.width = this.canvas.height = 0;
        this.canvas = canvas;
      } else if (!await this.load(0)) { this.history = previousHistory; return false; }
      this.index = 0;
      this.savedIndex = this.committed === this.baseline ? 0 : -1;
      this.dirty = this.savedIndex !== 0;
      this.error = this.notice = '';
      this.fields();
      return true;
    } catch (error) { this.error = error instanceof Error ? error.message : String(error); return false; }
  };

  private async prepareHostEdit(file: File) {
    const bitmap = await openRasterImage(file);
    let applied = false;
    let canvas: HTMLCanvasElement;
    try { canvas = renderRaster(bitmap, []); }
    catch (error) { bitmap.close(); throw error; }
    return { apply: () => {
      const operations: ImageOperation[] = [];
      this.bases.set(operations, file);
      if (this.savedIndex > this.index) this.savedIndex = -1;
      this.history = [...this.history.slice(0, this.index + 1), operations];
      this.index++;
      if (this.history.length > 20) { this.history.shift(); this.index--; this.savedIndex--; }
      this.release();
      this.bitmap = bitmap;
      this.bitmapFile = file;
      this.canvas = canvas;
      this.editing = this.started = this.dirty = true;
      this.error = this.notice = '';
      this.fields();
      applied = true;
    }, dispose: () => {
      if (!applied) { bitmap.close(); canvas.width = canvas.height = 0; }
    } };
  }

  private async saveFromHost() {
    if (!this.started) await this.edit();
    return this.publish(true, true);
  }

  private async publish(download: boolean, force = false) {
    if (this.busy || !this.file || (download && !this.dirty && !force)) return false;
    const needsCanvas = download || this.history[this.index].length > 0;
    if (needsCanvas && !this.canvas) {
      this.error = t('editing-image-canvas', 'The image canvas is unavailable.');
      return false;
    }
    const file = this.file;
    const revision = this.revision;
    this.busy = true;
    try {
      const result = this.canvas && needsCanvas ? await exportRaster(this.canvas, file) : this.bases.get(this.history[this.index]) ?? file;
      if (revision !== this.revision || this.file !== file || !this.isConnected) return false;
      if (download) {
        const notice = await persistEditedFile(result, this.renderRoot, this.saveFile);
        if (revision !== this.revision || this.file !== file || !this.isConnected) return false;
        this.baseline = this.history[this.index];
        this.savedIndex = this.index;
        this.dirty = false;
        this.notice = notice;
        this.draftSync.saved(result);
      } else {
        this.dispatchEvent(new CustomEvent('source-preview', { detail: result, bubbles: true, composed: true }));
        this.committed = this.history[this.index];
        this.editing = false;
        this.panel = null;
        this.panelFocus = null;
      }
      this.error = '';
      return true;
    } catch (error) {
      if (revision === this.revision) this.error = error instanceof Error ? error.message : String(error);
      return false;
    } finally { if (revision === this.revision) this.busy = false; }
  }

  private shortcut = (event: KeyboardEvent) => {
    if ((!this.editing && !this.started) || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
    event.preventDefault();
    event.stopPropagation();
    void this.publish(!this.editing, !this.editing);
  };

  private numberInput(label: string, value: string, update: (value: string) => void, min = 1) {
    return html`<label>${label}<input class="ui-control" type="number" min=${min} step="1" .value=${value}
      ?disabled=${this.busy} @input=${(event: Event) => update((event.target as HTMLInputElement).value)}></label>`;
  }

  render() {
    return html`
      ${viewerToolbar({
        exclusive: this.editing,
        tools: this.editing && this.started && this.canvas ? html`
          ${hasEditingFeature(this.editingFeatures, 'rotate') ? html`
            ${toolbarButton(t('editing-image-rotate-left', 'Rotate left'), () => this.apply({ kind: 'rotate', direction: -1 }), { disabled: this.busy })}
            ${toolbarButton(t('editing-image-rotate-right', 'Rotate right'), () => this.apply({ kind: 'rotate', direction: 1 }), { disabled: this.busy })}` : nothing}
          ${hasEditingFeature(this.editingFeatures, 'flip') ? html`
            ${toolbarButton(t('editing-image-flip-horizontal', 'Flip horizontally'), () => this.apply({ kind: 'flip', axis: 'horizontal' }), { disabled: this.busy })}
            ${toolbarButton(t('editing-image-flip-vertical', 'Flip vertically'), () => this.apply({ kind: 'flip', axis: 'vertical' }), { disabled: this.busy })}` : nothing}
          ${hasEditingFeature(this.editingFeatures, 'resize') ? toolbarButton(t('editing-image-resize', 'Resize'), event => this.togglePanel('resize', event),
            { disabled: this.busy, pressed: this.panel === 'resize' }) : nothing}
          ${hasEditingFeature(this.editingFeatures, 'crop') ? toolbarButton(t('editing-image-crop', 'Crop'), event => this.togglePanel('crop', event),
            { disabled: this.busy, pressed: this.panel === 'crop' }) : nothing}
        ` : nothing,
        edit: this.editing && this.started ? html`
          ${toolbarButton(t('editing-undo', 'Undo'), () => this.moveHistory(-1), { disabled: this.busy || !this.bitmap || this.index === 0 })}
          ${toolbarButton(t('editing-redo', 'Redo'), () => this.moveHistory(1), { disabled: this.busy || !this.bitmap || this.index === this.history.length - 1 })}
          ${toolbarButton(t('editing-discard', 'Discard changes'), () => this.discard(), { disabled: this.busy || !this.bitmap || !this.uncommitted })}
        ` : nothing,
        actions: !this.editing ? html`
          ${toolbarButton(t('toolbar-edit', 'Edit'), this.edit, { disabled: this.busy })}
          ${this.started ? toolbarButton(t('editing-save-as', 'Save As'), () => this.publish(true, true), { disabled: this.busy || !this.canvas }) : nothing}
        ` : html`
          ${this.started ? toolbarButton(t('editing-commit', 'Commit'), () => this.publish(false), { disabled: this.busy || !this.canvas }) : nothing}
          ${toolbarButton(t('editing-exit', 'Exit'), this.exit.request, { disabled: this.busy })}
        `,
        info: this.started ? html`<span>${this.dirty ? t('editing-unsaved', 'Unsaved changes') : t('editing-unchanged', 'No unsaved changes')}</span>` : nothing,
      })}
      ${this.exit.render(this.error)}
      ${this.error ? html`<div class="error" role="alert">${this.error}</div>` : nothing}
      ${this.notice ? html`<div class="status" role="status">${this.notice}</div>` : nothing}
      <div ?hidden=${!this.editing}>
        ${this.busy ? html`<div role="status">${t('loading', 'Loading...')}</div>` : nothing}
        ${this.canvas ? html`
          <div class="status">${this.canvas.width} &times; ${this.canvas.height}</div>
          <div class="image-layout ui-viewer-layout">
            ${this.panel ? html`
              <div class="ui-viewer-panels">
              <aside class="ui-viewer-panel" aria-label=${this.panel === 'resize' ? t('editing-image-resize', 'Resize') : t('editing-image-crop', 'Crop')}
                @keydown=${(event: KeyboardEvent) => {
                  if (event.key !== 'Escape') return;
                  event.preventDefault();
                  event.stopPropagation();
                  this.closePanel();
                }}>
                <div class="ui-viewer-panel-header">
                  <span>${this.panel === 'resize' ? t('editing-image-resize', 'Resize') : t('editing-image-crop', 'Crop')}</span>
                  <button type="button" aria-label=${t('toolbar-close-panel', 'Close panel')} @click=${this.closePanel}>X</button>
                </div>
                ${this.panel === 'resize' ? html`
                  <fieldset aria-label=${t('editing-image-resize', 'Resize')}>
                    ${this.numberInput(t('editing-image-width', 'Width'), this.width, value => this.width = value)}
                    ${this.numberInput(t('editing-image-height', 'Height'), this.height, value => this.height = value)}
                    <button type="button" class="ui-control" ?disabled=${this.busy} @click=${this.resize}>${t('editing-image-apply-resize', 'Apply resize')}</button>
                  </fieldset>` : html`
                  <fieldset aria-label=${t('editing-image-crop', 'Crop')}>
                    ${this.numberInput('X', this.cropX, value => this.cropX = value, 0)}
                    ${this.numberInput('Y', this.cropY, value => this.cropY = value, 0)}
                    ${this.numberInput(t('editing-image-width', 'Width'), this.cropWidth, value => this.cropWidth = value)}
                    ${this.numberInput(t('editing-image-height', 'Height'), this.cropHeight, value => this.cropHeight = value)}
                    <button type="button" class="ui-control" ?disabled=${this.busy} @click=${this.crop}>${t('editing-image-apply-crop', 'Apply crop')}</button>
                  </fieldset>`}
              </aside>
              </div>` : nothing}
            <div class="ui-viewer-content"><div class="canvas">${this.canvas}</div></div>
          </div>
        ` : nothing}
      </div>
      <div ?hidden=${this.editing}><slot></slot></div>
    `;
  }
}

declare global { interface HTMLElementTagNameMap { 'image-editor': ImageEditor; } }
