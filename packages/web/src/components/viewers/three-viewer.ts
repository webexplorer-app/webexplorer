import { html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import {
  AmbientLight, Box3, DirectionalLight, Group, LoadingManager, Material,
  Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, SphereGeometry,
  Texture, Vector3, WebGLRenderer, type Object3D,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LocalizedLitElement } from '../localized-element';
import { t } from '../../common/Localization';
import { loadBlend } from '../../common/blend-loader';
import { viewerToolbar, toolbarButton } from '../viewer-toolbar';

export type SupportedFormat = 'gltf' | '3mf' | 'stl' | 'obj' | 'fbx' | 'blend' | 'mtl';

function disposeModel(model: Object3D) {
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  model.traverse(object => {
    if (!(object instanceof Mesh)) return;
    object.geometry.dispose();
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      materials.add(material);
      for (const value of Object.values(material)) {
        if (value instanceof Texture) textures.add(value);
      }
    }
  });
  textures.forEach(texture => texture.dispose());
  materials.forEach(material => material.dispose());
}

@customElement('three-viewer')
export class ThreeViewer extends LocalizedLitElement {
  static styles = css`
    :host { display: block; min-width: 0; }
    .canvas-container { width: 100%; height: 70vh; min-height: 300px; }
    canvas { display: block; }
    .status, .error, .materials { padding: 0.75rem; }
    .error { color: var(--error, #dc2626); }
    .materials { display: flex; flex-wrap: wrap; gap: 1rem; margin: 0; list-style: none; }
    .swatch { display: inline-block; width: 1rem; height: 1rem; margin-inline-end: 0.5rem; border: 1px solid var(--border, #ddd); vertical-align: middle; }
    input[type="file"] { display: none; }
  `;

  @property({ attribute: false }) file: File | null = null;
  @property({ type: String }) format: SupportedFormat = 'gltf';
  @state() private loading = false;
  @state() private error: string | null = null;
  @state() private materialFile: File | null = null;
  @state() private materialNames: { name: string; color: string }[] = [];
  @state() private meshCount = 0;
  @state() private triangleCount = 0;

  private renderer: WebGLRenderer | null = null;
  private scene: Scene | null = null;
  private camera: PerspectiveCamera | null = null;
  private controls: OrbitControls | null = null;
  private model: Object3D | null = null;
  private animationId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private loadId = 0;
  private modelRadius = 1;
  private fittedAspect = 1;

  disconnectedCallback() {
    super.disconnectedCallback();
    this.loadId++;
    if (this.animationId !== null) cancelAnimationFrame(this.animationId);
    this.resizeObserver?.disconnect();
    this.controls?.dispose();
    if (this.model) disposeModel(this.model);
    this.renderer?.dispose();
    this.renderer?.domElement.remove();
    this.model = null;
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.controls = null;
  }

  firstUpdated() {
    try {
      this.initThree();
    } catch (error) {
      this.showError(error);
    }
  }

  updated(changed: Map<string, unknown>) {
    if (changed.has('file')) this.materialFile = null;
    if ((changed.has('file') || changed.has('format')) && this.file && this.renderer) {
      void this.loadModel();
    }
  }

  private showError(error: unknown) {
    console.error('Failed to load 3D model:', error);
    this.error = `${t('loading-failure', 'Loading Failure')}: ${error instanceof Error ? error.message : String(error)}`;
    this.loading = false;
  }

  private initThree() {
    const container = this.renderRoot.querySelector<HTMLDivElement>('.canvas-container');
    if (!container) throw new Error('3D canvas container is missing');
    const width = Math.max(1, container.clientWidth), height = Math.max(1, container.clientHeight);
    this.scene = new Scene();
    this.camera = new PerspectiveCamera(45, width / height, 0.01, 1000);
    this.renderer = new WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(width, height);
    this.renderer.setClearColor(0xf0f0f0);
    this.renderer.domElement.setAttribute('aria-label', t('threed-model-file', '3D Model File'));
    container.appendChild(this.renderer.domElement);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.scene.add(new AmbientLight(0xffffff, 1.5));
    const light = new DirectionalLight(0xffffff, 3);
    light.position.set(3, 5, 4);
    this.scene.add(light);
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.renderer || !this.camera || !container.clientWidth || !container.clientHeight) return;
      this.renderer.setSize(container.clientWidth, container.clientHeight);
      this.camera.aspect = container.clientWidth / container.clientHeight;
      this.camera.updateProjectionMatrix();
      if (this.model && this.camera.aspect < this.fittedAspect) this.fitModel();
    });
    this.resizeObserver.observe(container);
    const render = () => {
      if (!this.renderer || !this.scene || !this.camera) return;
      this.animationId = requestAnimationFrame(render);
      this.controls?.update();
      this.renderer.render(this.scene, this.camera);
    };
    render();
  }

  private fitModel() {
    if (!this.model || !this.camera || !this.controls) return;
    const bounds = new Box3().setFromObject(this.model);
    const size = bounds.getSize(new Vector3());
    const center = bounds.getCenter(new Vector3());
    this.modelRadius = Math.max(size.length() / 2, 0.001);
    const vertical = this.camera.fov * Math.PI / 360;
    const horizontal = Math.atan(Math.tan(vertical) * this.camera.aspect);
    const distance = this.modelRadius / Math.sin(Math.min(vertical, horizontal)) * 1.15;
    this.camera.position.copy(center).add(new Vector3(1, 0.65, 1).normalize().multiplyScalar(distance));
    this.camera.near = Math.max(this.modelRadius / 1000, 0.000001);
    this.camera.far = distance + this.modelRadius * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.minDistance = this.modelRadius / 100;
    this.controls.maxDistance = this.modelRadius * 100;
    this.controls.update();
    this.fittedAspect = this.camera.aspect;
  }

  private manager() {
    const manager = new LoadingManager();
    manager.setURLModifier(url => {
      if (url.startsWith('data:') || url.startsWith('blob:')) return url;
      throw new Error(`${t('model-external-resource', 'External model resources are not loaded automatically')}: ${url}`);
    });
    return manager;
  }

  private async parseModel(file: File, format: SupportedFormat, materialFile: File | null): Promise<Object3D> {
    const data = await file.arrayBuffer();
    const manager = this.manager();
    switch (format) {
      case 'blend': return loadBlend(data);
      case 'fbx': return new FBXLoader(manager).parse(data, '');
      case 'gltf': return (await new GLTFLoader(manager).parseAsync(data, '')).scene;
      case '3mf': return new ThreeMFLoader(manager).parse(data);
      case 'stl': return new Mesh(new STLLoader(manager).parse(data), new MeshStandardMaterial({ color: 0x9caec2 }));
      case 'obj': {
        const text = new TextDecoder().decode(data);
        const loader = new OBJLoader(manager);
        if (materialFile) {
          const materials = new MTLLoader(manager).parse(await materialFile.text(), '');
          if (!Object.keys(materials.materialsInfo).length) throw new Error(t('model-no-materials', 'No materials found in this MTL file'));
          loader.setMaterials(materials);
        }
        return loader.parse(text);
      }
      case 'mtl': {
        const materials = new MTLLoader(manager).parse(new TextDecoder().decode(data), '');
        const names = Object.keys(materials.materialsInfo);
        if (!names.length) throw new Error(t('model-no-materials', 'No materials found in this MTL file'));
        const group = new Group();
        const columns = Math.ceil(Math.sqrt(names.length));
        names.forEach((name, index) => {
          const sphere = new Mesh(new SphereGeometry(0.7, 32, 24), materials.create(name));
          sphere.name = name;
          sphere.position.set((index % columns) * 2, -Math.floor(index / columns) * 2, 0);
          group.add(sphere);
        });
        return group;
      }
    }
  }

  private async loadModel() {
    if (!this.file || !this.scene) return;
    const id = ++this.loadId;
    this.loading = true;
    this.error = null;
    this.meshCount = 0;
    this.triangleCount = 0;
    this.materialNames = [];
    if (this.model) {
      this.scene.remove(this.model);
      disposeModel(this.model);
      this.model = null;
    }
    let model: Object3D | null = null;
    try {
      model = await this.parseModel(this.file, this.format, this.materialFile);
      if (id !== this.loadId || !this.isConnected) {
        disposeModel(model);
        return;
      }
      const bounds = new Box3().setFromObject(model);
      if (bounds.isEmpty() || ![...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite)) {
        throw new Error(t('model-no-geometry', 'No renderable mesh geometry found'));
      }
      let meshes = 0, triangles = 0;
      const materials = new Map<string, string>();
      model.traverse(object => {
        if (!(object instanceof Mesh)) return;
        const positions = object.geometry.getAttribute('position');
        if (!positions?.count) return;
        meshes++;
        triangles += Math.floor((object.geometry.index?.count ?? positions.count) / 3);
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
          if ('color' in material && material.color?.isColor) materials.set(material.name, `#${material.color.getHexString()}`);
        }
      });
      if (!meshes || !triangles) throw new Error(t('model-no-geometry', 'No renderable mesh geometry found'));
      this.scene.add(model);
      this.model = model;
      this.meshCount = meshes;
      this.triangleCount = triangles;
      this.materialNames = Array.from(materials, ([name, color]) => ({ name, color }));
      this.fitModel();
      this.loading = false;
    } catch (error) {
      if (model) disposeModel(model);
      if (id === this.loadId && this.isConnected) this.showError(error);
    }
  }

  private handleMaterialFile = (event: Event) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    if (!/\.mtl$/i.test(file.name)) {
      this.showError(new Error(t('model-select-mtl', 'Choose an MTL material file')));
      return;
    }
    this.materialFile = file;
    void this.loadModel();
    input.value = '';
  };

  render() {
    return html`
      <div class="three-viewer">
        ${viewerToolbar({
          view: toolbarButton(t('model-fit', 'Fit model'), () => this.fitModel(), { disabled: this.loading || !this.meshCount }),
          tools: this.format === 'obj' ? html`
            ${toolbarButton(t('model-load-materials', 'Load materials (.mtl)'), () => this.renderRoot.querySelector<HTMLInputElement>('input[type="file"]')?.click())}
            ${this.materialFile ? toolbarButton(t('model-clear-materials', 'Clear materials'), () => {
              this.materialFile = null;
              void this.loadModel();
            }) : nothing}
          ` : nothing,
          info: html`${this.loading ? t('loading', 'Loading') : `${this.meshCount} ${t('model-meshes', 'meshes')} · ${this.triangleCount} ${t('model-triangles', 'triangles')}`}`,
        })}
        <input type="file" accept=".mtl" aria-label=${t('model-load-materials', 'Load materials (.mtl)')} @change=${this.handleMaterialFile}>
        ${this.format === 'obj' ? html`<div class="status">
          ${this.materialFile ? this.materialFile.name : t('model-material-hint', 'Optional: load a companion MTL file to apply its named materials.')}
        </div>` : nothing}
        ${this.loading ? html`<div class="status" role="status">${t('loading', 'Loading')}</div>` : nothing}
        ${this.error ? html`<div class="error" role="alert">${this.error}</div>` : nothing}
        <div class="canvas-container" aria-busy=${this.loading}></div>
        ${this.format === 'mtl' ? html`<ul class="materials" aria-label=${t('model-materials', 'Materials')}>
          ${this.materialNames.map(material => html`<li><span class="swatch" style=${`background-color: ${material.color}`}></span>${material.name}</li>`)}
        </ul>` : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'three-viewer': ThreeViewer;
  }
}
