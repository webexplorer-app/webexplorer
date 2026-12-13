import * as XLSX from 'xlsx';
import initSqlJs, { type Database, type SqlValue } from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { MAX_EDIT_BYTES } from './editing';
import { quoteSqlIdentifier } from './sqlite';
import { t } from './Localization';

export type CellKind = 'text' | 'number' | 'boolean' | 'null' | 'formula';
export interface EditableCell { text: string; kind: CellKind; editable: boolean; offset?: number; }
export interface EditableGrid {
  columns: string[];
  rows: EditableCell[][];
  rowStart?: number;
  rowOffset?: number;
  rowLabels?: string[];
}
export interface TableDocument {
  tables: string[];
  kinds: CellKind[];
  warning: string;
  rowCount?: number;
  bytesPerRow?: number;
  pageSize?: number;
  grid(table: string, startRow?: number): EditableGrid;
  update(table: string, row: number, column: number, kind: CellKind, text: string): void | boolean;
  file(): File;
  close(): void;
}

function value(kind: CellKind, text: string): string | number | boolean | null {
  switch (kind) {
    case 'null': return null;
    case 'number': {
      if (!text.trim() || !Number.isFinite(Number(text))) throw new Error(t('editing-invalid-number', 'Enter a finite number.'));
      return Number(text);
    }
    case 'boolean':
      if (text !== 'true' && text !== 'false') throw new Error(t('editing-invalid-boolean', 'Enter true or false.'));
      return text === 'true';
    default: return text;
  }
}

function cell(value: unknown, editable: boolean): EditableCell {
  if (value === null || value === undefined) return { text: '', kind: 'null', editable };
  if (value instanceof Uint8Array) return { text: `[BLOB: ${value.length} bytes]`, kind: 'text', editable: false };
  if (typeof value === 'number') return { text: String(value), kind: 'number', editable };
  if (typeof value === 'boolean') return { text: String(value), kind: 'boolean', editable };
  return { text: String(value), kind: 'text', editable };
}

interface CsvCell { text: string; start: number; end: number; quoted: boolean; }
function csvRows(source: string): CsvCell[][] {
  const rows: CsvCell[][] = [];
  let cursor = source.startsWith('\uFEFF') ? 1 : 0;
  let count = 0;
  while (cursor < source.length) {
    if (source[cursor] === '#' || /[\r\n]/.test(source[cursor])) {
      if (source[cursor] === '#') while (cursor < source.length && !/[\r\n]/.test(source[cursor])) cursor++;
      if (source[cursor] === '\r' && source[cursor + 1] === '\n') cursor++;
      cursor++;
      continue;
    }
    const row: CsvCell[] = [];
    while (true) {
      const start = cursor;
      const quoted = source[cursor] === '"';
      let text = '';
      if (quoted) {
        cursor++;
        let closed = false;
        while (cursor < source.length) {
          const character = source[cursor++];
          if (character !== '"') text += character;
          else if (source[cursor] === '"') { text += '"'; cursor++; }
          else { closed = true; break; }
        }
        if (!closed || (cursor < source.length && !/[,#\r\n]/.test(source[cursor]))) {
          throw new Error(t('editing-invalid-csv', 'Invalid comma-separated CSV.'));
        }
      } else {
        while (cursor < source.length && !/[,#\r\n]/.test(source[cursor])) {
          if (source[cursor] === '"') throw new Error(t('editing-invalid-csv', 'Invalid comma-separated CSV.'));
          text += source[cursor++];
        }
      }
      if (++count > 100_000) throw new Error(t('editing-table-limit', 'Cell editing supports at most 100,000 CSV cells and 200 displayed columns.'));
      row.push({ text, start, end: cursor, quoted });
      if (source[cursor] === ',') { cursor++; continue; }
      if (source[cursor] === '#') while (cursor < source.length && !/[\r\n]/.test(source[cursor])) cursor++;
      if (source[cursor] === '\r' && source[cursor + 1] === '\n') cursor++;
      if (cursor < source.length) cursor++;
      break;
    }
    rows.push(row);
  }
  if (rows.some(row => row.length > 200)) throw new Error(t('editing-table-limit', 'Cell editing supports at most 100,000 CSV cells and 200 displayed columns.'));
  return rows;
}

function csvDocument(file: File, original: string): TableDocument {
  let source = original;
  let rows = csvRows(source);
  return {
    tables: [file.name], kinds: ['text'], warning: '',
    grid: () => ({
      columns: Array.from({ length: rows.reduce((width, row) => Math.max(width, row.length), 0) }, (_, column) => XLSX.utils.encode_col(column)),
      rows: rows.slice(0, 1000).map(row => row.map(field => cell(field.text, true))),
    }),
    update: (_table, row, column, kind, text) => {
      if (kind !== 'text') throw new Error('CSV cells must remain text');
      const field = rows[row]?.[column];
      if (!field) throw new Error('CSV cell is unavailable');
      if (field.text === text) return;
      const replacement = field.quoted || /[",\r\n#]/.test(text) || (!text && rows[row].length === 1)
        ? `"${text.replaceAll('"', '""')}"` : text;
      const next = source.slice(0, field.start) + replacement + source.slice(field.end);
      const parsed = csvRows(next);
      source = next;
      rows = parsed;
    },
    file: () => new File([source], file.name, { type: file.type || 'text/csv' }),
    close: () => {},
  };
}

function excelDocument(file: File, bytes: ArrayBuffer): TableDocument {
  const workbook = XLSX.read(bytes, { type: 'array', cellStyles: true, cellNF: true, bookVBA: true });
  if (workbook.vbaraw) throw new Error(t('editing-workbook-unsupported', 'Macro-enabled workbooks are read-only.'));
  const ranges = new Map<string, XLSX.Range>();
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    for (const address of Object.keys(sheet)) {
      if (address.startsWith('!')) continue;
      const data: XLSX.CellObject | undefined = sheet[address];
      if (data?.f && data.t === 'z') {
        // SheetJS synthesizes a zero for formulas without cached results.
        data.t = 'n';
        delete data.v;
        delete data.w;
      }
    }
    const range = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1');
    if (range.e.c - range.s.c >= 200) throw new Error(t('editing-table-limit', 'Cell editing supports at most 100,000 CSV cells and 200 displayed columns.'));
    ranges.set(name, range);
  }
  return {
    tables: workbook.SheetNames, kinds: ['text', 'number', 'boolean', 'null', 'formula'],
    warning: t('editing-workbook-warning', 'Exported XLSX may not preserve advanced Office features. Formulas are not recalculated here.'),
    grid: table => {
      const range = ranges.get(table);
      const sheet = workbook.Sheets[table];
      if (!range || !sheet) throw new Error('Worksheet is unavailable');
      const arrays: XLSX.Range[] = [];
      for (const key of Object.keys(sheet)) {
        if (key.startsWith('!')) continue;
        const data: XLSX.CellObject | undefined = sheet[key];
        if (data?.F) arrays.push(XLSX.utils.decode_range(data.F));
      }
      return {
        rowStart: range.s.r + 1,
        columns: Array.from({ length: range.e.c - range.s.c + 1 }, (_, column) => XLSX.utils.encode_col(range.s.c + column)),
        rows: Array.from({ length: Math.min(1000, range.e.r - range.s.r + 1) }, (_, row) =>
          Array.from({ length: range.e.c - range.s.c + 1 }, (_, column) => {
            const address = { r: range.s.r + row, c: range.s.c + column };
            const data: XLSX.CellObject | undefined = sheet[XLSX.utils.encode_cell(address)];
            const merged = sheet['!merges']?.some(merge => address.r >= merge.s.r && address.r <= merge.e.r
              && address.c >= merge.s.c && address.c <= merge.e.c);
            const array = arrays.some(range => address.r >= range.s.r && address.r <= range.e.r
              && address.c >= range.s.c && address.c <= range.e.c);
            return data?.f ? { text: data.f, kind: 'formula', editable: !merged && !array }
              : cell(data?.v, !merged && !array);
          })),
      };
    },
    update: (table, row, column, kind, text) => {
      const range = ranges.get(table);
      if (!range) throw new Error('Worksheet is unavailable');
      const address = XLSX.utils.encode_cell({ r: range.s.r + row, c: range.s.c + column });
      const sheet = workbook.Sheets[table];
      const previous: XLSX.CellObject | undefined = sheet[address];
      const data = value(kind, text);
      const next: XLSX.CellObject = { ...previous, t: 'z' };
      delete next.f;
      delete next.F;
      delete next.w;
      delete next.v;
      if (kind === 'formula') {
        const formula = text.replace(/^=/, '').trim();
        if (!formula) throw new Error(t('editing-invalid-formula', 'Enter a nonempty formula.'));
        next.t = 'n';
        next.f = formula;
      } else if (data !== null) {
        next.t = typeof data === 'number' ? 'n' : typeof data === 'boolean' ? 'b' : 's';
        next.v = data;
      }
      sheet[address] = next;
    },
    file: () => new File([XLSX.write(workbook, { type: 'array', bookType: 'xlsx', cellStyles: true })], file.name,
      { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    close: () => {},
  };
}

let sqliteModule: ReturnType<typeof initSqlJs> | null = null;
async function sqliteDocument(file: File, bytes: ArrayBuffer): Promise<TableDocument> {
  sqliteModule ??= initSqlJs({ locateFile: () => sqlWasmUrl });
  const SQL = await sqliteModule.catch(error => { sqliteModule = null; throw error; });
  const db: Database = new SQL.Database(new Uint8Array(bytes));
  try {
    db.run('PRAGMA foreign_keys = ON');
    const tables = (db.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")[0]?.values ?? [])
      .map(row => String(row[0]));
    const grids = new Map<string, { grid: EditableGrid; raw: SqlValue[][]; primary: string[]; columns: string[] }>();
    const grid = (table: string) => {
      if (!tables.includes(table)) throw new Error('SQLite table is unavailable');
      const schema = db.exec(`PRAGMA table_xinfo(${quoteSqlIdentifier(table)})`)[0]?.values ?? [];
      const primary = schema.filter(row => Number(row[5]) > 0).sort((a, b) => Number(a[5]) - Number(b[5])).map(row => String(row[1]));
      const generated = new Set(schema.filter(row => Number(row[6]) !== 0).map(row => String(row[1])));
      const result = db.exec(`SELECT * FROM ${quoteSqlIdentifier(table)} LIMIT 1000`)[0];
      const columns = result?.columns ?? schema.map(row => String(row[1]));
      if (columns.length > 200) throw new Error(t('editing-table-limit', 'Cell editing supports at most 100,000 CSV cells and 200 displayed columns.'));
      const raw = result?.values ?? [];
      const data = {
        columns, rows: raw.map(row => row.map((entry, index) => cell(entry, primary.length > 0 && !primary.includes(columns[index])
          && !generated.has(columns[index]) && primary.every(name => {
            const index = columns.indexOf(name);
            const key = row[index];
            return index >= 0 && key !== null && !(key instanceof Uint8Array)
              && (typeof key !== 'number' || Number.isSafeInteger(key));
          })))),
      };
      grids.set(table, { grid: data, raw, primary, columns });
      return data;
    };
    return {
      tables, kinds: ['text', 'number', 'null'],
      warning: t('editing-sqlite-warning', 'Only existing non-key cells in tables with non-null primary keys can be edited. BLOBs and generated columns are read-only.'),
      grid,
      update: (table, row, column, kind, text) => {
        const current = grids.get(table);
        if (!current?.grid.rows[row]?.[column]?.editable) throw new Error('SQLite cell is read-only');
        const next = value(kind, text);
        if (typeof next === 'boolean') throw new Error('SQLite boolean values must be stored explicitly as numbers');
        const params: SqlValue[] = [next, ...current.primary.map(name => current.raw[row][current.columns.indexOf(name)])];
        db.run('BEGIN');
        try {
          db.run(`UPDATE ${quoteSqlIdentifier(table)} SET ${quoteSqlIdentifier(current.columns[column])} = ?
            WHERE ${current.primary.map(name => `${quoteSqlIdentifier(name)} = ?`).join(' AND ')}`, params);
          if (Number(db.exec('SELECT changes()')[0]?.values[0][0]) !== 1) throw new Error('The SQLite update did not affect exactly one row');
          db.run('COMMIT');
        } catch (error) { db.run('ROLLBACK'); throw error; }
        grid(table);
      },
      file: () => new File([new Uint8Array(db.export())], file.name, { type: 'application/vnd.sqlite3' }),
      close: () => db.close(),
    };
  } catch (error) { db.close(); throw error; }
}

export async function openTableDocument(file: File, format: string): Promise<TableDocument> {
  if (file.size > MAX_EDIT_BYTES) throw new Error(t('editing-data-size-limit', 'Cell editing is limited to 5 MB.'));
  const bytes = await file.arrayBuffer();
  if (format === 'csv' || file.name.toLowerCase().endsWith('.csv')) {
    return csvDocument(file, new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  }
  if (format === 'sqlite') return sqliteDocument(file, bytes);
  if (format === 'excel' && file.name.toLowerCase().endsWith('.xlsx')) return excelDocument(file, bytes);
  throw new Error(t('editing-workbook-unsupported', 'Macro-enabled workbooks are read-only.'));
}
