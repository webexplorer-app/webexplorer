import type { ReactiveController, ReactiveControllerHost } from 'lit';

interface DraftState {
  file: File | null;
  key: unknown;
  dirty: boolean;
  busy: boolean;
}

const drafts = new WeakMap<Element, EditingDraftController>();

export function editingDraftFor(element: Element | null) {
  return element ? drafts.get(element) ?? null : null;
}

export class EditingDraftController implements ReactiveController {
  private previous: DraftState | null = null;

  constructor(
    private host: ReactiveControllerHost & HTMLElement,
    private state: () => DraftState,
    readonly snapshot: () => Promise<File>,
  ) {
    host.addController(this);
    drafts.set(host, this);
  }

  hostUpdated() { this.refresh(); }

  saved(file: File) {
    this.host.dispatchEvent(new CustomEvent<File>('editing-file-saved', {
      bubbles: true, composed: true, detail: file,
    }));
  }

  refresh() {
    const state = this.state();
    const previous = this.previous;
    this.previous = state;
    if (previous?.file === state.file && state.file
      && (previous.key !== state.key || previous.dirty !== state.dirty)
      && (previous.dirty || state.dirty)) {
      this.host.dispatchEvent(new CustomEvent('editing-draft-change', {
        bubbles: true, composed: true, detail: { file: state.file },
      }));
    }
    return state;
  }
}
