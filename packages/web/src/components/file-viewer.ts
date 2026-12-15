import { html, css } from 'lit';
import { StyledLitElement } from './styled-element';
import { editingDraftFor } from './editing-draft';
import { customElement, property, state } from 'lit/decorators.js';
import { detectMimeType, mimeType } from '../common/file';
import { getFileTypeByMime, getFileTypeByExtension } from '../common/supported-types';
import type { SupportedFormat } from './viewers/three-viewer';
import { allowedEditingFeatures, supportsJsonEditing, type EmbedEditingConfiguration, type EditingFeature } from '../common/editing-features';
import type { EmbedSaveFileHandler, SaveFileHandler } from '../common/editing';

// Import viewer components that are always loaded (small/common)
import './viewers/image-viewer';
import './viewers/video-viewer';
import './viewers/audio-viewer';
import './viewers/binary-viewer';
import './viewers/default-viewer';

// Lazy load function map - explicit imports for Vite code splitting
const VIEWER_LOADERS: Record<string, () => Promise<unknown>> = {
  'flow-viewer': () => import('./viewers/flow-viewer'),
  'pdf-viewer': () => import('./viewers/pdf-viewer'),
  'word-viewer': () => import('./viewers/word-viewer'),
  'naodoc-viewer': () => import('./viewers/naodoc-viewer'),
  'excel-viewer': () => import('./viewers/excel-viewer'),
  'powerpoint-viewer': () => import('./viewers/powerpoint-viewer'),
  'rtf-viewer': () => import('./viewers/rtf-viewer'),
  'opendocument-viewer': () => import('./viewers/opendocument-viewer'),
  'iwork-viewer': () => import('./viewers/iwork-viewer'),
  'epub-viewer': () => import('./viewers/epub-viewer'),
  'mobi-viewer': () => import('./viewers/mobi-viewer'),
  'archive-viewer': () => import('./viewers/archive-viewer'),
  'psd-viewer': () => import('./viewers/psd-viewer'),
  'dicom-viewer': () => import('./viewers/dicom-viewer'),
  'three-viewer': () => import('./viewers/three-viewer'),
  'tab-viewer': () => import('./viewers/tab-viewer'),
  'torrent-viewer': () => import('./viewers/torrent-viewer'),
  'csv-viewer': () => import('./viewers/csv-viewer'),
  'sqlite-viewer': () => import('./viewers/sqlite-viewer'),
  'parquet-viewer': () => import('./viewers/parquet-viewer'),
  'notebook-viewer': () => import('./viewers/notebook-viewer'),
  'email-viewer': () => import('./viewers/email-viewer'),
  'mbox-viewer': () => import('./viewers/mbox-viewer'),
  'wasm-viewer': () => import('./viewers/wasm-viewer'),
  'ffmpeg-viewer': () => import('./viewers/ffmpeg-viewer'),
  'code-viewer': () => import('./viewers/code-viewer'),
  'markdown-viewer': () => import('./viewers/markdown-viewer'),
  'font-viewer': () => import('./viewers/font-viewer'),
  'subtitle-viewer': () => import('./viewers/subtitle-viewer'),
  'ical-viewer': () => import('./viewers/ical-viewer'),
  'comic-viewer': () => import('./viewers/comic-viewer'),
  'tree-viewer': () => import('./viewers/tree-viewer'),
  'log-viewer': () => import('./viewers/log-viewer'),
  'config-viewer': () => import('./viewers/config-viewer'),
  'hex-viewer': () => import('./viewers/hex-viewer'),
  'diff-viewer': () => import('./viewers/diff-viewer'),
  'certificate-viewer': () => import('./viewers/certificate-viewer'),
  'fiddler-viewer': () => import('./viewers/fiddler-viewer'),
  'clipboard-viewer': () => import('./viewers/clipboard-viewer'),
  'url-viewer': () => import('./viewers/url-viewer'),
  'mermaid-viewer': () => import('./viewers/mermaid-viewer'),
  'graphviz-viewer': () => import('./viewers/graphviz-viewer'),
  'vega-viewer': () => import('./viewers/vega-viewer'),
  'drawio-viewer': () => import('./viewers/drawio-viewer'),
  'excalidraw-viewer': () => import('./viewers/excalidraw-viewer'),
  'tiledmap-viewer': () => import('./viewers/tiledmap-viewer'),
  'geojson-viewer': () => import('./viewers/geojson-viewer'),
  'plantuml-viewer': () => import('./viewers/plantuml-viewer'),
};

@customElement('file-viewer')
export class FileViewer extends StyledLitElement {
  static styles = css`
    :host {
      display: block;
    }
    .file-viewer {
      min-height: 200px;
    }
    :host([fill-viewport]) {
      height: 100%;
      min-height: 0;
    }
  `;

  @property({ attribute: false })
  file: File | null = null;

  @property({ type: Boolean })
  darkMode = false;
  @property({ attribute: false }) editingConfiguration: EmbedEditingConfiguration | null = null;
  @property({ attribute: false }) saveFile: EmbedSaveFileHandler | null = null;
  @property({ attribute: false }) embeddedChild = false;

  @state()
  private viewerLoaded = false;

  @state()
  private viewerType: string = 'default';

  @state()
  private previewFile: File | null = null;
  // Retain saved bytes without rendering hidden previews (which may contact external services).
  private retainedFile: File | null = null;
  private editorFile: File | null = null;

  get draftSession() {
    return editingDraftFor(this.renderRoot.querySelector('source-editor, table-editor, image-editor, audio-editor, pdf-viewer'));
  }

  get currentFile() { return this.retainedFile ?? this.previewFile ?? this.file; }
  get readyForSnapshot() { return this.viewerLoaded; }
  get hostEditEnabled() {
    return !!this.editingConfiguration?.enabled && !!this.editingConfiguration.hostEdits
      && this.editingFeatures.some(feature => feature !== 'extract');
  }

  private supportsSourceEditing() {
    return ['flow', 'code', 'tree', 'markdown', 'naodoc', 'mermaid', 'graphviz', 'plantuml',
      'vega', 'geojson', 'drawio', 'excalidraw', 'tiledmap', 'config', 'subtitle',
      'ical', 'log', 'diff', 'url', 'clipboard', 'notebook', 'mbox', 'rtf', 'wasm'].includes(this.viewerType)
      || (this.viewerType === 'email' && ['eml', 'mht', 'mhtml'].includes(this.file?.name.split('.').pop()?.toLowerCase() ?? ''))
      || (this.viewerType === 'three' && ['obj', 'mtl', 'gltf'].includes(this.file?.name.split('.').pop()?.toLowerCase() ?? ''))
      || (this.viewerType === 'image' && this.file?.name.toLowerCase().endsWith('.svg'));
  }

  private supportsTableEditing() {
    return ['csv', 'sqlite', 'hex', 'binary'].includes(this.viewerType)
      || (this.viewerType === 'excel' && /\.(xlsx|csv)$/i.test(this.file?.name ?? ''));
  }

  private supportsRasterEditing() {
    return this.viewerType === 'image' && !this.supportsSourceEditing()
      && (/\.(png|jpe?g)$/i.test(this.file?.name ?? '') || ['image/png', 'image/jpeg'].includes(this.file?.type ?? ''));
  }

  private supportsAudioEditing() {
    return this.viewerType === 'audio' && (/\.wav$/i.test(this.file?.name ?? '')
      || ['audio/wav', 'audio/x-wav', 'audio/wave'].includes(this.file?.type ?? ''));
  }

  private supportedEditingFeatures(): EditingFeature[] {
    if (this.viewerType === 'pdf') return ['annotation', 'form', 'extract', 'stamp'];
    if (this.supportsRasterEditing()) return ['rotate', 'flip', 'resize', 'crop'];
    if (this.supportsAudioEditing()) return ['trim'];
    if (this.supportsTableEditing()) return [['hex', 'binary'].includes(this.viewerType) ? 'bytes' : 'cells'];
    if (!this.supportsSourceEditing()) return [];
    return ['source', ...(supportsJsonEditing(this.viewerType, this.file) ? ['json' as const] : []),
      ...(this.viewerType === 'notebook' ? ['notebook' as const] : []),
      ...(this.viewerType === 'flow' ? ['flow-visual' as const] : [])];
  }

  private get editingFeatures() {
    if (this.embeddedChild) return [];
    return allowedEditingFeatures(this.viewerType, this.supportedEditingFeatures(), this.editingConfiguration);
  }

  private get fileSaver(): SaveFileHandler | null {
    if (this.embeddedChild) return () => Promise.reject(new Error('Embedded nested files are read-only. Open the file directly to save it.'));
    const { saveFile, file } = this;
    const viewer = this.viewerType;
    return saveFile && file ? edited => saveFile(edited, file, viewer) : null;
  }

  private publishEditingCapabilities(changes: Map<string, unknown>) {
    if (this.file && this.viewerLoaded && ['file', 'viewerType', 'viewerLoaded', 'editingConfiguration'].some(key => changes.has(key))) {
      this.dispatchEvent(new CustomEvent('editing-capabilities', { bubbles: true, composed: true,
        detail: { file: this.file, viewer: this.viewerType, supported: this.supportedEditingFeatures(), enabled: this.editingFeatures } }));
    }
  }

  connectedCallback() {
    super.connectedCallback();
    this.addEventListener('viewer-selected', this.handleViewerSelected as EventListener);
    this.addEventListener('editing-file-saved', this.handleSavedFile as EventListener);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.removeEventListener('viewer-selected', this.handleViewerSelected as EventListener);
    this.removeEventListener('editing-file-saved', this.handleSavedFile as EventListener);
  }

  private handleSavedFile = (event: CustomEvent<File>) => {
    event.stopPropagation();
    this.retainedFile = event.detail;
  };

  private handleViewerSelected = (e: CustomEvent<{ viewerId: string; viewer: string; lazyLoad: boolean }>) => {
    e.stopPropagation();
    const { viewerId, viewer, lazyLoad } = e.detail;
    this.viewerType = viewerId;
    this.viewerLoaded = false;

    if (lazyLoad) {
      const viewerLoader = VIEWER_LOADERS[viewer];
      if (viewerLoader) {
        this.loadViewer(viewerLoader);
      } else {
        console.error(`No viewer loader found for: ${viewer}`);
        this.viewerType = 'default';
        this.viewerLoaded = true;
      }
    } else {
      if (this.supportsTableEditing()) void this.loadViewer(() => import('./table-editor'));
      else if (this.supportsRasterEditing()) void this.loadViewer(() => import('./image-editor'));
      else if (this.supportsAudioEditing()) void this.loadViewer(() => import('./audio-editor'));
      else if (this.supportsSourceEditing()) void this.loadViewer(() => import('./source-editor'));
      else this.viewerLoaded = true;
    }
  };

  willUpdate(changedProperties: Map<string, unknown>) {
    if (changedProperties.has('file')) {
      // Reset viewer state when file changes
      this.viewerLoaded = false;
      this.viewerType = 'default';
      this.previewFile = null;
      this.retainedFile = null;
      this.editorFile = this.file;
      
      if (this.file) {
        void this.determineViewer();
      }
    } else if (!this.draftSession) {
      this.editorFile = this.currentFile;
    }
  }

  updated(changedProperties: Map<string, unknown>) {
    this.publishEditingCapabilities(changedProperties);
    if (changedProperties.has('viewerType')) {
      const fillViewport = this.viewerType === 'pdf';
      this.toggleAttribute('fill-viewport', fillViewport);
      this.dispatchEvent(new CustomEvent('viewer-layout-change', {
        detail: { fillViewport },
        bubbles: true,
        composed: true,
      }));
    }
    if (changedProperties.has('file') && this.file) {
      document.title = this.file.name;
    }
  }

  private async determineViewer() {
    if (!this.file) {
      this.viewerType = 'default';
      return;
    }

    const file = this.file;

    // Try to match by file extension first (more reliable for some file types like RTF)
    const fileName = file.name;
    const lastDot = fileName.lastIndexOf('.');
    const extension = lastDot >= 0 ? fileName.substring(lastDot + 1) : '';
    
    // Also try compound extension (e.g. "vg.json", "drawio.xml")
    const secondLastDot = lastDot > 0 ? fileName.lastIndexOf('.', lastDot - 1) : -1;
    const compoundExtension = secondLastDot >= 0 ? fileName.substring(secondLastDot + 1) : '';
    
    let supportedType = getFileTypeByExtension(compoundExtension) || getFileTypeByExtension(extension);
    
    // If no match by extension, try MIME type
    if (!supportedType) {
      const fileType = mimeType(file);
      if (fileType) {
        supportedType = getFileTypeByMime(fileType);
      }
    }

    // Browsers often leave File.type empty for extensionless uploads.
    if (!supportedType) {
      const detectedType = await detectMimeType(file);
      if (this.file !== file) return;
      if (detectedType) {
        supportedType = getFileTypeByMime(detectedType);
      }
    }

    if (supportedType) {
      // Map supported type id to viewer type
      this.viewerType = supportedType.id;
      
      if (supportedType.lazyLoad) {
        const viewerLoader = VIEWER_LOADERS[supportedType.viewer];
        if (viewerLoader) {
          this.loadViewer(viewerLoader);
        } else {
          console.error(`No viewer loader found for: ${supportedType.viewer}`);
          this.viewerType = 'default';
          this.viewerLoaded = true;
        }
      } else {
        if (this.supportsTableEditing()) void this.loadViewer(() => import('./table-editor'));
        else if (this.supportsRasterEditing()) void this.loadViewer(() => import('./image-editor'));
        else if (this.supportsAudioEditing()) void this.loadViewer(() => import('./audio-editor'));
        else if (this.supportsSourceEditing()) void this.loadViewer(() => import('./source-editor'));
        else this.viewerLoaded = true;
      }
    } else {
      // Check for unsupported video/audio types - use ffmpeg
      const fileType = mimeType(file) || await detectMimeType(file);
      if (this.file !== file) return;
      if (fileType?.startsWith('video/') || fileType?.startsWith('audio/')) {
        this.viewerType = 'ffmpeg';
        this.loadViewer(VIEWER_LOADERS['ffmpeg-viewer']);
      } else {
        this.viewerType = 'default';
        this.viewerLoaded = true;
      }
    }
  }

  private async loadViewer(loader: () => Promise<unknown>) {
    const file = this.file;
    const viewerType = this.viewerType;
    try {
      await loader();
      if (this.file !== file || this.viewerType !== viewerType) return;
      if (this.supportsSourceEditing()) await import('./source-editor');
      if (this.supportsTableEditing()) await import('./table-editor');
      if (this.supportsRasterEditing()) await import('./image-editor');
      if (this.supportsAudioEditing()) await import('./audio-editor');
      if (this.file !== file || this.viewerType !== viewerType) return;
      this.viewerLoaded = true;
    } catch (e) {
      if (this.file !== file || this.viewerType !== viewerType) return;
      console.error('Failed to load viewer:', e);
      this.viewerType = 'default';
      this.viewerLoaded = true;
    }
  }

  private getThreeFormat(): SupportedFormat {
    if (!this.file) return 'gltf';
    const extension = this.file.name.split('.').pop()?.toLowerCase();
    switch (extension) {
      case 'glb':
      case 'gltf': return 'gltf';
      case 'stl':
      case 'obj':
      case '3mf':
      case 'fbx':
      case 'blend':
      case 'mtl': return extension;
    }
    const fileType = mimeType(this.file);
    switch (fileType) {
      case 'model/stl': return 'stl';
      case 'model/gltf-binary':
      case 'model/gltf+json': return 'gltf';
      case 'model/obj': return 'obj';
      case 'model/3mf': return '3mf';
      case 'application/x-blender': return 'blend';
      case 'application/x-fbx':
      case 'model/fbx': return 'fbx';
      case 'model/mtl': return 'mtl';
      default: return 'gltf';
    }
  }

  render() {
    if (!this.file) {
      return html`<div>No file selected</div>`;
    }

    if (!this.viewerLoaded) {
      return html`<loading-spinner></loading-spinner>`;
    }

    if (!this.editingFeatures.length) return this.renderViewer(this.currentFile ?? this.file);
    if (this.supportsTableEditing()) return html`
      <table-editor .file=${this.editorFile} .format=${this.viewerType}
        .editingFeatures=${this.editingFeatures} .saveFile=${this.fileSaver}
        @source-preview=${(event: CustomEvent<{ file: File }>) => { event.stopPropagation(); this.retainedFile = this.previewFile = event.detail.file; }}>
        ${this.renderViewer(this.previewFile ?? this.file)}
      </table-editor>
    `;
    if (this.supportsRasterEditing()) return html`
      <image-editor .file=${this.editorFile}
        .editingFeatures=${this.editingFeatures} .saveFile=${this.fileSaver}
        @source-preview=${(event: CustomEvent<File>) => { event.stopPropagation(); this.retainedFile = this.previewFile = event.detail; }}>
        ${this.renderViewer(this.previewFile ?? this.file)}
      </image-editor>
    `;
    if (this.supportsAudioEditing()) return html`
      <audio-editor .file=${this.editorFile}
        .editingFeatures=${this.editingFeatures} .saveFile=${this.fileSaver}
        @source-preview=${(event: CustomEvent<File>) => { event.stopPropagation(); this.retainedFile = this.previewFile = event.detail; }}>
        ${this.renderViewer(this.previewFile ?? this.file)}
      </audio-editor>
    `;
    if (this.supportsSourceEditing()) return html`
      <source-editor .file=${this.editorFile} .format=${this.viewerType} .darkMode=${this.darkMode}
        .editingFeatures=${this.editingFeatures} .saveFile=${this.fileSaver}
        @source-preview=${(event: CustomEvent<File>) => {
          event.stopPropagation();
          this.retainedFile = this.previewFile = event.detail;
        }}>
        ${this.renderViewer(this.previewFile ?? this.file)}
      </source-editor>
    `;
    return this.renderViewer(this.file);
  }

  private renderViewer(file: File) {
    switch (this.viewerType) {
      case 'flow':
        return html`<flow-viewer .file=${file} .darkMode=${this.darkMode}></flow-viewer>`;
      case 'pdf':
        return html`<pdf-viewer .file=${file} .editingFeatures=${this.editingFeatures} .saveFile=${this.fileSaver}></pdf-viewer>`;
      case 'word':
        return html`<word-viewer .file=${file}></word-viewer>`;
      case 'naodoc':
        return html`<naodoc-viewer .file=${file}></naodoc-viewer>`;
      case 'excel':
        return html`<excel-viewer .file=${file}></excel-viewer>`;
      case 'powerpoint':
        return html`<powerpoint-viewer .file=${file}></powerpoint-viewer>`;
      case 'rtf':
        return html`<rtf-viewer .file=${file}></rtf-viewer>`;
      case 'opendocument':
        return html`<opendocument-viewer .file=${file}></opendocument-viewer>`;
      case 'iwork':
        return html`<iwork-viewer .file=${file}></iwork-viewer>`;
      case 'epub':
        return html`<epub-viewer .file=${file}></epub-viewer>`;
      case 'mobi':
        return html`<mobi-viewer .file=${file}></mobi-viewer>`;
      case 'archive':
        return html`<archive-viewer .file=${file} .embedded=${this.embeddedChild || this.editingConfiguration !== null}></archive-viewer>`;
      case 'three':
        return html`<three-viewer .file=${file} .format=${this.getThreeFormat()}></three-viewer>`;
      case 'tab':
        return html`<tab-viewer .file=${file} .darkMode=${this.darkMode}></tab-viewer>`;
      case 'torrent':
        return html`<torrent-viewer .file=${file}></torrent-viewer>`;
      case 'video':
        return html`<video-viewer .file=${file}></video-viewer>`;
      case 'audio':
        return html`<audio-viewer .file=${file}></audio-viewer>`;
      case 'image':
        return html`<image-viewer .file=${file}></image-viewer>`;
      case 'psd':
        return html`<psd-viewer .file=${file}></psd-viewer>`;
      case 'dicom':
        return html`<dicom-viewer .file=${file}></dicom-viewer>`;
      case 'csv':
        return html`<csv-viewer .file=${file}></csv-viewer>`;
      case 'sqlite':
        return html`<sqlite-viewer .file=${file}></sqlite-viewer>`;
      case 'parquet':
        return html`<parquet-viewer .file=${file}></parquet-viewer>`;
      case 'notebook':
        return html`<notebook-viewer .file=${file}></notebook-viewer>`;
      case 'email':
        return html`<email-viewer .file=${file}></email-viewer>`;
      case 'mbox':
        return html`<mbox-viewer .file=${file}></mbox-viewer>`;
      case 'wasm':
        return html`<wasm-viewer .file=${file}></wasm-viewer>`;
      case 'ffmpeg':
        return html`<ffmpeg-viewer .file=${file}></ffmpeg-viewer>`;
      case 'code':
        return html`<code-viewer .file=${file}></code-viewer>`;
      case 'markdown':
        return html`<markdown-viewer .file=${file}></markdown-viewer>`;
      case 'font':
        return html`<font-viewer .file=${file}></font-viewer>`;
      case 'subtitle':
        return html`<subtitle-viewer .file=${file}></subtitle-viewer>`;
      case 'ical':
        return html`<ical-viewer .file=${file}></ical-viewer>`;
      case 'comic':
        return html`<comic-viewer .file=${file}></comic-viewer>`;
      case 'tree':
        return html`<tree-viewer .file=${file}></tree-viewer>`;
      case 'log':
        return html`<log-viewer .file=${file}></log-viewer>`;
      case 'config':
        return html`<config-viewer .file=${file}></config-viewer>`;
      case 'hex':
        return html`<hex-viewer .file=${file}></hex-viewer>`;
      case 'binary':
        return html`<binary-viewer .file=${file}></binary-viewer>`;
      case 'diff':
        return html`<diff-viewer .file=${file}></diff-viewer>`;
      case 'certificate':
        return html`<certificate-viewer .file=${file}></certificate-viewer>`;
      case 'fiddler':
        return html`<fiddler-viewer .file=${file}></fiddler-viewer>`;
      case 'clipboard':
        return html`<clipboard-viewer .file=${file} .embedded=${this.embeddedChild || this.editingConfiguration !== null}></clipboard-viewer>`;
      case 'url':
        return html`<url-viewer .file=${file}></url-viewer>`;
      case 'mermaid':
        return html`<mermaid-viewer .file=${file}></mermaid-viewer>`;
      case 'graphviz':
        return html`<graphviz-viewer .file=${file}></graphviz-viewer>`;
      case 'vega':
        return html`<vega-viewer .file=${file}></vega-viewer>`;
      case 'drawio':
        return html`<drawio-viewer .file=${file}></drawio-viewer>`;
      case 'excalidraw':
        return html`<excalidraw-viewer .file=${file}></excalidraw-viewer>`;
      case 'tiledmap':
        return html`<tiledmap-viewer .file=${file}></tiledmap-viewer>`;
      case 'geojson':
        return html`<geojson-viewer .file=${file}></geojson-viewer>`;
      case 'plantuml':
        return html`<plantuml-viewer .file=${file}></plantuml-viewer>`;
      default:
        return html`<default-viewer .file=${file}></default-viewer>`;
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'file-viewer': FileViewer;
  }
}
