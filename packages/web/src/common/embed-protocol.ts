import {
  EMBED_STYLE_PARAMETERS,
  isHexColor,
  type EmbedStyleParameter,
  type EmbedStyles,
} from './theme';
import { EDITING_FEATURES_BY_VIEWER, isEditableViewer, type EmbedEditingConfiguration, type EditingFeature } from './editing-features';

export const EMBED_PROTOCOL = 'webexplorer';
export const EMBED_PROTOCOL_VERSION = 1;
export const MAX_EMBED_FILE_SIZE = 200 * 1024 * 1024;
export const EMBED_SAVE_TIMEOUT_MS = 60000;

export type EmbedErrorCode = 'invalid-request' | 'invalid-file' | 'file-too-large' | 'editing-busy'
  | 'no-file' | 'revision-conflict' | 'snapshot-failed' | 'editing-unsupported' | 'apply-failed' | 'save-failed' | 'duplicate-request';

export class EmbedRequestError extends Error {
  constructor(public readonly code: EmbedErrorCode, message: string) {
    super(message);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function validateName(value: unknown): string {
  if (typeof value !== 'string') throw new EmbedRequestError('invalid-file', 'A file name is required');
  const name = value.trim().split(/[\\/]/).pop() || '';
  if (!name || name.length > 255 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new EmbedRequestError('invalid-file', 'The file name is invalid');
  }
  return name;
}

function validateMimeType(value: unknown): string {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || value.length > 127 || !/^[\w!#$&^_.+-]+\/[\w!#$&^_.+-]+$/.test(value)) {
    throw new EmbedRequestError('invalid-file', 'The MIME type is invalid');
  }
  return value;
}

function validateSize(size: number) {
  if (size > MAX_EMBED_FILE_SIZE) {
    throw new EmbedRequestError('file-too-large', `Files larger than ${MAX_EMBED_FILE_SIZE / 1024 / 1024} MB are not supported`);
  }
}

function validateEnvelope(value: unknown, type: string): asserts value is Record<string, unknown> & { requestId: string } {
  if (!isRecord(value) || value.protocol !== EMBED_PROTOCOL || value.version !== EMBED_PROTOCOL_VERSION || value.type !== type) {
    throw new EmbedRequestError('invalid-request', 'Unsupported message');
  }
  if (typeof value.requestId !== 'string' || value.requestId.length < 1 || value.requestId.length > 100) {
    throw new EmbedRequestError('invalid-request', 'A valid requestId is required');
  }
}

export function parseEmbedOpenFileRequest(value: unknown): { requestId: string; file: File } {
  validateEnvelope(value, 'open-file');
  return { requestId: value.requestId, file: parseFilePayload(value) };
}

function parseFilePayload(value: Record<string, unknown>): File {
  const suppliedFile = value.file;
  const suppliedData = value.data;
  const hasFile = suppliedFile instanceof File;
  const hasData = suppliedData instanceof ArrayBuffer
    || (suppliedData instanceof Uint8Array && suppliedData.buffer instanceof ArrayBuffer);
  if (hasFile === hasData) {
    throw new EmbedRequestError('invalid-request', 'Provide exactly one of file or data');
  }

  if (suppliedFile instanceof File) {
    validateSize(suppliedFile.size);
    const name = validateName(suppliedFile.name);
    const type = validateMimeType(suppliedFile.type);
    const file = name === suppliedFile.name && type === suppliedFile.type
      ? suppliedFile
      : new File([suppliedFile], name, { type, lastModified: suppliedFile.lastModified });
    return file;
  }

  if (!(suppliedData instanceof ArrayBuffer) && !(suppliedData instanceof Uint8Array && suppliedData.buffer instanceof ArrayBuffer)) {
    throw new EmbedRequestError('invalid-file', 'The file data is invalid');
  }
  let data: ArrayBuffer;
  if (suppliedData instanceof ArrayBuffer) {
    data = suppliedData;
  } else {
    data = new ArrayBuffer(suppliedData.byteLength);
    new Uint8Array(data).set(suppliedData);
  }
  validateSize(data.byteLength);
  const name = validateName(value.name);
  const type = validateMimeType(value.mimeType);
  const lastModified = typeof value.lastModified === 'number' && Number.isFinite(value.lastModified)
    ? value.lastModified
    : Date.now();
  return new File([data], name, { type, lastModified });
}

export function parseEmbedGetFileRequest(value: unknown) {
  validateEnvelope(value, 'get-file');
  return { requestId: value.requestId, fileRequestId: validateFileRequestId(value.fileRequestId) };
}

export function parseEmbedUpdateFileRequest(value: unknown, type: 'update-file' | 'apply-edit' = 'update-file') {
  validateEnvelope(value, type);
  const fileRequestId = validateFileRequestId(value.fileRequestId);
  if (!Number.isSafeInteger(value.baseRevision) || Number(value.baseRevision) < 0) {
    throw new EmbedRequestError('invalid-request', 'baseRevision must be a nonnegative safe integer');
  }
  return { requestId: value.requestId, fileRequestId, baseRevision: Number(value.baseRevision), file: parseFilePayload(value) };
}

export function parseEmbedDraftRequest(value: unknown, type: 'get-draft-state' | 'save-file') {
  validateEnvelope(value, type);
  const fileRequestId = validateFileRequestId(value.fileRequestId);
  if (type === 'save-file' && (!Number.isSafeInteger(value.baseRevision) || Number(value.baseRevision) < 0)) {
    throw new EmbedRequestError('invalid-request', 'baseRevision must be a nonnegative safe integer');
  }
  return { requestId: value.requestId, fileRequestId, baseRevision: value.baseRevision,
    sessionId: type === 'save-file' ? validateFileRequestId(value.sessionId) : undefined };
}

export function parseEmbedApplyRequest(value: unknown) {
  const request = parseEmbedUpdateFileRequest(value, 'apply-edit');
  return { ...request, sessionId: validateFileRequestId(isRecord(value) ? value.sessionId : undefined) };
}

function validateFileRequestId(value: unknown): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 100) {
    throw new EmbedRequestError('invalid-request', 'A valid fileRequestId is required');
  }
  return value;
}

export function parseEmbedConfigureRequest(value: unknown): { requestId: string; styles: EmbedStyles; editing?: EmbedEditingConfiguration } {
  validateEnvelope(value, 'configure');
  if (value.styles === undefined && value.editing === undefined) {
    throw new EmbedRequestError('invalid-request', 'A styles or editing object is required');
  }
  if (value.styles !== undefined && (!isRecord(value.styles) || Array.isArray(value.styles))) {
    throw new EmbedRequestError('invalid-request', 'styles must be an object');
  }

  const styles: EmbedStyles = {};
  for (const [name, color] of Object.entries(value.styles ?? {})) {
    if (!EMBED_STYLE_PARAMETERS.includes(name as EmbedStyleParameter)) {
      throw new EmbedRequestError('invalid-request', `Unsupported style: ${name}`);
    }
    if (!isHexColor(color)) {
      throw new EmbedRequestError('invalid-request', `Style ${name} must be a six-digit hex color`);
    }
    styles[name as EmbedStyleParameter] = color;
  }
  return { requestId: value.requestId, styles, ...(value.editing === undefined ? {} : { editing: parseEditing(value.editing) }) };
}

function parseEditing(value: unknown): EmbedEditingConfiguration {
  if (!isRecord(value) || Array.isArray(value) || typeof value.enabled !== 'boolean'
    || (value.hostEdits !== undefined && typeof value.hostEdits !== 'boolean')
    || Object.keys(value).some(key => !['enabled', 'viewers', 'hostEdits'].includes(key))) {
    throw new EmbedRequestError('invalid-request', 'editing must contain enabled (boolean) and optionally viewers and hostEdits (boolean)');
  }
  const hostEdits = value.hostEdits === undefined ? {} : { hostEdits: value.hostEdits };
  if (value.viewers === undefined) return { enabled: value.enabled, ...hostEdits };
  if (!isRecord(value.viewers) || Array.isArray(value.viewers)) throw new EmbedRequestError('invalid-request', 'editing.viewers must be an object');
  const viewers: EmbedEditingConfiguration['viewers'] = {};
  for (const [viewer, features] of Object.entries(value.viewers)) {
    if (!isEditableViewer(viewer) || !Array.isArray(features) || new Set(features).size !== features.length) {
      throw new EmbedRequestError('invalid-request', `Invalid editing feature list for ${viewer}`);
    }
    const supported: readonly string[] = EDITING_FEATURES_BY_VIEWER[viewer];
    const validated: EditingFeature[] = [];
    for (const feature of features) {
      if (typeof feature !== 'string' || !supported.includes(feature)) {
        throw new EmbedRequestError('invalid-request', `Unsupported editing feature ${String(feature)} for ${viewer}`);
      }
      validated.push(feature as EditingFeature);
    }
    viewers[viewer] = validated;
  }
  return { enabled: value.enabled, ...hostEdits, viewers };
}

export function parseEmbedSaveResult(value: unknown): { requestId: string; fileRequestId: string; ok: boolean; message?: string } {
  validateEnvelope(value, 'save-result');
  if (typeof value.fileRequestId !== 'string' || value.fileRequestId.length < 1 || value.fileRequestId.length > 100
    || typeof value.ok !== 'boolean') {
    throw new EmbedRequestError('invalid-request', 'save-result requires fileRequestId and ok (boolean)');
  }
  if (!value.ok && (!isRecord(value.error) || typeof value.error.message !== 'string'
    || !value.error.message.trim() || value.error.message.length > 1000)) {
    throw new EmbedRequestError('invalid-request', 'A failed save-result requires an error message (up to 1000 characters)');
  }
  return { requestId: value.requestId, fileRequestId: value.fileRequestId, ok: value.ok,
    ...(!value.ok && isRecord(value.error) ? { message: String(value.error.message) } : {}) };
}

export function messageTypeFromMessage(value: unknown): string {
  if (!isRecord(value) || typeof value.type !== 'string') return '';
  return value.type;
}

export function requestIdFromMessage(value: unknown): string {
  if (!isRecord(value) || typeof value.requestId !== 'string') return '';
  return value.requestId.slice(0, 100);
}