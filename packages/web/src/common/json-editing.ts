import { MAX_EDIT_BYTES } from './editing';
import { t } from './Localization';

export type JsonScalarKind = 'string' | 'number' | 'boolean' | 'null';
export interface JsonToken {
  start: number;
  end: number;
  path: (string | number)[];
  kind: JsonScalarKind | 'object' | 'array';
}

export function scanJson(
  source: string,
  visit: (token: JsonToken) => void,
  limitMessage = t('editing-json-limit', 'Field editing supports JSON depth 64 and 100,000 values. Use source editing for larger documents.'),
  duplicatesMessage = t('editing-json-duplicates', 'Duplicate JSON keys are ambiguous for field editing. Use source editing.'),
): unknown {
  const document: unknown = JSON.parse(source.replace(/^\uFEFF/, ''));
  let position = source.startsWith('\uFEFF') ? 1 : 0;
  let values = 0;
  function whitespace() { while (position < source.length && /\s/.test(source[position])) position++; }
  function string(): string {
    const start = position++;
    while (position < source.length) {
      const character = source[position++];
      if (character === '\\') position++;
      else if (character === '"') break;
    }
    return JSON.parse(source.slice(start, position));
  }
  function value(depth: number, path: (string | number)[]) {
    if (depth > 64 || ++values > 100_000) throw new Error(limitMessage);
    whitespace();
    const start = position;
    let kind: JsonToken['kind'];
    if (source[position] === '{') {
      kind = 'object';
      position++;
      whitespace();
      const keys = new Set<string>();
      while (source[position] !== '}') {
        const key = string();
        if (keys.has(key)) throw new Error(duplicatesMessage);
        keys.add(key);
        whitespace();
        position++;
        value(depth + 1, [...path, key]);
        whitespace();
        if (source[position] !== ',') break;
        position++;
        whitespace();
      }
      position++;
    } else if (source[position] === '[') {
      kind = 'array';
      position++;
      whitespace();
      let index = 0;
      while (source[position] !== ']') {
        value(depth + 1, [...path, index++]);
        whitespace();
        if (source[position] !== ',') break;
        position++;
      }
      position++;
    } else if (source[position] === '"') {
      kind = 'string';
      string();
    } else {
      kind = source[position] === 'n' ? 'null' : /[tf]/.test(source[position]) ? 'boolean' : 'number';
      while (position < source.length && !/[\s,\]}]/.test(source[position])) position++;
    }
    visit({ start, end: position, path, kind });
  }
  value(0, []);
  return document;
}

export function replaceJsonToken(source: string, token: { start: number; end: number }, replacement: string) {
  const next = source.slice(0, token.start) + replacement + source.slice(token.end);
  if (new TextEncoder().encode(next).byteLength > MAX_EDIT_BYTES) {
    throw new Error(t('editing-size-limit', 'Source editing is limited to 5 MB; the original will not be truncated.'));
  }
  return next;
}

export function jsonFields(source: string) {
  const fields: JsonToken[] = [];
  scanJson(source, token => { if (token.kind !== 'object' && token.kind !== 'array') fields.push(token); });
  return fields;
}

export function jsonPointer(path: (string | number)[]) {
  return path.map(part => `/${String(part).replaceAll('~', '~0').replaceAll('/', '~1')}`).join('');
}

export function updateJsonField(source: string, token: JsonToken, kind: JsonScalarKind, text: string) {
  let replacement: string;
  if (kind === 'string') replacement = JSON.stringify(text);
  else if (kind === 'null') replacement = 'null';
  else {
    replacement = text.trim();
    if ((kind === 'boolean' && !['true', 'false'].includes(replacement))
      || (kind === 'number' && !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(replacement))) {
      throw new Error(t('editing-json-value-invalid', 'Enter a valid JSON number or true/false for a boolean.'));
    }
  }
  if (kind === token.kind && (kind === 'string' ? JSON.parse(source.slice(token.start, token.end)) === text
    : source.slice(token.start, token.end) === replacement)) return source;
  return replaceJsonToken(source, token, replacement);
}
