import { css, html, nothing, type TemplateResult } from 'lit';
import { html as staticHtml, literal } from 'lit/static-html.js';
import { customElement, property, state } from 'lit/decorators.js';
import { styleMap } from 'lit/directives/style-map.js';
import { LocalizedLitElement } from '../localized-element';
import { previewSourceButtons, viewerToolbar } from '../viewer-toolbar';
import { t } from '../../common/Localization';
import { JsonRepair } from '../../common/json-repair';
import { checkNaoDocumentComplexity, MAX_NAODOC_BYTES, parseNaoDocument, type NaoBlock, type NaoCell, type NaoDocument, type NaoInline, type NaoStyle } from '../../common/naodoc';
import './tree-viewer';

const headings = [literal`h1`, literal`h2`, literal`h3`, literal`h4`, literal`h5`, literal`h6`];

@customElement('naodoc-viewer')
export class NaoDocViewer extends LocalizedLitElement {
  static styles = css`
    :host { display: block; min-width: 0; color: var(--text, #333); }
    .status, .error, .metadata { padding: 1rem; }
    .error { color: var(--error, #dc2626); }
    .metadata { border-bottom: 1px solid var(--border, #ddd); overflow-wrap: anywhere; }
    .metadata h1 { margin: 0 0 0.5rem; font-size: 1.25rem; }
    .metadata p { margin: 0; color: var(--text-secondary, #666); }
    .preview { padding: 1rem; overflow: auto; background: var(--background-alt, #fafafa); }
    .fluid, .page { box-sizing: border-box; background: var(--background, #fff); color: var(--text, #333); line-height: 1.6; overflow-wrap: anywhere; }
    .fluid { max-width: 960px; margin: auto; padding: 1.5rem; }
    .pages { width: max-content; min-width: 100%; }
    .page { display: flex; flex-direction: column; position: relative; overflow: auto; margin: 0 auto 1rem; border: 1px solid var(--border, #ddd); }
    .page > header, .page > footer, .page-content { flex-shrink: 0; }
    .page > footer { margin-top: auto; }
    .fluid > :first-child, .page-content > :first-child { margin-top: 0; }
    p { white-space: pre-wrap; }
    pre, code { font-family: var(--font-mono, ui-monospace, Consolas, monospace); background: var(--code-background, var(--background-alt, #f5f5f5)); }
    pre { padding: 0.75rem; white-space: pre-wrap; overflow-wrap: anywhere; }
    code { white-space: pre-wrap; }
    a { color: var(--text-link, #0066cc); }
    a:focus-visible { outline: 2px solid var(--focus, #0066cc); outline-offset: 2px; }
    .blocked-link { text-decoration: underline dotted; }
    blockquote { margin-inline: 0; padding-inline-start: 1rem; border-inline-start: 3px solid var(--border-strong, #bbb); }
    .table-scroll { overflow: auto; max-width: 100%; }
    table { border-collapse: collapse; width: 100%; }
    td, th { padding: 0.5rem; border: 1px solid var(--border, #ddd); vertical-align: top; }
    td > :first-child, th > :first-child { margin-top: 0; }
    td > :last-child, th > :last-child { margin-bottom: 0; }
    .layout, .layout-child { box-sizing: border-box; min-width: 0; }
    .resource { display: inline-block; box-sizing: border-box; max-width: 100%; padding: 0.5rem; border: 1px dashed var(--border-strong, #bbb); background: var(--background-alt, #fafafa); color: var(--text-secondary, #666); overflow: auto; vertical-align: middle; }
    figure { margin: 1rem 0; }
    figcaption { color: var(--text-secondary, #666); }
    .source { max-height: 80vh; overflow: auto; }
    .source > pre { margin: 0; padding: 1rem; }
    @media (max-width: 640px) {
      .preview { padding: 0.5rem; }
      .fluid { padding: 1rem; }
    }
  `;

  @property({ attribute: false }) file: File | null = null;
  @state() private document: NaoDocument | null = null;
  @state() private source = '';
  @state() private sourceFile: File | null = null;
  @state() private showSource = false;
  @state() private loading = false;
  @state() private error: string | null = null;
  private jsonRepair = new JsonRepair();
  private loadId = 0;
  private repairRequested = false;

  connectedCallback() {
    super.connectedCallback();
    if (this.loading && this.file) void this.loadDocument(this.file, this.repairRequested);
  }

  updated(changed: Map<string, unknown>) {
    if (changed.has('file')) {
      this.showSource = false;
      if (this.file) void this.loadDocument(this.file);
      else {
        this.loadId++;
        this.document = null;
        this.source = '';
        this.sourceFile = null;
        this.error = null;
        this.loading = false;
      }
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.loadId++;
  }

  private async loadDocument(file: File, repair = false) {
    const id = ++this.loadId;
    this.repairRequested = repair;
    this.loading = true;
    this.error = null;
    this.document = null;
    this.source = '';
    this.sourceFile = null;
    this.jsonRepair.reset();
    try {
      if (file.size > MAX_NAODOC_BYTES) throw new Error(t('naodoc-size-limit', 'NAODOC preview is limited to 10 MB'));
      const source = await file.text();
      if (id !== this.loadId) return;
      this.source = source;
      const parsed = this.jsonRepair.parse(source, repair);
      this.source = this.jsonRepair.text;
      checkNaoDocumentComplexity(parsed);
      this.sourceFile = new File([this.source], 'document.json', { type: 'application/json' });
      this.document = parseNaoDocument(parsed);
    } catch (error) {
      if (id === this.loadId) {
        console.error('Failed to load NAODOC document:', error);
        this.error = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (id === this.loadId) this.loading = false;
    }
  }

  private resource(media: Extract<NaoInline, { kind: 'InlineImage' }> | Extract<NaoBlock, { kind: 'Media' }>) {
    return html`<span class="resource" style=${styleMap(media.style)}>
      ${t('naodoc-resource-unavailable', 'Resource not loaded')}:
      ${media.alt ?? media.resource.id} (${media.resource.kind}, ${media.resource.id})
    </span>`;
  }

  private inlines(children: NaoInline[]): TemplateResult[] {
    return children.map(child => {
      switch (child.kind) {
        case 'Run': return html`<span style=${styleMap(child.style)}>${child.text}</span>`;
        case 'LineBreak': return html`<br>`;
        case 'Link': return child.safe
          ? html`<a href=${child.href} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${this.inlines(child.children)}</a>`
          : html`<span class="blocked-link" title=${`${t('naodoc-link-disabled', 'Link disabled')}: ${child.href}`}>${this.inlines(child.children)} (${t('naodoc-link-disabled', 'Link disabled')})</span>`;
        case 'InlineImage': return this.resource(child);
        case 'InlineCode': return html`<code>${child.text}</code>`;
        case 'InlineRaw': return html`<code title=${`${t('naodoc-raw-content', 'Raw content')}: ${child.format}`}>${child.text}</code>`;
      }
    });
  }

  private cells(cells: NaoCell[], columns: NaoStyle[], header = false, occupied: number[] = [], row = 0) {
    let column = 0;
    return cells.map(cell => {
      while ((occupied[column] ?? 0) > row) column++;
      const style = { textAlign: columns[column]?.textAlign, ...cell.style };
      for (let index = column; index < column + cell.colSpan; index++) occupied[index] = row + cell.rowSpan;
      column += cell.colSpan;
      return header
        ? html`<th scope="col" colspan=${cell.colSpan} rowspan=${cell.rowSpan} style=${styleMap(style)}>${this.blocks(cell.blocks)}</th>`
        : html`<td colspan=${cell.colSpan} rowspan=${cell.rowSpan} style=${styleMap(style)}>${this.blocks(cell.blocks)}</td>`;
    });
  }

  private rows(rows: NaoCell[][], columns: NaoStyle[]) {
    const occupied: number[] = [];
    return rows.map((row, index) => html`<tr>${this.cells(row, columns, false, occupied, index)}</tr>`);
  }

  private blocks(blocks: NaoBlock[]): TemplateResult[] { return blocks.map(block => this.block(block)); }

  private block(block: NaoBlock): TemplateResult {
    switch (block.kind) {
      case 'Paragraph': return html`<p style=${styleMap(block.style)}>${this.inlines(block.children)}</p>`;
      case 'Heading': {
        const tag = headings[block.level - 1];
        return staticHtml`<${tag}>${this.inlines(block.children)}</${tag}>`;
      }
      case 'ListBlock': return block.ordered
        ? html`<ol start=${block.start}>${block.items.map(item => html`<li>${this.blocks(item)}</li>`)}</ol>`
        : html`<ul>${block.items.map(item => html`<li>${this.blocks(item)}</li>`)}</ul>`;
      case 'Table': return html`<div class="table-scroll"><table style=${styleMap(block.style)}>
        <colgroup>${block.columns.map(column => html`<col style=${styleMap(column)}>` )}</colgroup>
        ${block.header ? html`<thead><tr>${this.cells(block.header, block.columns, true)}</tr></thead>` : nothing}
        <tbody>${this.rows(block.rows, block.columns)}</tbody>
      </table></div>`;
      case 'CodeBlock': return html`<pre><code data-language=${block.language ?? nothing}>${block.text}</code></pre>`;
      case 'Quote': return html`<blockquote>${this.blocks(block.blocks)}</blockquote>`;
      case 'Media': return html`<figure>${this.resource(block)}<figcaption>${this.inlines(block.caption)}</figcaption></figure>`;
      case 'Container': return html`<div class="layout" style=${styleMap(block.style)}>
        ${block.children.map(child => html`<div class="layout-child" style=${styleMap(child.style)}>${this.block(child.block)}</div>`)}
      </div>`;
      case 'ThematicBreak': return html`<hr>`;
      case 'BlockRaw': return html`<figure class="raw"><figcaption>${t('naodoc-raw-content', 'Raw content')}: ${block.format}</figcaption><pre>${block.text}</pre></figure>`;
    }
  }

  render() {
    if (!this.file) return html`<div class="status">${t('no-file-selected', 'No file selected')}</div>`;
    if (this.loading) return html`<div class="status" role="status">${t('loading', 'Loading')}</div>`;
    const document = this.document;
    return html`
      ${viewerToolbar({
        view: previewSourceButtons(this.showSource, () => this.showSource = false, () => this.showSource = true, 'JSON'),
        info: document ? html`NAODOC · ${document.body.kind} · ${document.resources.length} ${t('naodoc-resources', 'resources')}` : html`NAODOC`,
      })}
      ${this.jsonRepair.render(() => { if (this.file) void this.loadDocument(this.file, true); })}
      ${this.showSource ? html`<div class="source">
          ${this.sourceFile ? html`<tree-viewer .file=${this.sourceFile}></tree-viewer>` : html`
            ${this.error ? html`<div class="error" role="alert">${t('loading-failure', 'Loading Failure')}: ${this.error}</div>` : nothing}
            ${this.source ? html`<pre>${this.source}</pre>` : nothing}
          `}
        </div>`
        : this.error ? html`<div class="error" role="alert">${t('loading-failure', 'Loading Failure')}: ${this.error}</div>`
        : document ? html`
          ${document.title || document.authors.length ? html`<div class="metadata">
            ${document.title ? html`<h1>${document.title}</h1>` : nothing}
            ${document.authors.length ? html`<p>${document.authors.join(', ')}</p>` : nothing}
          </div>` : nothing}
          <div class="preview" lang=${document.language ?? nothing}>
            ${document.body.kind === 'Fluid'
              ? html`<article class="fluid">${document.body.blocks.length ? this.blocks(document.body.blocks) : t('no-data', 'No data')}</article>`
              : html`<div class="pages">${document.body.pages.map((page, index) => html`
                <article class="page" style=${styleMap(page.style)} aria-label=${`${t('naodoc-page', 'Page')} ${index + 1}`}>
                  <header>${this.blocks(page.header)}</header>
                  <div class="page-content">${this.blocks(page.content)}</div>
                  <footer>${this.blocks(page.footer)}</footer>
                </article>
              `)}</div>`}
          </div>
        ` : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'naodoc-viewer': NaoDocViewer;
  }
}
