import { html, nothing, type ReactiveController, type ReactiveControllerHost } from 'lit';
import { ref } from 'lit/directives/ref.js';
import { t } from '../common/Localization';
import { toolbarButton } from './viewer-toolbar';

interface EditingExitOptions {
  dirty: () => boolean;
  busy: () => boolean;
  save: () => boolean | Promise<boolean>;
  discard: () => boolean | Promise<boolean>;
  leave: () => boolean | Promise<boolean>;
}

export class EditingExitController implements ReactiveController {
  private open = false;
  private working = false;
  private revision = 0;
  private dialog: HTMLDialogElement | null = null;
  private returnFocus: HTMLButtonElement | null = null;
  private error = '';
  private setDialog = (element?: Element) => {
    this.dialog = element instanceof HTMLDialogElement ? element : null;
  };

  constructor(private host: ReactiveControllerHost & HTMLElement, private options: EditingExitOptions) {
    host.addController(this);
  }

  hostUpdated() {
    if (this.open && !this.dialog?.open) this.dialog?.showModal();
    else if (!this.open && this.dialog?.open) {
      this.dialog.close();
      if (this.returnFocus?.isConnected) this.returnFocus.focus();
    }
  }

  hostDisconnected() {
    this.dialog?.close();
    this.reset();
  }

  reset() {
    this.revision++;
    this.open = false;
    this.working = false;
    this.host.requestUpdate();
  }

  request = async (event?: Event) => {
    if (this.working) return;
    if (event?.currentTarget instanceof HTMLButtonElement) {
      event.currentTarget.focus();
      const toggle = event.currentTarget.closest('.ui-toolbar')?.querySelector<HTMLButtonElement>('.ui-toolbar-actions .ui-toolbar-menu-toggle');
      this.returnFocus = toggle?.getClientRects().length ? toggle : event.currentTarget;
    }
    if (this.options.dirty()) {
      this.open = true;
      this.host.requestUpdate();
    } else if (!this.options.busy()) await this.options.leave();
  };

  private cancel = (event?: Event) => {
    event?.preventDefault();
    if (this.working || this.options.busy()) return;
    this.open = false;
    this.host.requestUpdate();
  };

  private choose = async (choice: 'save' | 'discard') => {
    if (this.working || this.options.busy()) return;
    if (choice === 'save' && !this.options.dirty() && this.error) return;
    const revision = this.revision;
    this.working = true;
    this.host.requestUpdate();
    try {
      if ((this.options.dirty() || choice === 'discard') && !await this.options[choice]()) return;
      if (revision !== this.revision || !this.host.isConnected) return;
      if (await this.options.leave()) this.open = false;
    } finally {
      if (revision === this.revision) {
        this.working = false;
        this.host.requestUpdate();
      }
    }
  };

  render(error: string) {
    this.error = error;
    const busy = this.working || this.options.busy();
    return html`<dialog class="ui-dialog" ${ref(this.setDialog)}
      aria-label=${t('editing-exit-title', 'Unsaved changes')} @cancel=${this.cancel}
      @keydown=${(event: KeyboardEvent) => {
        event.stopPropagation();
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') event.preventDefault();
      }}>
      <p>${t('editing-exit-warning', 'Save a copy or discard your changes before leaving edit mode.')}</p>
      ${error ? html`<p role="alert">${error}</p>` : nothing}
      <div class="ui-dialog-actions">
        ${toolbarButton(t('editing-save-as', 'Save As'), () => this.choose('save'), { disabled: busy })}
        ${toolbarButton(t('editing-discard', 'Discard changes'), () => this.choose('discard'), { disabled: busy })}
        ${toolbarButton(t('editing-exit-cancel', 'Cancel'), this.cancel, { disabled: busy })}
      </div>
    </dialog>`;
  }
}
