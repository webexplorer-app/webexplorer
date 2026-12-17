import { css } from 'lit';

const toolbars = css`:is(.toolbar, .controls, .epub-controls, .ui-toolbar, .pdf__toolbar)`;
const controls = css`:is(
  :is(.toolbar, .controls, .epub-controls, .sheet-tabs, .detail-tabs, .formats-tabs, .ui-toolbar, .pdf__toolbar)
    :is(button, select, input:not([type="range"]):not([type="checkbox"]):not([type="file"])),
  .icon-btn, .menu-btn, .back-button, .feedback-btn, .filepicker-button,
  .close-btn, .preview-dialog-close, .breadcrumb-button, .ui-control, .expand button,
  .torrent-file-header button,
  .search, .category-select,
  :host(theme-toggle) button, :host(locale-selector) select,
  :host(pdf-search) :is(button, input, select),
  :host(pdf-metadata) button, :host(pdf-attachments) button,
  :host(pdf-signatures) button, :host(pdf-bookmarks) button,
  :host(pdf-thumbnails) button,
  :host(pdf-editor) :is(button, select, textarea, input:not([type="checkbox"]):not([type="range"])),
  :host(pdf-downloader) :is(button, a),
  :host(pdf-printer) button,
  .ui-viewer-panel-header > button,
  .ui-dialog :is(button, input, select),
  .pdf__toolbar__warning :is(button, input, select)
)`;

export const controlStyles = css`
  ${controls} {
    box-sizing: border-box;
    min-height: var(--ui-control-height, 2.25rem);
    padding: var(--ui-control-padding, 0.375rem 0.75rem);
    border: 1px solid var(--border, #ddd);
    border-radius: var(--ui-radius, 6px);
    background: var(--background, #fff);
    color: var(--text, #333);
    font-family: var(--ui-font, system-ui, sans-serif);
    font-size: var(--ui-font-size, 0.875rem);
    line-height: 1.25;
    transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }

  ${controls}:is(button, a):not(.pdf__toolbar__menu__toggle):not(.ui-toolbar-menu-toggle) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--ui-gap, 0.5rem);
    cursor: pointer;
  }

  ${controls}:hover:not(:disabled) {
    background: var(--surface-hover, #e8e8e8);
    border-color: var(--border-strong, #bbb);
    color: var(--text, #333);
  }

  ${controls}:is(.active, [aria-pressed="true"], [aria-selected="true"]) {
    background: var(--accent, #0066cc);
    border-color: var(--accent, #0066cc);
    color: var(--text-inverse, #fff);
  }

  ${controls}:is(.active, [aria-pressed="true"], [aria-selected="true"]):hover:not(:disabled) {
    background: var(--accent-hover, #0052a3);
    border-color: var(--accent-hover, #0052a3);
    color: var(--text-inverse, #fff);
  }

  ${controls}:focus-visible {
    outline: 2px solid var(--focus, #0066cc);
    outline-offset: 2px;
    box-shadow: 0 0 0 4px var(--focus-ring, rgba(0, 102, 204, 0.3));
  }

  ${controls}:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  :is(.icon-btn, .menu-btn, .close-btn, .preview-dialog-close),
  :host(theme-toggle) button {
    width: var(--ui-control-height, 2.25rem);
    height: var(--ui-control-height, 2.25rem);
    padding: 0;
    flex-shrink: 0;
  }

  @media (prefers-reduced-motion: reduce) {
    ${controls} {
      transition: none;
      transform: none;
    }
  }
`;

export const toolbarStyles = css`
  ${toolbars} {
    align-items: center;
    gap: var(--ui-gap, 0.5rem);
    padding: var(--ui-toolbar-padding, 0.5rem 0.75rem);
    border-bottom: 1px solid var(--border, #ddd);
    background: var(--surface, #f5f5f5);
    color: var(--text, #333);
    font-family: var(--ui-font, system-ui, sans-serif);
    font-size: var(--ui-font-size, 0.875rem);
  }

  :host(:not(page-toolbar)) ${toolbars} {
    display: flex;
    flex-wrap: wrap;
  }

  ${toolbars} :is(label, .file-info, .stats, .info, .page-info) {
    color: var(--text-secondary, #666);
    font-family: var(--ui-font, system-ui, sans-serif);
  }

  :host(page-toolbar) .toolbar {
    padding: 0;
    border: 0;
    background: transparent;
  }

  .ui-toolbar {
    box-sizing: border-box;
    width: 100%;
    margin: 0;
    justify-content: flex-start;
    flex-shrink: 0;
    min-width: 0;
  }

  .ui-toolbar-container {
    container: viewer-toolbar / inline-size;
    position: sticky;
    top: var(--viewer-toolbar-top, 0px);
    z-index: 30;
    flex-shrink: 0;
    min-width: 0;
  }

  .ui-toolbar-side,
  .ui-toolbar-left,
  .ui-toolbar-menu-items {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--ui-gap, 0.5rem);
    min-width: 0;
  }

  .ui-toolbar-side { flex: 0 1 auto; }
  .ui-toolbar-left { flex: 1 1 0; }
  .ui-toolbar-actions { margin-inline-start: auto; justify-content: flex-end; }
  .ui-toolbar-menu-toggle { display: none; }

  .ui-toolbar .ui-toolbar-group,
  .ui-toolbar .ui-toolbar-contribution {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--ui-gap, 0.5rem);
    min-width: 0;
    max-width: 100%;
  }

  .ui-toolbar .ui-toolbar-group + .ui-toolbar-group {
    padding-inline-start: var(--ui-gap, 0.5rem);
    border-inline-start: 1px solid var(--border, #ddd);
  }

  .ui-toolbar .ui-toolbar-info {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ui-gap, 0.5rem);
    min-width: 0;
    overflow-wrap: anywhere;
    color: var(--text-secondary, #666);
    font-size: var(--ui-font-size, 0.875rem);
  }

  .ui-toolbar label {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--ui-gap, 0.5rem);
    min-width: 0;
    max-width: 100%;
  }

  .ui-toolbar :is(input, select) {
    min-width: 0;
    max-width: 100%;
  }

  .ui-toolbar .ui-toolbar-button svg {
    width: 1.25rem;
    height: 1.25rem;
    flex-shrink: 0;
  }

  @container viewer-toolbar (max-width: 48rem) {
    .ui-toolbar { flex-wrap: nowrap !important; position: relative; }
    .ui-toolbar-side { flex: 0 0 auto; }
    .ui-toolbar-menu-toggle { display: inline-flex; cursor: pointer; }
    .ui-toolbar-menu-items {
      display: none;
      position: absolute;
      top: calc(100% + 0.25rem);
      inset-inline-start: 0;
      z-index: 20;
      min-width: max-content;
      max-width: calc(100cqw - 1rem);
      max-height: min(70vh, 28rem);
      overflow: auto;
      padding: var(--ui-toolbar-padding, 0.5rem 0.75rem);
      border: 1px solid var(--border, #ddd);
      border-radius: var(--ui-radius, 6px);
      background: var(--surface, #f5f5f5);
      box-shadow: var(--shadow-md, 0 4px 6px rgba(0, 0, 0, 0.1));
    }
    .ui-toolbar-actions .ui-toolbar-menu-items { inset-inline-start: auto; inset-inline-end: 0; }
    .ui-toolbar-open .ui-toolbar-menu-items { display: flex; flex-direction: column; align-items: stretch; }
    .ui-toolbar-side .ui-toolbar-group,
    .ui-toolbar-side .ui-toolbar-contribution { flex-direction: column; align-items: stretch; }
    .ui-toolbar-side .ui-toolbar-group + .ui-toolbar-group {
      padding-inline-start: 0;
      border-inline-start: 0;
      padding-block-start: var(--ui-gap, 0.5rem);
      border-block-start: 1px solid var(--border, #ddd);
    }
  }
`;

export const panelStyles = css`
  .ui-viewer-layout {
    position: relative;
    display: block;
    min-width: 0;
    min-height: 0;
  }
  .ui-viewer-content { flex: 1 1 0; min-width: 0; min-height: 0; overflow: auto; }
  .ui-viewer-panels {
    position: absolute;
    inset: var(--viewer-panel-offset, 0px) 0 0;
    z-index: 2;
    display: flex;
    align-items: flex-start;
    pointer-events: none;
  }
  .ui-viewer-panels > :is(.ui-viewer-panel, .ui-sticky-panel) {
    pointer-events: auto;
    margin-inline: var(--ui-gap, 0.5rem);
    max-width: calc(50% - 2 * var(--ui-gap, 0.5rem));
  }
  .ui-viewer-panels-end { justify-content: flex-end; }
  .ui-viewer-panel, .ui-sticky-panel {
    --viewer-panel-top: calc(var(--viewer-toolbar-top, 0px) + var(--viewer-toolbar-height, 0px) + var(--viewer-panel-offset, 0px) + var(--ui-gap, 0.5rem));
    box-sizing: border-box;
    position: sticky;
    top: var(--viewer-panel-top);
    align-self: start;
    margin-block: var(--ui-gap, 0.5rem);
    max-height: max(0px, calc(100dvh - var(--viewer-panel-top) - var(--ui-gap, 0.5rem)));
    overflow: auto;
  }
  .ui-viewer-panel {
    width: var(--ui-viewer-panel-width, 240px);
    max-width: 45%;
    min-width: 0;
    flex-shrink: 0;
    overflow: auto;
    background: var(--background-alt, #fafafa);
    color: var(--text, #333);
  }
  .ui-viewer-panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ui-gap, 0.5rem);
    border-block-end: 1px solid var(--border, #ddd);
    font-weight: 600;
  }
  .ui-viewer-panel-header > button { flex-shrink: 0; padding: 0; width: var(--ui-control-height, 2.25rem); }
  :is(.sidebar, .pdf-sidebar, .table-list, .slide-list, .ui-panel, :where(div)[class$="__panel"],
    .pdf__metadata__panel, .pdf__attachments__panel, .pdf__signatures__panel,
    .pdf__bookmarks__panel, .pdf__thumbnails__panel, .pdf__search__panel, .pdf__editor__panel) {
    background: var(--background-alt, #fafafa);
    border-color: var(--border, #ddd);
    color: var(--text, #333);
  }

  .ui-viewer-panel, .ui-sticky-panel {
    border: 1px solid var(--border-strong, var(--border, #bbb));
    border-radius: var(--ui-radius, 6px);
    box-shadow: var(--shadow-sm, 0 1px 2px rgba(0, 0, 0, 0.05));
  }

  :is(.data-view, .browser, .project-card, .source-container, .ui-panel) {
    border-color: var(--border, #ddd);
    border-radius: var(--ui-radius, 6px);
  }

  :is(.sidebar-header, .table-list-header, .data-header, .ui-panel-header, .ui-viewer-panel-header, div[class$="__header"]) {
    padding: var(--ui-toolbar-padding, 0.5rem 0.75rem);
    background: var(--surface, #f5f5f5);
    border-color: var(--border, #ddd);
    color: var(--text, #333);
    font-family: var(--ui-font, system-ui, sans-serif);
    font-size: var(--ui-font-size, 0.875rem);
  }

  :is(.sheet-tabs, .detail-tabs, .formats-tabs) {
    background: var(--surface, #f5f5f5);
    border-color: var(--border, #ddd);
    gap: var(--ui-gap, 0.5rem);
  }

  :is(.table-item, .slide-thumbnail, .section-item).active {
    background: var(--accent, #0066cc);
    color: var(--text-inverse, #fff);
  }
`;

export const dialogStyles = css`
  dialog.ui-dialog {
    max-width: min(30rem, calc(100vw - 2rem));
    max-height: calc(100vh - 2rem);
    box-sizing: border-box;
    padding: 1rem;
    overflow: auto;
    font: inherit;
  }
  dialog.ui-dialog::backdrop { background: var(--ui-overlay, rgba(0, 0, 0, 0.6)); }
  .ui-dialog-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: var(--ui-gap, 0.5rem); }
  .ui-dialog [role="alert"] { color: var(--error, #dc2626); overflow-wrap: anywhere; }
  :is(.overlay, .preview-dialog-overlay, .ui-dialog-overlay) {
    background: var(--ui-overlay, rgba(0, 0, 0, 0.6));
  }

  :is(.dialog, .preview-dialog, .ui-dialog) {
    background: var(--background, #fff);
    color: var(--text, #333);
    border: 1px solid var(--border, #ddd);
    border-radius: var(--ui-dialog-radius, 12px);
    box-shadow: var(--shadow-lg, 0 10px 15px rgba(0, 0, 0, 0.1));
  }

  :is(.dialog-header, .preview-dialog-header, .dialog-footer, .ui-dialog-header) {
    padding: var(--ui-toolbar-padding, 0.5rem 0.75rem);
    background: var(--surface, #f5f5f5);
    border-color: var(--border, #ddd);
    color: var(--text, #333);
  }

  :is(.dialog-header, .preview-dialog-header) :is(span, h2) {
    color: var(--text, #333);
  }

  @media (max-width: 768px) {
    .preview-dialog {
      border-radius: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    :is(.overlay, .preview-dialog-overlay, .dialog, .preview-dialog) {
      animation: none;
    }
  }
`;

export const componentStyles = [toolbarStyles, panelStyles, dialogStyles, controlStyles];
