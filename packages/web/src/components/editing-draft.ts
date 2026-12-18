import type { ReactiveController, ReactiveControllerHost } from 'lit';
import type { EditingFeature } from '../common/editing-features';

export type EditingState = { active: false; mode: null } | { active: true; mode: EditingFeature | null };

interface DraftState {
  file: File | null;
  key: unknown;
  dirty: boolean;
  busy: boolean;
  error?: string;
  initialized?: boolean;
  editing: EditingState;
  render?: { status: 'ready' | 'error' | 'initializing' | 'not-reported'; message?: string };
}

interface DraftActions {
  prepare: (file: File) => Promise<{ apply: () => void; dispose?: () => void | Promise<void> }>;
  save: () => Promise<boolean | void>;
}

const drafts = new WeakMap<Element, EditingDraftController>();

export function editingDraftFor(element: Element | null) {
  return element ? drafts.get(element) ?? null : null;
}

export class EditingDraftController implements ReactiveController {
  private previous: DraftState | null = null;
  private previousStatus = '';

  constructor(
    private host: ReactiveControllerHost & HTMLElement,
    private state: () => DraftState,
    readonly snapshot: () => Promise<File>,
    readonly actions?: DraftActions,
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
    const status = JSON.stringify([state.file?.name, state.busy, state.initialized, state.error, state.render, state.editing]);
    if (status !== this.previousStatus) {
      this.previousStatus = status;
      this.host.dispatchEvent(new CustomEvent('editing-draft-status', {
        bubbles: true, composed: true,
      }));
    }
    return state;
  }
}
