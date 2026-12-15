export const EDITING_FEATURES_BY_VIEWER = {
  code: ['source', 'json'],
  tree: ['source', 'json'],
  markdown: ['source', 'json'],
  naodoc: ['source', 'json'],
  mermaid: ['source', 'json'],
  graphviz: ['source', 'json'],
  plantuml: ['source', 'json'],
  vega: ['source', 'json'],
  geojson: ['source', 'json'],
  drawio: ['source', 'json'],
  excalidraw: ['source', 'json'],
  tiledmap: ['source', 'json'],
  config: ['source', 'json'],
  subtitle: ['source', 'json'],
  ical: ['source', 'json'],
  log: ['source', 'json'],
  diff: ['source', 'json'],
  url: ['source', 'json'],
  clipboard: ['source', 'json'],
  notebook: ['source', 'json', 'notebook'],
  mbox: ['source', 'json'],
  rtf: ['source', 'json'],
  wasm: ['source', 'json'],
  email: ['source'],
  three: ['source', 'json'],
  flow: ['source', 'flow-visual'],
  image: ['source', 'rotate', 'flip', 'resize', 'crop'],
  csv: ['cells'],
  excel: ['cells'],
  sqlite: ['cells'],
  hex: ['bytes'],
  binary: ['bytes'],
  audio: ['trim'],
  pdf: ['annotation', 'form', 'extract', 'stamp'],
} as const;

export type EditableViewer = keyof typeof EDITING_FEATURES_BY_VIEWER;
export type EditingFeature = typeof EDITING_FEATURES_BY_VIEWER[EditableViewer][number];
export interface EmbedEditingConfiguration {
  enabled: boolean;
  hostEdits?: boolean;
  viewers?: Partial<Record<EditableViewer, EditingFeature[]>>;
}
export const JSON_EDITING_FORMATS = new Set(['naodoc', 'vega', 'geojson', 'excalidraw', 'notebook', 'clipboard']);
export function supportsJsonEditing(format: string, file: File | null) {
  return JSON_EDITING_FORMATS.has(format) || ['json', 'tmj', 'gltf'].includes(file?.name.split('.').pop()?.toLowerCase() ?? '');
}

export function isEditableViewer(value: string): value is EditableViewer {
  return Object.hasOwn(EDITING_FEATURES_BY_VIEWER, value);
}

export function hasEditingFeature(features: readonly EditingFeature[] | null, feature: EditingFeature) {
  return features === null || features.includes(feature);
}

export function allowedEditingFeatures(
  viewer: string, supported: readonly EditingFeature[], configuration: EmbedEditingConfiguration | null,
): readonly EditingFeature[] {
  if (!configuration) return supported;
  if (!configuration.enabled || !isEditableViewer(viewer)) return [];
  const allowed: readonly EditingFeature[] = configuration.viewers
    ? configuration.viewers[viewer] ?? []
    : EDITING_FEATURES_BY_VIEWER[viewer];
  return supported.filter(feature => allowed.includes(feature));
}
