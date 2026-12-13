import { css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { LocalizedLitElement } from './localized-element';
import { notebookCells, updateNotebookCell, type EditableNotebookCell } from '../common/notebook-editing';
import { t } from '../common/Localization';

@customElement('notebook-editor')
export class NotebookEditor extends LocalizedLitElement {
  static styles = css`
    :host { display: block; min-width: 0; }
    .warning, .error, .controls { padding: 0.75rem 1rem; overflow-wrap: anywhere; }
    .error { color: var(--error, #dc2626); }
    input { width: 80px; }
    textarea { display: block; width: 100%; min-height: 320px; box-sizing: border-box; padding: 1rem; font-family: monospace; }
    textarea, input { color: var(--text, #222); background: var(--background, #fff); }
  `;
  @property() source = '';
  @state() private cells: EditableNotebookCell[] = [];
  @state() private index = 0;
  @state() private error = '';

  protected willUpdate(changed: Map<string, unknown>) {
    if (!changed.has('source')) return;
    try {
      this.cells = notebookCells(this.source);
      this.index = Math.min(this.index, Math.max(0, this.cells.length - 1));
      this.error = '';
    } catch (error) {
      this.cells = [];
      this.error = error instanceof Error ? error.message : String(error);
    }
  }

  private select(event: Event) {
    const input = event.target as HTMLInputElement;
    const index = Number(input.value) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= this.cells.length) {
      this.error = t('editing-notebook-index', 'Choose an existing cell number.');
      input.value = String(this.index + 1);
      return;
    }
    this.index = index;
    this.error = '';
  }

  private change(event: Event) {
    const input = event.target as HTMLTextAreaElement;
    const cell = this.cells[this.index];
    if (!cell) return;
    try {
      const source = updateNotebookCell(this.source, cell, input.value);
      if (source !== this.source) {
        this.dispatchEvent(new CustomEvent('notebook-source-change', { detail: source, bubbles: true, composed: true }));
      }
      this.error = '';
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      input.value = cell.source;
    }
  }

  render() {
    const cell = this.cells[this.index];
    return html`
      <div class="warning">${t('editing-notebook-warning', 'Cell source edits never execute code. Existing outputs and execution counts are retained and may be stale. Only the selected source field is rewritten.')}</div>
      ${this.error ? html`<div class="error" role="alert">${this.error}</div>` : nothing}
      <div class="controls"><label>${t('editing-notebook-cell', 'Cell number')}
        <input type="number" min="1" max=${this.cells.length} step="1" .value=${String(this.index + 1)}
          ?disabled=${!this.cells.length} @change=${this.select}>
      </label> / ${this.cells.length}${cell ? html` — ${cell.type}` : nothing}</div>
      ${cell ? html`<textarea aria-label=${t('editing-notebook-source', 'Cell source')}
        .value=${cell.source} ?disabled=${!cell.editable} @input=${this.change}></textarea>` : nothing}
    `;
  }
}

declare global { interface HTMLElementTagNameMap { 'notebook-editor': NotebookEditor; } }
