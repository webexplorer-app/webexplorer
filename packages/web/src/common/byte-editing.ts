import { MAX_EDIT_BYTES } from './editing';
import { t } from './Localization';
import type { TableDocument } from './table-editing';

const BYTES_PER_ROW = 16;
const PAGE_ROWS = 256;

export async function openByteDocument(file: File): Promise<TableDocument> {
  if (file.size > MAX_EDIT_BYTES) throw new Error(t('editing-data-size-limit', 'Cell editing is limited to 5 MB.'));
  const bytes = new Uint8Array(await file.arrayBuffer());
  const rowCount = Math.ceil(bytes.length / BYTES_PER_ROW);
  return {
    tables: [file.name], kinds: ['text'], rowCount, bytesPerRow: BYTES_PER_ROW, pageSize: PAGE_ROWS,
    warning: t('editing-byte-warning', 'Raw byte edits can invalidate the file format. Only selected bytes change; the entire file is downloaded.'),
    grid: (_table, startRow = 0) => {
      if (!Number.isInteger(startRow) || startRow < 0 || startRow > Math.max(0, rowCount - 1)) {
        throw new Error(t('editing-invalid-offset', 'Enter an offset within the file, in decimal or 0x-prefixed hexadecimal.'));
      }
      const count = Math.min(PAGE_ROWS, rowCount - startRow);
      return {
        columns: Array.from({ length: BYTES_PER_ROW }, (_, column) => column.toString(16).toUpperCase().padStart(2, '0')),
        rowOffset: startRow,
        rowLabels: Array.from({ length: count }, (_, row) => ((startRow + row) * BYTES_PER_ROW).toString(16).toUpperCase().padStart(8, '0')),
        rows: Array.from({ length: count }, (_, row) => {
          const offset = (startRow + row) * BYTES_PER_ROW;
          return Array.from({ length: Math.min(BYTES_PER_ROW, bytes.length - offset) }, (_, column) => ({
            offset: offset + column, text: bytes[offset + column].toString(16).toUpperCase().padStart(2, '0'),
            kind: 'text' as const, editable: true,
          }));
        }),
      };
    },
    update: (_table, row, column, kind, text) => {
      const offset = row * BYTES_PER_ROW + column;
      if (!Number.isInteger(row) || row < 0 || !Number.isInteger(column) || column < 0 || column >= BYTES_PER_ROW || offset >= bytes.length) {
        throw new Error(t('editing-invalid-offset', 'Enter an offset within the file, in decimal or 0x-prefixed hexadecimal.'));
      }
      if (kind !== 'text' || !/^[0-9a-f]{2}$/i.test(text)) {
        throw new Error(t('editing-invalid-byte', 'Enter exactly two hexadecimal digits (00-FF).'));
      }
      const value = Number.parseInt(text, 16);
      if (value === bytes[offset]) return false;
      bytes[offset] = value;
      return true;
    },
    file: () => new File([bytes], file.name, { type: file.type }),
    close: () => {},
  };
}
