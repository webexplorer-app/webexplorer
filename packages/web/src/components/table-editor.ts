import { css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { LocalizedLitElement } from './localized-element';
import { toolbarButton, viewerToolbar } from './viewer-toolbar';
import { EditingExitController } from './editing-exit';
import { EditingDraftController } from './editing-draft';
import { t } from '../common/Localization';
import { confirmDiscardChanges, persistEditedFile, MAX_EDIT_BYTES, protectUnsavedChanges, type SaveFileHandler } from '../common/editing';
import { hasEditingFeature, type EditingFeature } from '../common/editing-features';
import type { CellKind, EditableGrid, TableDocument } from '../common/table-editing';

@customElement('table-editor')
export class TableEditor extends LocalizedLitElement {
  static styles = css`
    :host { display: block; min-width: 0; }
    [hidden] { display: none !important; }
    .status, .error, .warning { padding: 0.75rem 1rem; overflow-wrap: anywhere; }
    .error { color: var(--error, #dc2626); }
    .grid { overflow: auto; max-height: 70vh; }
    table { border-collapse: collapse; }
    th, td { border: 1px solid var(--border, #ddd); padding: 0.25rem; }
    textarea { width: 160px; min-height: 2em; }
    textarea, select { color: var(--text, #222); background: var(--background, #fff); }
    .sheets { padding: 0.5rem; }
    .bytes textarea { width: 3em; height: 1.6em; min-height: 0; resize: none; font-family: monospace; }
    .jump { padding: 0.5rem; }
  `;

  @property({ attribute: false }) file: File | null = null;
  @property() format = 'csv';
  @property({ attribute: false }) editingFeatures: readonly EditingFeature[] | null = null;
  @property({ attribute: false }) saveFile: SaveFileHandler | null = null;
  @state() private editing = false;
  @state() private started = false;
  @state() private busy = false;
  @state() private dirty = false;
  @state() private table = '';
  @state() private grid: EditableGrid | null = null;
  @state() private error = '';
  @state() private notice = '';
  @state() private startRow = 0;
  private document: TableDocument | null = null;
  private history: File[] = [];
  private index = 0;
  private savedIndex = 0;
  private baseline: File | null = null;
  private committed: File | null = null;
  private revision = 0;
  private pending: { row: number; column: number; kind: CellKind; text: string } | null = null;
  private removeProtection: (() => void) | null = null;
  readonly draftSync = new EditingDraftController(this,
    () => ({ file: this.file, key: this.pending ?? this.history[this.index], dirty: this.dirty, busy: this.busy,
      error: this.error, initialized: this.started,
      editing: this.editing ? { active: true, mode: this.format === 'hex' || this.format === 'binary' ? 'bytes' : 'cells' }
        : { active: false, mode: null } }),
    async () => {
      const file = this.history[this.index] ?? this.file;
      if (!file) throw new Error('No table file is available.');
      if (!this.pending) return file;
      const pending = { ...this.pending };
      const candidate = await this.openDocument(file);
      try {
        candidate.grid(this.table, this.startRow);
        candidate.update(this.table, pending.row, pending.column, pending.kind, pending.text);
        return candidate.file();
      } finally { candidate.close(); }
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
    this.removeProtection?.();
    this.removeProtection = null;
    this.removeEventListener('keydown', this.shortcut);
    this.document?.close();
    this.document = null;
  }

  protected willUpdate(changed: Map<string, unknown>) {
    if (!changed.has('file')) return;
    this.exit.reset();
    this.revision++;
    this.document?.close();
    this.document = null;
    this.history = this.file ? [this.file] : [];
    this.committed = this.baseline = this.file;
    this.index = this.savedIndex = 0;
    this.editing = this.started = this.busy = this.dirty = false;
    this.error = this.notice = this.table = '';
    this.grid = null;
    this.pending = null;
    this.startRow = 0;
  }

  private shortcut = (event: KeyboardEvent) => {
    if ((!this.editing && !this.started) || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
    event.preventDefault();
    event.stopPropagation();
    if (this.editing) void this.leave();
    else void this.save(true);
  };

  private async load(file: File | null | undefined) {
    if (!file) return false;
    const original = this.file;
    const revision = ++this.revision;
    this.busy = true;
    this.error = '';
    let document: TableDocument | null = null;
    try {
      document = await this.openDocument(file);
      if (revision !== this.revision || !this.isConnected || this.file !== original) return false;
      const table = document.tables.includes(this.table) ? this.table : document.tables[0] ?? '';
      const grid = table ? document.grid(table, this.startRow) : null;
      this.document?.close();
      this.document = document;
      document = null;
      this.table = table;
      this.grid = grid;
      this.started = true;
      return true;
    } catch (error) {
      if (revision === this.revision) this.error = error instanceof Error ? error.message : String(error);
      return false;
    } finally {
      document?.close();
      if (revision === this.revision) this.busy = false;
    }
  }

  private async openDocument(file: File) {
    if (this.format === 'hex' || this.format === 'binary') {
      return (await import('../common/byte-editing')).openByteDocument(file);
    }
    return (await import('../common/table-editing')).openTableDocument(file, this.format);
  }

  private edit = async () => {
    if (this.busy || !this.canEdit()) return;
    this.editing = true;
    if (!this.document) await this.load(this.history[this.index] ?? this.file);
  };
  private canEdit() {
    return hasEditingFeature(this.editingFeatures, ['hex', 'binary'].includes(this.format) ? 'bytes' : 'cells');
  }

  private async prepareHostEdit(file: File) {
    if (file.size > MAX_EDIT_BYTES) throw new Error('Cell editing is limited to 5 MB.');
    const pendingFile = this.pending ? await this.draftSync.snapshot() : null;
    if (pendingFile && pendingFile.size > MAX_EDIT_BYTES) throw new Error('The pending cell exceeds the 5 MB editing limit.');
    const candidate = await this.openDocument(file);
    let applied = false;
    try {
      const table = candidate.tables.includes(this.table) ? this.table : candidate.tables[0] ?? '';
      const grid = table ? candidate.grid(table, 0) : null;
      return { apply: () => {
        this.document?.close();
        this.document = candidate;
        this.table = table;
        this.grid = grid;
        this.startRow = 0;
        if (this.savedIndex > this.index) this.savedIndex = -1;
        this.history = [...this.history.slice(0, this.index + 1), ...(pendingFile ? [pendingFile] : []), file];
        this.index = this.history.length - 1;
        while (this.history.length > 20) { this.history.shift(); this.index--; this.savedIndex--; }
        this.pending = null;
        this.editing = this.started = this.dirty = true;
        this.error = this.notice = '';
        applied = true;
      }, dispose: () => { if (!applied) candidate.close(); } };
    } catch (error) { candidate.close(); throw error; }
  }

  private async updateCell(row: number, column: number, kind: CellKind, text: string) {
    const current = this.grid?.rows[row - (this.grid.rowOffset ?? 0)]?.[column];
    if (this.busy || !this.canEdit() || !current?.editable) return false;
    if (current.kind === kind && current.text === text) {
      this.pending = null;
      this.dirty = this.index !== this.savedIndex;
      return true;
    }
    const revision = this.revision;
    const original = this.file;
    this.busy = true;
    this.error = this.notice = '';
    let candidate: TableDocument | null = null;
    try {
      candidate = await this.openDocument(this.history[this.index]);
      candidate.grid(this.table, this.startRow);
      if (candidate.update(this.table, row, column, kind, text) === false) {
        if (revision !== this.revision || !this.isConnected || this.file !== original) return false;
        this.pending = null;
        this.dirty = this.index !== this.savedIndex;
        this.grid = this.document?.grid(this.table, this.startRow) ?? null;
        return true;
      }
      const next = candidate.file();
      if (next.size > MAX_EDIT_BYTES) throw new Error(t('editing-data-size-limit', 'Cell editing is limited to 5 MB.'));
      const grid = candidate.grid(this.table, this.startRow);
      if (revision !== this.revision || !this.isConnected || this.file !== original) return false;
      if (this.savedIndex > this.index) this.savedIndex = -1;
      this.history = [...this.history.slice(0, this.index + 1), next];
      this.index++;
      if (this.history.length > 20) {
        this.history.shift();
        this.index--;
        this.savedIndex--;
      }
      this.document?.close();
      this.document = candidate;
      candidate = null;
      this.grid = grid;
      this.pending = null;
      this.dirty = this.index !== this.savedIndex;
      return true;
    } catch (error) {
      if (revision === this.revision) {
        this.error = error instanceof Error ? error.message : String(error);
        this.pending = null;
        this.dirty = this.index !== this.savedIndex;
        // Remount the rejected input from the unchanged document.
        this.grid = null;
        await this.updateComplete;
        this.grid = this.document && this.table ? this.document.grid(this.table, this.startRow) : null;
      }
      return false;
    } finally {
      candidate?.close();
      if (revision === this.revision) this.busy = false;
    }
  }

  private async moveHistory(offset: number) {
    if (this.pending && !await this.updateCell(this.pending.row, this.pending.column, this.pending.kind, this.pending.text)) return;
    const index = this.index + offset;
    if (this.busy || !this.canEdit() || index < 0 || index >= this.history.length) return;
    if (!await this.load(this.history[index])) return;
    this.index = index;
    this.dirty = this.index !== this.savedIndex;
  }

  private get uncommitted() { return this.pending !== null || (this.history[this.index] ?? this.file) !== this.committed; }

  private discard = async (confirmed = false) => {
    if (this.busy || !this.committed || (!confirmed && (!this.uncommitted || !confirmDiscardChanges()))) return false;
    if (!await this.load(this.committed)) return false;
    this.history = [this.committed];
    this.pending = null;
    this.index = 0;
    this.savedIndex = this.committed === this.baseline ? 0 : -1;
    this.dirty = this.savedIndex !== 0;
    this.notice = '';
    return true;
  };

  private leave = async () => {
    if (this.busy) return false;
    if (this.pending && !await this.updateCell(this.pending.row, this.pending.column, this.pending.kind, this.pending.text)) return false;
    const file = this.history[this.index] ?? this.file;
    if (!file) return false;
    this.dispatchEvent(new CustomEvent('source-preview', { detail: { file }, bubbles: true, composed: true }));
    this.committed = file;
    this.editing = false;
    return true;
  };

  private save = async (force = false) => {
    if (force && !this.started) await this.edit();
    if (this.busy || !this.canEdit() || (!this.dirty && !force) || !this.started) return false;
    if (this.pending && !await this.updateCell(this.pending.row, this.pending.column, this.pending.kind, this.pending.text)) return false;
    if (!this.isConnected) return false;
    if (!this.dirty && !force) return true;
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

  private async selectTable(event: Event) {
    const table = (event.target as HTMLSelectElement).value;
    if (this.busy) return;
    if (this.pending && !await this.updateCell(this.pending.row, this.pending.column, this.pending.kind, this.pending.text)) return;
    try {
      const grid = this.document?.grid(table) ?? null;
      this.table = table;
      this.grid = grid;
      this.error = '';
    } catch (error) { this.error = error instanceof Error ? error.message : String(error); }
  }

  private inputCell(row: number, column: number, kind: CellKind, text: string) {
    if (this.busy || !this.canEdit()) return;
    const current = this.grid?.rows[row - (this.grid.rowOffset ?? 0)]?.[column];
    this.pending = current?.text === text && current.kind === kind ? null : { row, column, kind, text };
    this.dirty = this.index !== this.savedIndex || this.pending !== null;
    this.draftSync.refresh();
  }

  private async movePage(direction: number) {
    const row = Math.max(0, this.startRow + direction * (this.document?.pageSize ?? 1000));
    await this.moveToRow(row);
  }

  private async moveToRow(row: number) {
    if (this.busy) return false;
    const revision = this.revision;
    if (this.pending && !await this.updateCell(this.pending.row, this.pending.column, this.pending.kind, this.pending.text)) return false;
    if (revision !== this.revision || !this.document) return false;
    try {
      const grid = this.document.grid(this.table, row);
      this.startRow = row;
      this.grid = grid;
      this.error = '';
      return true;
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      return false;
    }
  }

  private async jumpToByte(event: Event) {
    const input = event.target as HTMLInputElement;
    const offset = Number(input.value);
    const bytesPerRow = this.document?.bytesPerRow;
    if (!/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(input.value) || !Number.isSafeInteger(offset)
      || offset < 0 || offset >= (this.history[this.index]?.size ?? 0) || !bytesPerRow) {
      this.error = t('editing-invalid-offset', 'Enter an offset within the file, in decimal or 0x-prefixed hexadecimal.');
      input.value = `0x${((this.document?.bytesPerRow ?? 16) * this.startRow).toString(16).toUpperCase()}`;
      return;
    }
    if (!await this.moveToRow(Math.floor(offset / bytesPerRow))) return;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLTextAreaElement>(`textarea[data-offset="${offset}"]`)?.focus();
  }

  render() {
    return html`
      ${viewerToolbar({
        exclusive: this.editing,
        navigation: this.editing ? html`
          ${this.document?.rowCount !== undefined ? html`${toolbarButton(t('editing-previous-rows', 'Previous rows'), () => this.movePage(-1), { disabled: this.busy || this.startRow === 0 })}
          ${toolbarButton(t('editing-next-rows', 'Next rows'), () => this.movePage(1), {
            disabled: this.busy || this.startRow + (this.document.pageSize ?? 1000) >= this.document.rowCount,
          })}` : nothing}
        ` : nothing,
        edit: this.editing && this.started ? html`
          ${toolbarButton(t('editing-undo', 'Undo'), () => this.moveHistory(-1), { disabled: this.busy || this.index === 0 })}
          ${toolbarButton(t('editing-redo', 'Redo'), () => this.moveHistory(1), { disabled: this.busy || this.index === this.history.length - 1 })}
          ${toolbarButton(t('editing-discard', 'Discard changes'), () => this.discard(), { disabled: this.busy || !this.uncommitted })}
        ` : nothing,
        actions: !this.editing ? html`
          ${toolbarButton(t('toolbar-edit', 'Edit'), this.edit, { disabled: this.busy })}
          ${this.started ? toolbarButton(t('editing-save-as', 'Save As'), () => this.save(true), { disabled: this.busy }) : nothing}
        ` : html`
          ${this.started ? toolbarButton(t('editing-commit', 'Commit'), () => this.leave(), { disabled: this.busy, preserveFocus: true }) : nothing}
          ${toolbarButton(t('editing-exit', 'Exit'), this.exit.request, { disabled: this.busy, preserveFocus: true })}
        `,
        info: this.started ? html`<span>${this.dirty ? t('editing-unsaved', 'Unsaved changes') : t('editing-unchanged', 'No unsaved changes')}</span>` : nothing,
      })}
      ${this.exit.render(this.error)}
      ${this.error ? html`<div class="error" role="alert">${this.error}</div>` : nothing}
      ${this.notice ? html`<div class="status" role="status">${this.notice}</div>` : nothing}
      <div ?hidden=${!this.editing}>
        ${this.busy ? html`<div role="status">${t('loading', 'Loading...')}</div>` : nothing}
        ${this.document?.warning ? html`<div class="warning">${this.document.warning}</div>` : nothing}
        ${this.started ? html`<div class="status">${this.document?.bytesPerRow
          ? t('editing-byte-rows', '256 rows per page. Jump to any byte offset; Save As includes every byte. Undo retains 20 states.')
          : t('editing-visible-rows', 'The first 1,000 rows are shown. Save As includes the entire file; cell undo history retains 20 states.')}</div>` : nothing}
        ${this.document?.bytesPerRow ? html`<div class="jump">
          <label>${t('editing-byte-offset', 'Byte offset')}
            <input aria-label=${t('editing-byte-offset', 'Byte offset')}
              .value=${`0x${(this.startRow * this.document.bytesPerRow).toString(16).toUpperCase()}`}
              ?disabled=${this.busy || !this.document.rowCount} @change=${this.jumpToByte}>
          </label>
        </div>` : nothing}
        ${this.document?.tables.length ? html`<div class="sheets"><select
          aria-label=${t('editing-table', 'Table or sheet')} .value=${this.table} ?disabled=${this.busy}
          @change=${this.selectTable}>
          ${this.document.tables.map(name => html`<option .value=${name}>${name}</option>`)}
        </select></div>` : nothing}
        ${this.grid && this.document ? html`<div class="grid ${this.document.bytesPerRow ? 'bytes' : ''}"><table>
          <thead><tr><th scope="col">#</th>${this.grid.columns.map(column => html`<th scope="col">${column}</th>`)}</tr></thead>
          <tbody>${this.grid.rows.map((row, rowIndex) => html`<tr>
            <th scope="row">${this.grid?.rowLabels?.[rowIndex] ?? rowIndex + (this.grid?.rowStart ?? 1)}</th>
            ${this.grid!.columns.map((column, columnIndex) => {
              const data = row[columnIndex];
              if (!data) return html`<td></td>`;
              const absoluteRow = rowIndex + (this.grid?.rowOffset ?? 0);
              const label = data.offset === undefined ? `${column}${rowIndex + (this.grid?.rowStart ?? 1)}`
                : `${t('editing-byte', 'Byte')} 0x${data.offset.toString(16).toUpperCase().padStart(8, '0')}`;
              return html`<td>
                <textarea aria-label=${label} data-offset=${data.offset ?? nothing}
                  .value=${this.pending?.row === absoluteRow && this.pending.column === columnIndex ? this.pending.text : data.text}
                  ?disabled=${this.busy || !data.editable || data.kind === 'null'}
                  @input=${(event: Event) => this.inputCell(absoluteRow, columnIndex, data.kind, (event.target as HTMLTextAreaElement).value)}
                  @change=${(event: Event) => this.updateCell(absoluteRow, columnIndex, data.kind, (event.target as HTMLTextAreaElement).value)}></textarea>
                ${this.document!.kinds.length > 1 ? html`<select aria-label=${`${label} ${t('editing-cell-type', 'type')}`}
                  .value=${data.kind} ?disabled=${this.busy || !data.editable}
                  @change=${(event: Event) => this.updateCell(absoluteRow, columnIndex, (event.target as HTMLSelectElement).value as CellKind, data.text)}>
                  ${this.document!.kinds.map(kind => html`<option .value=${kind}>${t(`editing-type-${kind}`, kind)}</option>`)}
                </select>` : nothing}
              </td>`;
            })}
          </tr>`)}</tbody>
        </table></div>` : nothing}
      </div>
      <div ?hidden=${this.editing}><slot></slot></div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap { 'table-editor': TableEditor; }
}
