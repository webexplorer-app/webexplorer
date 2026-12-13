import { t } from './Localization';

export const MAX_EDIT_BYTES = 5 * 1024 * 1024;

export function confirmDiscardChanges() {
  return window.confirm(t('editing-discard-confirm', 'Discard unsaved changes?'));
}

export function protectUnsavedChanges(isDirty: () => boolean) {
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (!isDirty()) return;
    event.preventDefault();
    event.returnValue = '';
  };
  const leaveRequest = (event: Event) => {
    if (isDirty() && !event.defaultPrevented && !confirmDiscardChanges()) event.preventDefault();
  };
  window.addEventListener('beforeunload', beforeUnload);
  document.addEventListener('editing-leave-request', leaveRequest);
  return () => {
    window.removeEventListener('beforeunload', beforeUnload);
    document.removeEventListener('editing-leave-request', leaveRequest);
  };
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
