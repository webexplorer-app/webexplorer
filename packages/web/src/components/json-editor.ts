import { css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { LocalizedLitElement } from './localized-element';
import { jsonFields, jsonPointer, updateJsonField, type JsonScalarKind, type JsonToken } from '../common/json-editing';
import { t } from '../common/Localization';

@customElement('json-editor')
export class JsonEditor extends LocalizedLitElement {
  static styles = css`
    :host { display: block; min-width: 0; }
    .warning, .error, .controls { padding: 0.75rem 1rem; overflow-wrap: anywhere; }
    .error { color: var(--error, #dc2626); }
    .controls { display: flex; flex-wrap: wrap; gap: 1rem; align-items: center; }
    input { max-width: 100%; width: 160px; box-sizing: border-box; }
    textarea { display: block; width: 100%; min-height: 240px; box-sizing: border-box; padding: 1rem; font-family: monospace; }
    textarea, input, select, button { color: var(--text, #222); background: var(--background, #fff); }
  `;
  @property() source = '';
  @state() private fields: JsonToken[] = [];
  @state() private index = 0;
  @state() private text = '';
  @state() private kind: JsonScalarKind = 'string';
  @state() private error = '';

  protected willUpdate(changed: Map<string, unknown>) {
    if (!changed.has('source')) return;
    try {
      this.fields = jsonFields(this.source);
      this.index = Math.min(this.index, Math.max(0, this.fields.length - 1));
      this.resetValue();
      this.error = '';
    } catch (error) {
      this.fields = [];
      this.error = error instanceof Error ? error.message : String(error);
    }
  }

  private resetValue() {
    const field = this.fields[this.index];
    if (!field || field.kind === 'object' || field.kind === 'array') return;
    this.kind = field.kind;
    const raw = this.source.slice(field.start, field.end);
    this.text = field.kind === 'string' ? JSON.parse(raw) : raw;
  }

  private selectIndex(event: Event) {
    const input = event.target as HTMLInputElement;
    const index = Number(input.value) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= this.fields.length) {
      this.error = t('editing-json-index-invalid', 'Choose an existing scalar field number or JSON Pointer.');
      input.value = String(this.index + 1);
      return;
    }
    this.index = index;
    this.resetValue();
    this.error = '';
  }

  private selectPointer(event: Event) {
    const input = event.target as HTMLInputElement;
    const index = this.fields.findIndex(field => jsonPointer(field.path) === input.value);
    if (index < 0) {
      this.error = t('editing-json-index-invalid', 'Choose an existing scalar field number or JSON Pointer.');
      input.value = jsonPointer(this.fields[this.index]?.path ?? []);
      return;
    }
    this.index = index;
    this.resetValue();
    this.error = '';
  }

  private apply() {
    const field = this.fields[this.index];
    if (!field) return;
    try {
      const source = updateJsonField(this.source, field, this.kind, this.text);
      if (source !== this.source) {
        this.dispatchEvent(new CustomEvent('json-source-change', { detail: source, bubbles: true, composed: true }));
      }
      this.error = '';
    } catch (error) { this.error = error instanceof Error ? error.message : String(error); }
  }

  render() {
    const field = this.fields[this.index];
    return html`
      <div class="warning">${t('editing-json-warning', 'Only the selected scalar token is rewritten. Choose a field by number or JSON Pointer; type/value parameters change the draft only when Apply field is pressed. Format validation still runs on Preview and Save As.')}</div>
      ${this.error ? html`<div class="error" role="alert">${this.error}</div>` : nothing}
      <div class="controls">
        <label>${t('editing-json-field-number', 'Field number')}
          <input type="number" min="1" max=${this.fields.length} step="1" .value=${field ? String(this.index + 1) : '0'}
            ?disabled=${!field} @change=${this.selectIndex}></label> / ${this.fields.length}
        <label>JSON Pointer<input .value=${field ? jsonPointer(field.path) : ''} ?disabled=${!field}
          @change=${this.selectPointer}></label>
        <label>${t('editing-json-type', 'Field type')}
          <select .value=${this.kind} ?disabled=${!field} @change=${(event: Event) => {
            const value = (event.target as HTMLSelectElement).value;
            if (value === 'string' || value === 'number' || value === 'boolean' || value === 'null') this.kind = value;
          }}>
            <option value="string">${t('editing-type-text', 'Text')}</option>
            <option value="number">${t('editing-type-number', 'Number')}</option>
            <option value="boolean">${t('editing-type-boolean', 'Boolean')}</option>
            <option value="null">${t('editing-type-null', 'Empty / NULL')}</option>
          </select>
        </label>
        <button ?disabled=${!field} @click=${this.apply}>${t('editing-json-apply', 'Apply field')}</button>
      </div>
      ${field ? html`<textarea aria-label=${t('editing-json-value', 'Field value')} .value=${this.text}
        ?disabled=${this.kind === 'null'} @input=${(event: Event) => this.text = (event.target as HTMLTextAreaElement).value}></textarea>` : nothing}
    `;
  }
}

declare global { interface HTMLElementTagNameMap { 'json-editor': JsonEditor; } }
