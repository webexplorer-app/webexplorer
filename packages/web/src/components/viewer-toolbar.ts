import { html, nothing, type TemplateResult } from 'lit';
import { t } from '../common/Localization';

type ToolbarContent = TemplateResult | typeof nothing;

interface ToolbarButtonOptions {
  pressed?: boolean;
  disabled?: boolean;
  icon?: TemplateResult;
}

interface ViewerToolbarOptions {
  navigation?: ToolbarContent;
  view?: ToolbarContent;
  tools?: ToolbarContent;
  edit?: ToolbarContent;
  actions?: ToolbarContent;
  info?: ToolbarContent;
  className?: string;
}

export function toolbarButton(
  label: string,
  onClick: (event: MouseEvent) => unknown,
  { pressed, disabled = false, icon }: ToolbarButtonOptions = {},
) {
  return html`
    <button
      type="button"
      class="ui-toolbar-button ${pressed ? 'active' : ''}"
      aria-label=${label}
      aria-pressed=${pressed === undefined ? nothing : String(pressed)}
      title=${label}
      ?disabled=${disabled}
      @click=${onClick}
    >${icon ?? label}</button>
  `;
}

export function toolbarButtonGroup(label: string, content: ToolbarContent) {
  return html`<div class="ui-toolbar-group" role="group" aria-label=${label}>${content}</div>`;
}

function handleToolbarKeyDown(event: KeyboardEvent) {
  // Inputs and selects retain their native cursor, stepping, and selection keys.
  if (!(event.target instanceof HTMLButtonElement) || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === ' ' || event.key === 'Enter') {
    event.stopPropagation();
    return;
  }
  const toolbar = event.currentTarget as HTMLElement;
  const buttons = Array.from(toolbar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    .filter(button => button.getClientRects().length > 0);
  const index = buttons.indexOf(event.target);
  if (index < 0) return;

  const forward = getComputedStyle(toolbar).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
  const backward = forward === 'ArrowRight' ? 'ArrowLeft' : 'ArrowRight';
  let next: number;
  switch (event.key) {
    case forward: next = (index + 1) % buttons.length; break;
    case backward: next = (index - 1 + buttons.length) % buttons.length; break;
    case 'Home': next = 0; break;
    case 'End': next = buttons.length - 1; break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
  buttons[next].focus();
}

export function viewerToolbar(options: ViewerToolbarOptions) {
  const groups = [
    [t('toolbar-navigation', 'Navigation'), options.navigation],
    [t('toolbar-view', 'View'), options.view],
    [t('toolbar-tools', 'Tools'), options.tools],
    [t('toolbar-edit', 'Edit'), options.edit],
    [t('toolbar-actions', 'Actions'), options.actions],
  ] as const;
  return html`
    <div
      class="toolbar ui-toolbar ${options.className ?? ''}"
      role="toolbar"
      aria-label=${t('viewer-toolbar', 'File viewer')}
      @keydown=${handleToolbarKeyDown}
    >
      ${groups.map(([label, content]) => content && content !== nothing
        ? toolbarButtonGroup(label, content) : nothing)}
      ${options.info ? html`<div class="ui-toolbar-info">${options.info}</div>` : nothing}
    </div>
  `;
}

export function previewSourceButtons(showSource: boolean, onPreview: () => unknown, onSource: () => unknown, sourceLabel = t('text', 'Text')) {
  return html`
    ${toolbarButton(t('preview', 'Preview'), onPreview, { pressed: !showSource })}
    ${toolbarButton(sourceLabel, onSource, { pressed: showSource })}
  `;
}
