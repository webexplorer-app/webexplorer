import { html, nothing, render, type ChildPart, type ElementPart, type RootPart, type TemplateResult } from 'lit';
import { AsyncDirective } from 'lit/async-directive.js';
import { directive } from 'lit/directive.js';
import { repeat } from 'lit/directives/repeat.js';
import { ref } from 'lit/directives/ref.js';
import { t } from '../common/Localization';

type ToolbarContent = TemplateResult | typeof nothing;

interface ToolbarButtonOptions {
  pressed?: boolean;
  disabled?: boolean;
  icon?: TemplateResult;
  preserveFocus?: boolean;
}

interface ViewerToolbarOptions {
  navigation?: ToolbarContent;
  view?: ToolbarContent;
  tools?: ToolbarContent;
  edit?: ToolbarContent;
  actions?: ToolbarContent;
  info?: ToolbarContent;
  className?: string;
  exclusive?: boolean;
}

export function toolbarSelect<Value extends string>(
  label: string,
  value: Value,
  options: readonly { value: Value; label: string }[],
  onChange: (value: Value) => unknown,
  disabled = false,
) {
  return html`<select class="ui-toolbar-select" aria-label=${label} ?disabled=${disabled}
    @change=${(event: Event) => {
      const selected = options.find(option => option.value === (event.target as HTMLSelectElement).value);
      if (selected) onChange(selected.value);
    }}>
    ${options.map(option => html`<option value=${option.value} .selected=${option.value === value}>${option.label}</option>`)}
  </select>`;
}

export function toolbarButton(
  label: string,
  onClick: (event: MouseEvent) => unknown,
  { pressed, disabled = false, icon, preserveFocus = false }: ToolbarButtonOptions = {},
) {
  return html`
    <button
      type="button"
      class="ui-toolbar-button ${pressed ? 'active' : ''}"
      aria-label=${label}
      aria-pressed=${pressed === undefined ? nothing : String(pressed)}
      title=${label}
      ?disabled=${disabled}
      @pointerdown=${(event: PointerEvent) => { if (preserveFocus) event.preventDefault(); }}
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

function renderToolbar(options: ViewerToolbarOptions, menus: ViewerToolbarDirective) {
  const group = (label: string, content?: ToolbarContent) => content && content !== nothing
    ? toolbarButtonGroup(label, content) : nothing;
  const side = (name: 'tools' | 'actions', content: ToolbarContent) => html`
    <div class="ui-toolbar-side ui-toolbar-${name} ${menus.openMenu === name ? 'ui-toolbar-open' : ''}">
      <button type="button" class="ui-toolbar-menu-toggle" aria-expanded=${String(menus.openMenu === name)}
        @click=${() => menus.toggleMenu(name)}>${name === 'tools' ? t('toolbar-tools', 'Tools') : t('toolbar-actions', 'Actions')}</button>
      <div class="ui-toolbar-menu-items">${content}</div>
    </div>`;
  return html`<div class="ui-toolbar-container">
    <div
      class="toolbar ui-toolbar ${options.className ?? ''}"
      role="toolbar"
      aria-label=${t('viewer-toolbar', 'File viewer')}
      ${ref(menus.setElement)}
      @keydown=${menus.keyDown}
      @click=${menus.click}
    >
      <div class="ui-toolbar-left">
        ${options.tools || options.edit ? side('tools', html`
          ${group(t('toolbar-tools', 'Tools'), options.tools)}
          ${group(t('toolbar-edit', 'Edit'), options.edit)}`) : nothing}
        ${group(t('toolbar-navigation', 'Navigation'), options.navigation)}
        ${group(t('toolbar-view', 'View'), options.view)}
        ${options.info ? html`<div class="ui-toolbar-info">${options.info}</div>` : nothing}
      </div>
      ${options.actions ? side('actions', group(t('toolbar-actions', 'Actions'), options.actions)) : nothing}
    </div>
  </div>`;
}

const toolbars = new WeakMap<HTMLElement, ViewerToolbarDirective>();

function parentElement(element: HTMLElement): HTMLElement | null {
  if (element.assignedSlot) return element.assignedSlot;
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return root instanceof ShadowRoot && root.host instanceof HTMLElement ? root.host : null;
}

class ToolbarContentDirective extends AsyncDirective {
  private root: RootPart | null = null;
  render(_content: ToolbarContent, _host: HTMLElement) { return nothing; }
  update(part: ElementPart, [content, host]: [ToolbarContent, HTMLElement]) {
    if (!(part.element instanceof HTMLElement)) throw new Error('Toolbar content requires an HTML container');
    // Method handlers must retain the contributing viewer as their host.
    this.root = render(content, part.element, { host, isConnected: this.isConnected });
    return nothing;
  }
  protected disconnected() { this.root?.setConnected(false); }
  protected reconnected() { this.root?.setConnected(true); }
}

const toolbarContent = directive(ToolbarContentDirective);

class ViewerToolbarDirective extends AsyncDirective {
  private host: HTMLElement | null = null;
  private parent: ViewerToolbarDirective | null = null;
  private children = new Set<ViewerToolbarDirective>();
  private options: ViewerToolbarOptions = {};
  openMenu: 'tools' | 'actions' | null = null;
  private element: HTMLElement | null = null;
  private sizeObserver: ResizeObserver | null = null;
  setElement = (element?: Element) => {
    this.sizeObserver?.disconnect();
    this.sizeObserver = null;
    this.element = element instanceof HTMLElement ? element : null;
    if (this.element) {
      this.sizeObserver = new ResizeObserver(() => {
        if (this.element) this.host?.style.setProperty('--viewer-toolbar-height', `${this.element.getBoundingClientRect().height}px`);
      });
      this.sizeObserver.observe(this.element, { box: 'border-box' });
    } else {
      this.host?.style.removeProperty('--viewer-toolbar-height');
    }
  };
  toggleMenu(name: 'tools' | 'actions') {
    this.openMenu = this.openMenu === name ? null : name;
    this.refresh();
  }
  private closeMenu(focus: boolean) {
    const name = this.openMenu;
    if (!name) return;
    this.openMenu = null;
    this.refresh();
    if (focus) this.element?.querySelector<HTMLButtonElement>(`.ui-toolbar-${name} .ui-toolbar-menu-toggle`)?.focus();
  }
  private outside = (event: Event) => {
    const side = this.element?.querySelector(`.ui-toolbar-${this.openMenu}`);
    const path = event.composedPath();
    if (side && !path.includes(side)
      && !path.some(element => element instanceof Element && element.matches('.ui-toolbar-menu-toggle'))) this.closeMenu(false);
  };
  click = (event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest('button:not(.ui-toolbar-menu-toggle)')) this.closeMenu(true);
  };
  keyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && this.openMenu) {
      event.preventDefault();
      event.stopPropagation();
      this.closeMenu(true);
    } else handleToolbarKeyDown(event);
  };

  render(_options: ViewerToolbarOptions) { return nothing; }

  update(part: ChildPart, [options]: [ViewerToolbarOptions]) {
    if (options.exclusive !== this.options.exclusive) this.openMenu = null;
    this.options = options;
    const host = part.options?.host;
    if (!(host instanceof HTMLElement)) throw new Error('Viewer toolbar requires a component host');
    this.host = host;
    this.connect();
    if (!this.parent) host.ownerDocument.addEventListener('pointerdown', this.outside);
    if (this.parent) {
      this.parent.refresh();
      return nothing;
    }
    return this.template();
  }

  private connect() {
    if (!this.host || !this.isConnected) return;
    toolbars.set(this.host, this);
    let parent: ViewerToolbarDirective | null = null;
    for (let element = parentElement(this.host); element && element.localName !== 'file-viewer'; element = parentElement(element)) {
      parent = toolbars.get(element) ?? null;
      if (parent) break;
    }
    if (this.parent === parent) return;
    this.parent?.children.delete(this);
    this.parent?.refresh();
    this.parent = parent;
    parent?.children.add(this);
  }

  private contributions(): ViewerToolbarDirective[] {
    return [this, ...(this.options.exclusive ? [] : [...this.children].flatMap(child => child.contributions()))];
  }

  private template() {
    const contributions = this.contributions();
    const options: ViewerToolbarOptions = { className: this.options.className };
    for (const key of ['navigation', 'view', 'tools', 'edit', 'actions', 'info'] as const) {
      const contents = contributions.flatMap(contribution => {
        const content = contribution.options[key];
        return content && content !== nothing && contribution.host ? [{ contribution, content, host: contribution.host }] : [];
      });
      if (contents.length) options[key] = html`${repeat(contents, item => item.contribution,
        item => html`<div class="ui-toolbar-contribution" ${toolbarContent(item.content, item.host)}></div>`)}`;
    }
    if ((this.openMenu === 'tools' && !options.tools && !options.edit)
      || (this.openMenu === 'actions' && !options.actions)) this.openMenu = null;
    return renderToolbar(options, this);
  }

  private refresh() {
    if (!this.isConnected) return;
    if (this.parent) this.parent.refresh();
    else this.setValue(this.template());
  }

  protected disconnected() {
    this.host?.ownerDocument.removeEventListener('pointerdown', this.outside);
    this.openMenu = null;
    if (this.host) toolbars.delete(this.host);
    this.parent?.children.delete(this);
    this.parent?.refresh();
    this.parent = null;
  }

  protected reconnected() {
    this.connect();
    if (!this.parent) this.host?.ownerDocument.addEventListener('pointerdown', this.outside);
    this.refresh();
  }
}

const composedToolbar = directive(ViewerToolbarDirective);

export function viewerToolbar(options: ViewerToolbarOptions) {
  return composedToolbar(options);
}

export function previewSourceSelect(showSource: boolean, onPreview: () => unknown, onSource: () => unknown, sourceLabel = t('text', 'Text')) {
  return toolbarSelect(t('toolbar-view-mode', 'View mode'), showSource ? 'source' : 'preview', [
    { value: 'preview', label: t('preview', 'Preview') },
    { value: 'source', label: sourceLabel },
  ], value => value === 'source' ? onSource() : onPreview());
}
