import { t } from './Localization';

export const MAX_EDIT_BYTES = 5 * 1024 * 1024;
export type SaveFileHandler = (file: File) => Promise<void>;
export type EmbedSaveFileHandler = (file: File, originalFile: File, viewer: string) => Promise<void>;

export function confirmDiscardChanges() {
  return window.confirm(t('editing-discard-confirm', 'Discard unsaved changes?'));
}

export function protectUnsavedChanges(isDirty: () => boolean, isBusy: () => boolean = () => false) {
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (!isDirty() && !isBusy()) return;
    event.preventDefault();
    event.returnValue = '';
  };
  const leaveRequest = (event: Event) => {
    if (isBusy()) { event.preventDefault(); return; }
    if (isDirty() && !event.defaultPrevented && !confirmDiscardChanges()) event.preventDefault();
  };
  const stateRequest = (event: Event) => { if (isDirty() || isBusy()) event.preventDefault(); };
  window.addEventListener('beforeunload', beforeUnload);
  document.addEventListener('editing-leave-request', leaveRequest);
  document.addEventListener('editing-state-request', stateRequest);
  return () => {
    window.removeEventListener('beforeunload', beforeUnload);
    document.removeEventListener('editing-leave-request', leaveRequest);
    document.removeEventListener('editing-state-request', stateRequest);
  };
}

export async function persistEditedFile(file: File, root: DocumentFragment | HTMLElement, save: SaveFileHandler | null) {
  if (save) {
    await save(file);
    return t('editing-host-saved', 'The host saved the edited file. The original file is unchanged.');
  }
  downloadEditedFile(file, root);
  return t('editing-download-started', 'Download started. The original file is unchanged.');
}

export function downloadEditedFile(file: File, root: DocumentFragment | HTMLElement) {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.name;
  anchor.hidden = true;
  root.appendChild(anchor);
  try { anchor.click(); }
  finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
