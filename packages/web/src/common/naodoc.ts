export type NaoStyle = Record<string, string | number>;
export interface NaoResource { id: string; kind: string; }
interface NaoMedia { resource: NaoResource; alt: string | null; style: NaoStyle; }

export type NaoInline =
  | { kind: 'Run'; text: string; style: NaoStyle }
  | { kind: 'LineBreak' }
  | { kind: 'Link'; children: NaoInline[]; href: string; safe: boolean }
  | ({ kind: 'InlineImage' } & NaoMedia)
  | { kind: 'InlineCode'; text: string }
  | { kind: 'InlineRaw'; format: string; text: string };

export interface NaoCell { blocks: NaoBlock[]; colSpan: number; rowSpan: number; style: NaoStyle; }
export type NaoBlock =
  | { kind: 'Paragraph'; children: NaoInline[]; style: NaoStyle }
  | { kind: 'Heading'; level: number; children: NaoInline[] }
  | { kind: 'ListBlock'; ordered: boolean; start: number; items: NaoBlock[][] }
  | { kind: 'Table'; columns: NaoStyle[]; header: NaoCell[] | null; rows: NaoCell[][]; style: NaoStyle }
  | { kind: 'CodeBlock'; language: string | null; text: string }
  | { kind: 'Quote'; blocks: NaoBlock[] }
  | ({ kind: 'Media'; caption: NaoInline[] } & NaoMedia)
  | { kind: 'Container'; style: NaoStyle; children: { block: NaoBlock; style: NaoStyle }[] }
  | { kind: 'ThematicBreak' }
  | { kind: 'BlockRaw'; format: string; text: string };

export interface NaoPage { style: NaoStyle; header: NaoBlock[]; content: NaoBlock[]; footer: NaoBlock[]; }
export interface NaoDocument {
  title: string | null;
  authors: string[];
  language: string | null;
  resources: NaoResource[];
  body: { kind: 'Fluid'; blocks: NaoBlock[] } | { kind: 'Paged'; pages: NaoPage[] };
}

export const MAX_NAODOC_BYTES = 10 * 1024 * 1024;
const MAX_NODES = 100_000;
const MAX_DEPTH = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Expected a NAODOC record');
  return value;
}
function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Expected a NAODOC list');
  return value;
}
function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Expected NAODOC text');
  return value;
}
function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid NAODOC numeric value');
  return value;
}
function integer(value: unknown, min: number, max = 10_000) {
  const result = number(value);
  if (!Number.isSafeInteger(result) || result < min || result > max) throw new Error('Invalid NAODOC integer or span');
  return result;
}
function optionalText(value: unknown) { return value === null ? null : text(value); }
function stringMap(value: unknown) { Object.values(object(value)).forEach(text); }

function union(value: unknown, cases: Record<string, number>) {
  const record = object(value);
  const kind = text(record.Case);
  if (!Object.hasOwn(cases, kind)) throw new Error(`Unsupported NAODOC case: ${kind}`);
  const fields = record.Fields === undefined ? [] : array(record.Fields);
  if (fields.length !== cases[kind]) throw new Error(`Invalid NAODOC payload: ${kind}`);
  return { kind, fields };
}

function choice(value: unknown, values: Record<string, string>) {
  const { kind } = union(value, Object.fromEntries(Object.keys(values).map(key => [key, 0])));
  return values[kind];
}

const alignments = { Left: 'left', Center: 'center', Right: 'right', Justify: 'justify' };
const alignment = (value: unknown) => choice(value, alignments);
const layoutAlignments = {
  Start: 'start', Center: 'center', End: 'end', Stretch: 'stretch', Baseline: 'baseline',
  SpaceBetween: 'space-between', SpaceAround: 'space-around', SpaceEvenly: 'space-evenly',
};

function length(value: unknown, allowAuto = false, allowFr = false, nonnegative = false): string {
  const record = object(value);
  const size = number(record.Value);
  const unit = choice(record.Unit, { Px: 'px', Pt: 'pt', Em: 'em', Percent: '%', Fr: 'fr', Auto: 'auto' });
  if (unit !== 'auto' && Math.abs(size) > 100_000) throw new Error('Excessive NAODOC layout dimension');
  if ((!allowAuto && unit === 'auto') || (!allowFr && unit === 'fr') || (nonnegative && size < 0 && unit !== 'auto')) throw new Error('Invalid NAODOC length for this layout');
  return unit === 'auto' ? 'auto' : `${size}${unit}`;
}

function color(value: unknown): string {
  const result = text(value);
  if (!/^#[\da-f]{6}([\da-f]{2})?$/i.test(result)) throw new Error('NAODOC preview colors must use #RRGGBB or #RRGGBBAA');
  return result;
}

function edges(value: unknown, prefix: 'margin' | 'padding') {
  const record = object(value);
  const style: NaoStyle = {};
  for (const edge of ['Top', 'Right', 'Bottom', 'Left']) style[`${prefix}${edge}`] = length(record[edge], false, false, prefix === 'padding');
  return style;
}

function sizeStyle(value: unknown): NaoStyle {
  if (value === null) return {};
  const record = object(value);
  return { width: length(record.Width, true, false, true), height: length(record.Height, true, false, true) };
}

function boxStyle(value: unknown): NaoStyle {
  if (value === null) return {};
  const record = object(value);
  const style: NaoStyle = {};
  if (record.Background !== null) style.backgroundColor = color(record.Background);
  if (record.Padding !== null) Object.assign(style, edges(record.Padding, 'padding'));
  if (record.Margin !== null) Object.assign(style, edges(record.Margin, 'margin'));
  for (const key of ['Width', 'Height', 'MinWidth', 'MaxWidth']) {
    if (record[key] !== null) style[key[0].toLowerCase() + key.slice(1)] = length(record[key], true, false, true);
  }
  if (record.TextAlign !== null) style.textAlign = alignment(record.TextAlign);
  if (record.Border !== null) {
    const border = object(record.Border);
    style.borderWidth = length(border.Width, false, false, true);
    style.borderColor = color(border.Color);
    style.borderStyle = choice(border.Style, { NoBorder: 'none', Solid: 'solid', Dashed: 'dashed', Dotted: 'dotted' });
    style.borderRadius = length(border.Radius, false, false, true);
  }
  return style;
}

function textStyle(value: unknown): NaoStyle {
  const record = object(value);
  const style: NaoStyle = {};
  if (record.FontFamily !== null) {
    const family = text(record.FontFamily);
    if (!CSS.supports('font-family', family)) throw new Error('Invalid NAODOC font family');
    style.fontFamily = family;
  }
  if (record.FontSize !== null) style.fontSize = length(record.FontSize, false, false, true);
  if (record.Weight !== null) style.fontWeight = choice(record.Weight, {
    Thin: '100', Light: '300', Normal: '400', Medium: '500', SemiBold: '600', Bold: '700', Black: '900',
  });
  if (record.Style !== null) style.fontStyle = choice(record.Style, { Upright: 'normal', Italic: 'italic', Oblique: 'oblique' });
  const decorations = array(record.Decorations).map(value => choice(value, { Underline: 'underline', LineThrough: 'line-through', Overline: 'overline' }));
  if (decorations.length) style.textDecorationLine = decorations.join(' ');
  if (record.Color !== null) style.color = color(record.Color);
  if (record.Background !== null) style.backgroundColor = color(record.Background);
  stringMap(record.Features);
  return style;
}

function pageStyle(value: unknown): NaoStyle {
  const record = object(value);
  choice(record.Orientation, { Portrait: 'portrait', Landscape: 'landscape' });
  return {
    width: length(record.Width, false, false, true),
    height: length(record.Height, false, false, true),
    ...edges(record.Margins, 'padding'),
  };
}

function layout(value: unknown) {
  const { kind, fields } = union(value, { Flow: 0, Flex: 1, Grid: 1, Absolute: 0 });
  const style: NaoStyle = {};
  if (kind === 'Absolute') style.position = 'relative';
  if (kind === 'Flex') {
    const options = object(fields[0]);
    Object.assign(style, {
      display: 'flex',
      flexDirection: choice(options.Direction, { Row: 'row', RowReverse: 'row-reverse', Column: 'column', ColumnReverse: 'column-reverse' }),
      flexWrap: choice(options.Wrap, { NoWrap: 'nowrap', Wrap: 'wrap', WrapReverse: 'wrap-reverse' }),
      justifyContent: choice(options.Justify, layoutAlignments),
      alignItems: choice(options.AlignItems, layoutAlignments),
      gap: length(options.Gap, false, false, true),
    });
  }
  if (kind === 'Grid') {
    const options = object(fields[0]);
    Object.assign(style, {
      display: 'grid',
      gridTemplateColumns: array(options.Columns).map(value => length(value, true, true, true)).join(' '),
      gridTemplateRows: array(options.Rows).map(value => length(value, true, true, true)).join(' '),
      columnGap: length(options.ColumnGap, false, false, true),
      rowGap: length(options.RowGap, false, false, true),
    });
  }
  return { kind, style };
}

function placement(value: unknown, parent: string) {
  const record = object(value);
  const style: NaoStyle = {};
  if (parent === 'Grid') {
    const column = record.Column === null ? null : integer(record.Column, 1);
    const row = record.Row === null ? null : integer(record.Row, 1);
    const columnSpan = record.ColumnSpan === null ? null : integer(record.ColumnSpan, 1, 1000);
    const rowSpan = record.RowSpan === null ? null : integer(record.RowSpan, 1, 1000);
    if (column !== null) style.gridColumnStart = column;
    if (row !== null) style.gridRowStart = row;
    if (columnSpan !== null) style.gridColumnEnd = `span ${columnSpan}`;
    if (rowSpan !== null) style.gridRowEnd = `span ${rowSpan}`;
  }
  if (parent === 'Flex') {
    for (const [field, css] of [['Grow', 'flexGrow'], ['Shrink', 'flexShrink']]) {
      if (record[field] !== null) {
        const value = number(record[field]);
        if (value < 0 || value > 100_000) throw new Error('Invalid NAODOC flex factor');
        style[css] = value;
      }
    }
    if (record.Basis !== null) style.flexBasis = length(record.Basis, true, false, true);
  }
  if (parent === 'Grid' || parent === 'Flex') {
    if (record.Order !== null) style.order = integer(record.Order, -10_000);
    if (record.AlignSelf !== null) style.alignSelf = choice(record.AlignSelf, layoutAlignments);
  }
  if (parent === 'Absolute' && record.Rect !== null) {
    const rect = object(record.Rect);
    const bounds = {
      left: length(rect.X), top: length(rect.Y),
      width: length(rect.Width, false, false, true), height: length(rect.Height, false, false, true),
    };
    Object.assign(style, { position: 'absolute' }, bounds);
  }
  return style;
}

// Bound the whole input, including unrendered provenance and extension metadata.
export function checkNaoDocumentComplexity(value: unknown) {
  const pending = [{ value, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const { value, depth } = pending.pop()!;
    if (++count > MAX_NODES || depth > MAX_DEPTH) throw new Error('NAODOC document exceeds preview complexity limits');
    if (value && typeof value === 'object') {
      for (const child of Object.values(value)) pending.push({ value: child, depth: depth + 1 });
    }
  }
}

export function parseNaoDocument(value: unknown): NaoDocument {
  const root = object(value);
  if (root.Schema !== 'nao-doc/1') throw new Error('Unsupported NAODOC schema; expected nao-doc/1');
  checkNaoDocumentComplexity(root);
  const metadata = object(root.Metadata);
  const title = optionalText(metadata.Title);
  const authors = array(metadata.Authors).map(text);
  const language = optionalText(metadata.Language);
  optionalText(metadata.Created);
  optionalText(metadata.Modified);
  stringMap(metadata.Properties);
  object(root.Sources);
  if (root.DefaultPage !== null) pageStyle(root.DefaultPage);
  const resourceMap = new Map<string, NaoResource>();
  const resources = array(root.Resources).map(value => {
    const record = object(value);
    const id = text(record.Id);
    if (resourceMap.has(id)) throw new Error(`Duplicate NAODOC resource ID: ${id}`);
    const { kind } = union(record.Kind, { Image: 0, Video: 0, Audio: 0, Font: 0, Embedded: 0, Binary: 0 });
    text(record.MediaType);
    optionalText(record.LocalPath);
    optionalText(record.Uri);
    optionalText(record.Sha256);
    for (const field of ['PixelWidth', 'PixelHeight', 'DurationMs']) if (record[field] !== null) integer(record[field], 0, Number.MAX_SAFE_INTEGER);
    stringMap(record.Metadata);
    const resource = { id, kind };
    resourceMap.set(id, resource);
    return resource;
  });
  const resource = (id: unknown) => {
    const result = resourceMap.get(text(id));
    if (!result) throw new Error(`Missing NAODOC resource: ${String(id)}`);
    return result;
  };
  const inlines = (value: unknown): NaoInline[] => array(value).map(inline);
  function inline(value: unknown): NaoInline {
    const { kind, fields } = union(value, { Run: 2, LineBreak: 0, Link: 2, InlineImage: 3, InlineCode: 1, InlineRaw: 2 });
    switch (kind) {
      case 'Run': return { kind, text: text(fields[0]), style: textStyle(fields[1]) };
      case 'LineBreak': return { kind };
      case 'Link': {
        const href = text(fields[1]);
        const safe = URL.canParse(href) && ['https:', 'http:', 'mailto:'].includes(new URL(href).protocol);
        return { kind, children: inlines(fields[0]), href, safe };
      }
      case 'InlineImage': return { kind, resource: resource(fields[0]), alt: optionalText(fields[1]), style: sizeStyle(fields[2]) };
      case 'InlineCode': return { kind, text: text(fields[0]) };
      case 'InlineRaw': return { kind, format: text(fields[0]), text: text(fields[1]) };
      default: throw new Error(`Unsupported NAODOC inline: ${kind}`);
    }
  }
  const blocks = (value: unknown): NaoBlock[] => array(value).map(block);
  function row(value: unknown): NaoCell[] {
    return array(object(value).Cells).map(value => {
      const record = object(value);
      return {
        blocks: blocks(record.Content), colSpan: integer(record.ColSpan, 1, 1000),
        rowSpan: integer(record.RowSpan, 1, 1000), style: boxStyle(record.Style),
      };
    });
  }
  function block(value: unknown): NaoBlock {
    const { kind, fields } = union(value, {
      Paragraph: 2, Heading: 2, ListBlock: 1, Table: 1, CodeBlock: 2,
      Quote: 1, Media: 1, Container: 1, ThematicBreak: 0, BlockRaw: 2,
    });
    switch (kind) {
      case 'Paragraph': return { kind, children: inlines(fields[0]), style: fields[1] === null ? {} : { textAlign: alignment(fields[1]) } };
      case 'Heading': return { kind, level: integer(fields[0], 1, 6), children: inlines(fields[1]) };
      case 'ListBlock': {
        const record = object(fields[0]);
        if (typeof record.Ordered !== 'boolean') throw new Error('Invalid NAODOC list ordering');
        return { kind, ordered: record.Ordered, start: record.Start === null ? 1 : integer(record.Start, -10_000), items: array(record.Items).map(value => blocks(object(value).Content)) };
      }
      case 'Table': {
        const record = object(fields[0]);
        return {
          kind, style: boxStyle(record.Style),
          columns: array(record.Columns).map(value => {
            const column = object(value);
            const style: NaoStyle = {};
            if (column.Width !== null) style.width = length(column.Width, true, false, true);
            if (column.Align !== null) style.textAlign = alignment(column.Align);
            return style;
          }),
          header: record.Header === null ? null : row(record.Header), rows: array(record.Rows).map(row),
        };
      }
      case 'CodeBlock': return { kind, language: optionalText(fields[0]), text: text(fields[1]) };
      case 'Quote': return { kind, blocks: blocks(fields[0]) };
      case 'Media': {
        const record = object(fields[0]);
        return { kind, resource: resource(record.Resource), alt: optionalText(record.Alt), style: sizeStyle(record.Size), caption: inlines(record.Caption) };
      }
      case 'Container': {
        const record = object(fields[0]);
        const parent = layout(record.Layout);
        return {
          kind, style: { ...boxStyle(record.Style), ...parent.style },
          children: array(record.Children).map(value => {
            const child = object(value);
            return { block: block(child.Content), style: placement(child.Placement, parent.kind) };
          }),
        };
      }
      case 'ThematicBreak': return { kind };
      case 'BlockRaw': return { kind, format: text(fields[0]), text: text(fields[1]) };
      default: throw new Error(`Unsupported NAODOC block: ${kind}`);
    }
  }
  const body = union(root.Body, { Fluid: 1, Paged: 1 });
  if (body.kind === 'Fluid') return { title, authors, language, resources, body: { kind: 'Fluid', blocks: blocks(body.fields[0]) } };
  const pages = array(body.fields[0]);
  if (pages.length > 200) throw new Error('NAODOC preview supports at most 200 pages');
  return {
    title, authors, language, resources,
    body: {
      kind: 'Paged',
      pages: pages.map(value => {
        const page = object(value);
        return { style: pageStyle(page.Setup), header: blocks(page.Header), content: blocks(page.Content), footer: blocks(page.Footer) };
      }),
    },
  };
}
