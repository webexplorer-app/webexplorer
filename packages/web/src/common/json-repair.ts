import { html, nothing } from 'lit';
import { jsonrepair } from 'jsonrepair';
import { t } from './Localization';

export class JsonRepair {
  private canRepair = false;
  private repaired = false;
  text = '';

  reset() {
    this.canRepair = false;
    this.repaired = false;
    this.text = '';
  }

  parse(text: string, repair: boolean): unknown {
    this.text = repair ? jsonrepair(text) : text;
    try {
      const data: unknown = JSON.parse(this.text);
      this.repaired = repair;
      return data;
    } catch (error) {
      this.canRepair = !repair && error instanceof SyntaxError;
      throw error;
    }
  }

  render(retry: () => void) {
    if (this.canRepair) {
      return html`
        <div role="status">
          <p>${t('json-repair-prompt', 'This file contains malformed JSON. Repair may infer or change data. The original file will not be modified.')}</p>
          <button @click=${retry}>${t('repair-json', 'Repair JSON')}</button>
        </div>
      `;
    }
    if (this.repaired) {
      return html`<p role="status">${t('json-repaired-notice', 'Showing repaired JSON. Review the data for accuracy; the original file is unchanged.')}</p>`;
    }
    return nothing;
  }
}
