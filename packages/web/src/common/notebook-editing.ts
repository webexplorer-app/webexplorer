import { t } from './Localization';
import { replaceJsonToken, scanJson } from './json-editing';

interface SourceSpan { start: number; end: number; }
export interface EditableNotebookCell {
  type: string;
  source: string;
  editable: boolean;
  span: SourceSpan | null;
  array: boolean;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function notebookCells(source: string): EditableNotebookCell[] {
  const invalid = () => new Error(t('editing-notebook-invalid', 'Cell editing requires a valid nbformat 4 notebook with string or string-array cell sources.'));
  const spans = new Map<number, SourceSpan>();
  const parsed = scanJson(source, ({ path, start, end }) => {
    if (path.length === 3 && path[0] === 'cells' && typeof path[1] === 'number' && path[2] === 'source') {
      spans.set(path[1], { start, end });
    }
  }, t('editing-notebook-limit', 'Cell editing supports JSON depth 64 and 100,000 values. Use source editing for larger notebooks.'),
  t('editing-notebook-duplicates', 'Duplicate JSON keys are ambiguous for cell editing. Use source editing.'));
  if (!object(parsed) || parsed.nbformat !== 4 || !Array.isArray(parsed.cells)) throw invalid();
  return parsed.cells.map((cell: unknown, index: number) => {
    if (!object(cell) || (typeof cell.source !== 'string'
      && !(Array.isArray(cell.source) && cell.source.every(part => typeof part === 'string')))) throw invalid();
    const type = typeof cell.cell_type === 'string' ? cell.cell_type : 'unknown';
    const span = spans.get(index) ?? null;
    return { type, source: typeof cell.source === 'string' ? cell.source : cell.source.join(''),
      editable: ['code', 'markdown', 'raw'].includes(type) && !!span, span, array: Array.isArray(cell.source) };
  });
}

export function updateNotebookCell(source: string, cell: EditableNotebookCell, text: string) {
  if (!cell.editable || !cell.span) throw new Error(t('editing-notebook-invalid', 'Cell editing requires a valid nbformat 4 notebook with string or string-array cell sources.'));
  if (cell.source === text) return source;
  const replacement = JSON.stringify(cell.array ? text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [] : text);
  return replaceJsonToken(source, cell.span, replacement);
}
