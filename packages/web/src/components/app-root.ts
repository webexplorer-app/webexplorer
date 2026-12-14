import { html, css } from 'lit';
import { StyledLitElement } from './styled-element';
import { customElement, state } from 'lit/decorators.js';
import { keyed } from 'lit/directives/keyed.js';
import { negotiateLanguages } from '@fluent/langneg';
import Cookie from 'js-cookie';
import { 
  initLocalization, 
  type Locale, 
  locales, 
  t,
} from '../common/Localization';
import {
  EMBED_PROTOCOL,
  EMBED_PROTOCOL_VERSION,
  EMBED_SAVE_TIMEOUT_MS,
  MAX_EMBED_FILE_SIZE,
  EmbedRequestError,
  messageTypeFromMessage,
  parseEmbedConfigureRequest,
  parseEmbedOpenFileRequest,
  parseEmbedSaveResult,
  parseEmbedGetFileRequest,
  parseEmbedUpdateFileRequest,
  requestIdFromMessage,
} from '../common/embed-protocol';
import { EDITING_FEATURES_BY_VIEWER, type EmbedEditingConfiguration, type EditingFeature } from '../common/editing-features';
import type { EmbedSaveFileHandler } from '../common/editing';
import {
  EMBED_STYLE_PARAMETERS,
  THEME_MODES,
  applyEmbedAppearance,
  applyEmbedStyles,
  applyTheme,
  getPreferredThemeMode,
} from '../common/theme';

const localeCookieName = 'Locale';

function isEmbedPage(): boolean {
  return window.parent !== window && new URLSearchParams(window.location.search).get('embed') === '1';
}

@customElement('app-root')
export class AppRoot extends StyledLitElement {
  static styles = css`
    :host {
      display: block;
      min-height: 100vh;
    }
    .embed-status {
      display: grid;
      min-height: 100vh;
      place-items: center;
      padding: 1rem;
      box-sizing: border-box;
      color: var(--text-secondary, #666);
      text-align: center;
    }
    .embed-error { color: var(--error, #dc2626); }
  `;

  @state()
  private currentRoute: 'home' | 'viewer' = 'home';

  @state()
  private selectedFile: File | null = null;

  @state()
  private darkMode = false;

  @state()
  private embedMode = false;

  @state()
  private embedError: string | null = null;

  private embedParentOrigin: string | null = null;
  @state() private editingConfiguration: EmbedEditingConfiguration = { enabled: false };
  private fileRequestId: string | null = null;
  private fileRevision = 0;
  private synchronizing = false;
  @state() private fileGeneration = 0;
  private pendingSave: {
    requestId: string; fileRequestId: string; originalFile: File;
    resolve: () => void; reject: (error: Error) => void; timer: number;
  } | null = null;

  constructor() {
    super();
    this.initLocale();
    this.handlePopState = this.handlePopState.bind(this);
    this.handleThemeChanged = this.handleThemeChanged.bind(this);
    this.handleEmbedMessage = this.handleEmbedMessage.bind(this);
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener('popstate', this.handlePopState);
    window.addEventListener('locale-changed', this.handleLocaleChanged.bind(this));
    window.addEventListener('theme-changed', this.handleThemeChanged);
    this.configureEmbedMode();
    if (!this.embedMode) applyTheme(getPreferredThemeMode());
    this.darkMode = document.body.classList.contains('dark-mode');
    this.updateRouteFromPath();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener('popstate', this.handlePopState);
    window.removeEventListener('theme-changed', this.handleThemeChanged);
    window.removeEventListener('message', this.handleEmbedMessage);
    this.finishSave(new Error('The embedded viewer disconnected before the host acknowledged saving.'));
  }

  private initLocale() {
    const requestedLocale = isEmbedPage()
      ? new URLSearchParams(window.location.search).get('lang') as Locale | null
      : null;
    const savedLocale = Cookie.get(localeCookieName) as Locale;
    let locale: Locale;
    if (requestedLocale && locales.includes(requestedLocale)) {
      locale = requestedLocale;
    } else if (savedLocale && locales.includes(savedLocale)) {
      locale = savedLocale;
    } else {
      const negotiated = negotiateLanguages(
        navigator.languages,
        locales,
        { defaultLocale: 'en-US' }
      ) as Locale[];
      locale = negotiated[0] || 'en-US';
    }
    initLocalization(locale);
    document.documentElement.lang = locale;
  }

  private handleLocaleChanged(e: Event) {
    const customEvent = e as CustomEvent<{ locale: Locale }>;
    Cookie.set(localeCookieName, customEvent.detail.locale);
  }

  private handlePopState() {
    if (window.location.pathname !== '/viewer' && !this.confirmLeaveEditing()) {
      window.history.pushState({}, '', `/viewer${this.embedMode ? window.location.search : ''}`);
      return;
    }
    this.updateRouteFromPath();
  }

  private confirmLeaveEditing() {
    return document.dispatchEvent(new Event('editing-leave-request', { cancelable: true }));
  }

  private handleThemeChanged(e: Event) {
    const customEvent = e as CustomEvent<{ dark: boolean }>;
    this.darkMode = customEvent.detail.dark;
  }

  private updateRouteFromPath() {
    const path = window.location.pathname;
    if (path === '/viewer' && this.selectedFile) {
      this.currentRoute = 'viewer';
    } else {
      this.currentRoute = 'home';
    }
  }

  private configureEmbedMode() {
    const params = new URLSearchParams(window.location.search);
    if (!isEmbedPage()) return;

    this.embedMode = true;
    const configuredOrigin = params.get('parentOrigin');
    try {
      if (!configuredOrigin) throw new Error('The parentOrigin query parameter is required');
      const url = new URL(configuredOrigin);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('The parent origin must use HTTP or HTTPS');
      this.configureEmbedAppearance(params);
      this.embedParentOrigin = url.origin;
      window.addEventListener('message', this.handleEmbedMessage);
      queueMicrotask(() => this.postEmbedMessage({
        type: 'ready',
        capabilities: {
          languages: locales,
          themes: THEME_MODES,
          styles: EMBED_STYLE_PARAMETERS,
          editing: { defaultEnabled: false, viewers: EDITING_FEATURES_BY_VIEWER },
          saving: { mode: 'host', timeoutMs: EMBED_SAVE_TIMEOUT_MS },
          synchronization: { notifications: 'file-changed', snapshot: 'get-file', update: 'update-file', revisionChecked: true },
        },
      }));
    } catch (error) {
      this.embedError = error instanceof Error ? error.message : 'Invalid parent origin';
    }
  }

  private configureEmbedAppearance(params: URLSearchParams) {
    this.darkMode = applyEmbedAppearance(params);
  }

  private postEmbedMessage(message: Record<string, unknown>) {
    if (!this.embedParentOrigin) return;
    window.parent.postMessage({ protocol: EMBED_PROTOCOL, version: EMBED_PROTOCOL_VERSION, ...message }, this.embedParentOrigin);
  }

  private async handleEmbedMessage(event: MessageEvent) {
    if (!this.embedParentOrigin || event.source !== window.parent || event.origin !== this.embedParentOrigin) return;

    const messageType = messageTypeFromMessage(event.data);
    try {
      if (messageType === 'configure') {
        const { requestId, styles, editing } = parseEmbedConfigureRequest(event.data);
        if (editing && (this.synchronizing || this.pendingSave || !document.dispatchEvent(new Event('editing-state-request', { cancelable: true })))) {
          throw new EmbedRequestError('editing-busy', 'Finish or discard the current edits before changing editing permissions.');
        }
        applyEmbedStyles(styles);
        if (editing) this.editingConfiguration = editing;
        this.postEmbedMessage({ type: 'configure-result', requestId, ok: true, editing: this.editingConfiguration });
        return;
      }
      if (messageType === 'save-result') {
        const result = parseEmbedSaveResult(event.data);
        const pending = this.pendingSave;
        if (pending && result.requestId === pending.requestId && result.fileRequestId === pending.fileRequestId
          && this.fileRequestId === pending.fileRequestId && this.selectedFile === pending.originalFile) {
          this.finishSave(result.ok ? undefined : new Error(result.message));
        }
        return;
      }
      if (messageType === 'get-file') {
        const request = parseEmbedGetFileRequest(event.data);
        const viewer = await this.currentEmbeddedViewer(request.fileRequestId);
        const session = viewer.draftSession;
        const state = session?.refresh();
        if (this.synchronizing || this.pendingSave || state?.busy) {
          throw new EmbedRequestError('editing-busy', 'Wait for the current editing or synchronization operation to finish.');
        }
        const revision = this.fileRevision;
        const original = this.selectedFile;
        this.synchronizing = true;
        try {
          let file: File;
          try {
            const snapshot = session ? await session.snapshot() : viewer.currentFile;
            if (!snapshot) throw new Error('No current file is available.');
            file = snapshot;
          } catch (error) {
            throw new EmbedRequestError('snapshot-failed', error instanceof Error ? error.message : 'Could not serialize the draft.');
          }
          session?.refresh();
          if (original !== this.selectedFile || revision !== this.fileRevision || session?.refresh().busy) {
            throw new EmbedRequestError('revision-conflict', 'The draft changed while creating the snapshot. Request a fresh snapshot.');
          }
          if (file.size > MAX_EMBED_FILE_SIZE) throw new EmbedRequestError('file-too-large', 'The snapshot exceeds the embed file size limit.');
          this.postEmbedMessage({ type: 'get-file-result', requestId: request.requestId, fileRequestId: this.fileRequestId,
            ok: true, revision, dirty: state?.dirty ?? false, file });
        } finally { this.synchronizing = false; }
        return;
      }
      if (messageType === 'update-file') {
        const request = parseEmbedUpdateFileRequest(event.data);
        const viewer = await this.currentEmbeddedViewer(request.fileRequestId);
        const state = viewer.draftSession?.refresh();
        if (this.synchronizing || this.pendingSave || state?.busy) {
          throw new EmbedRequestError('editing-busy', 'Wait for the current editing or synchronization operation to finish.');
        }
        if (request.baseRevision !== this.fileRevision) {
          throw new EmbedRequestError('revision-conflict', 'The draft has changed. Request the current file before applying host edits.');
        }
        this.selectedFile = request.file;
        this.fileRevision++;
        this.fileGeneration++;
        this.postEmbedMessage({ type: 'update-file-result', requestId: request.requestId, fileRequestId: this.fileRequestId,
          ok: true, revision: this.fileRevision, dirty: false,
          file: { name: request.file.name, size: request.file.size, type: request.file.type } });
        this.postFileChanged(false);
        return;
      }
      const { requestId, file } = parseEmbedOpenFileRequest(event.data);
      if (this.synchronizing || this.pendingSave) throw new EmbedRequestError('editing-busy', 'Wait for the pending save or synchronization before opening another file.');
      if (!this.openFile(file)) {
        throw new EmbedRequestError('invalid-request', t('editing-replacement-cancelled', 'File replacement cancelled because changes were not discarded.'));
      }
      this.fileRequestId = requestId;
      this.fileRevision = 0;
      this.postEmbedMessage({
        type: 'open-file-result',
        requestId,
        ok: true,
        revision: this.fileRevision,
        fileRequestId: requestId,
        file: { name: file.name, size: file.size, type: file.type },
      });
    } catch (error) {
      const embedError = error instanceof EmbedRequestError
        ? error
        : new EmbedRequestError('invalid-request', 'Could not process the message');
      this.postEmbedMessage({
        type: messageType === 'configure' ? 'configure-result' : messageType === 'save-result' ? 'save-result-rejected'
          : messageType === 'get-file' ? 'get-file-result' : messageType === 'update-file' ? 'update-file-result' : 'open-file-result',
        requestId: requestIdFromMessage(event.data),
        ok: false,
        ...(['get-file', 'update-file'].includes(messageType) ? { fileRequestId: this.fileRequestId, revision: this.fileRevision } : {}),
        error: { code: embedError.code, message: embedError.message },
      });
    }
  }

  private async currentEmbeddedViewer(fileRequestId: string) {
    await this.updateComplete;
    const page = this.renderRoot.querySelector('viewer-page');
    await page?.updateComplete;
    const viewer = page?.shadowRoot?.querySelector('file-viewer');
    await viewer?.updateComplete;
    if (!this.selectedFile || !this.fileRequestId) throw new EmbedRequestError('no-file', 'No file is open.');
    if (fileRequestId !== this.fileRequestId) throw new EmbedRequestError('revision-conflict', 'The requested file is no longer open.');
    if (!viewer || viewer.file !== this.selectedFile || !viewer.readyForSnapshot) {
      throw new EmbedRequestError('editing-busy', 'The file viewer is initializing. Retry after editing-capabilities.');
    }
    return viewer;
  }

  private postFileChanged(dirty: boolean) {
    this.postEmbedMessage({ type: 'file-changed', fileRequestId: this.fileRequestId, revision: this.fileRevision, dirty });
  }

  private handleDraftChange = (event: CustomEvent<{ file: File }>) => {
    event.stopPropagation();
    const viewer = this.renderRoot.querySelector('viewer-page')?.shadowRoot?.querySelector('file-viewer');
    if (!this.embedMode || !this.fileRequestId || event.detail.file !== viewer?.draftSession?.refresh().file) return;
    this.fileRevision++;
    this.postFileChanged(viewer?.draftSession?.refresh().dirty ?? false);
  };

  private finishSave(error?: Error) {
    const pending = this.pendingSave;
    if (!pending) return;
    this.pendingSave = null;
    window.clearTimeout(pending.timer);
    if (error) pending.reject(error);
    else pending.resolve();
  }

  private saveEditedFile: EmbedSaveFileHandler = (file, originalFile, viewer) => {
    if (!this.embedMode || !this.embedParentOrigin || !this.isConnected || originalFile !== this.selectedFile || !this.fileRequestId) {
      return Promise.reject(new Error('The file is no longer open in the embedded viewer.'));
    }
    if (this.synchronizing || this.pendingSave) return Promise.reject(new Error('Another save or synchronization is in progress.'));
    if (file.size > MAX_EMBED_FILE_SIZE) return Promise.reject(new Error('The edited file exceeds the embed file size limit.'));
    const requestId = crypto.randomUUID();
    const fileRequestId = this.fileRequestId;
    return new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.finishSave(new Error('The host did not acknowledge saving within 60 seconds. Your edits have been retained.'));
      }, EMBED_SAVE_TIMEOUT_MS);
      this.pendingSave = { requestId, fileRequestId, originalFile, resolve, reject, timer };
      try {
        const session = this.renderRoot.querySelector('viewer-page')?.shadowRoot?.querySelector('file-viewer')?.draftSession;
        session?.refresh();
        this.postEmbedMessage({ type: 'save-request', requestId, fileRequestId, viewer, file, revision: this.fileRevision });
      } catch (error) {
        this.finishSave(error instanceof Error ? error : new Error('Could not send the edited file to the host.'));
      }
    });
  };

  private handleEditingCapabilities = (event: CustomEvent<{
    file: File; viewer: string; supported: readonly EditingFeature[]; enabled: readonly EditingFeature[];
  }>) => {
    event.stopPropagation();
    if (this.embedMode && this.fileRequestId && event.detail.file === this.selectedFile) {
      this.postEmbedMessage({ type: 'editing-capabilities', fileRequestId: this.fileRequestId,
        viewer: event.detail.viewer, supported: event.detail.supported, enabled: event.detail.enabled, revision: this.fileRevision });
    }
  };

  public navigate(route: 'home' | 'viewer') {
    this.currentRoute = route;
    const path = route === 'viewer' ? '/viewer' : '/';
    window.history.pushState({}, '', `${path}${this.embedMode ? window.location.search : ''}`);
  }

  private handleFileSelected(e: CustomEvent<File>) {
    this.openFile(e.detail);
  }

  private openFile(file: File) {
    if (this.selectedFile && !this.confirmLeaveEditing()) return false;
    this.selectedFile = file;
    this.navigate('viewer');
    window.scrollTo(0, 0);
    return true;
  }

  private handleBackToHome() {
    if (!this.confirmLeaveEditing()) return;
    this.selectedFile = null;
    this.navigate('home');
    window.scrollTo(0, 0);
  }

  render() {
    if (this.currentRoute === 'viewer' && this.selectedFile) {
      return html`${keyed(this.fileGeneration, html`
        <viewer-page
          .file=${this.selectedFile}
          .darkMode=${this.darkMode}
          .embedMode=${this.embedMode}
          .editingConfiguration=${this.embedMode ? this.editingConfiguration : null}
          .saveFile=${this.embedMode ? this.saveEditedFile : null}
          @editing-capabilities=${this.handleEditingCapabilities}
          @editing-draft-change=${this.handleDraftChange}
          @back-to-home=${this.handleBackToHome}
        ></viewer-page>
      `)}`;
    }

    if (this.embedMode) {
      return html`<div class="embed-status ${this.embedError ? 'embed-error' : ''}">
        ${this.embedError || 'Waiting for a file from the host...'}
      </div>`;
    }

    return html`
      <home-page
        @file-selected=${this.handleFileSelected}
      ></home-page>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'app-root': AppRoot;
  }
}
