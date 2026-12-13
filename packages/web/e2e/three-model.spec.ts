import { fileToolbar } from './editing-helpers';
import { test, expect, type Page, type Locator } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import type { Mesh, Object3D, PerspectiveCamera, WebGLRenderer } from 'three';
import { zipSync, strToU8 } from 'three/examples/jsm/libs/fflate.module.js';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
type ModelViewer = HTMLElement & {
  model: Object3D | null;
  renderer: WebGLRenderer | null;
  camera: PerspectiveCamera | null;
  loadModel: () => Promise<void>;
  file: File;
  format: string;
};

async function openModel(page: Page, file: string) {
  await page.goto('/');
  await page.locator('file-picker input[type="file"]').setInputFiles(path.join(fixtures, file));
  const viewer = page.locator('three-viewer');
  await expect(viewer.locator('canvas')).toBeVisible();
  await expect(fileToolbar(page).locator('.ui-toolbar-info')).toContainText(/[1-9]\d* meshes/);
  await expect(viewer.getByRole('alert')).toHaveCount(0);
  return viewer;
}

async function expectRendered(viewer: Locator) {
  const canvas = viewer.locator('canvas');
  const bounds = await canvas.boundingBox();
  expect(bounds!.width).toBeGreaterThan(200);
  expect(bounds!.height).toBeGreaterThanOrEqual(300);
  const png = await canvas.screenshot();
  const paintedFraction = await viewer.page().evaluate(async base64 => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let painted = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (Math.abs(pixels[i] - pixels[0]) + Math.abs(pixels[i + 1] - pixels[1]) + Math.abs(pixels[i + 2] - pixels[2]) > 25) painted++;
    }
    return painted / (canvas.width * canvas.height);
  }, png.toString('base64'));
  expect(paintedFraction).toBeGreaterThan(0.005);
  expect(paintedFraction).toBeLessThan(0.85);
}

test.describe('3D model formats', () => {
  const coordinates = new Float32Array([
    0, 0, 0, 0, 1, 0, 1, 0, 0,
    0, 0, 0, 1, 0, 0, 0, 0, 1,
    0, 0, 0, 0, 0, 1, 0, 1, 0,
    1, 0, 0, 0, 1, 0, 0, 0, 1,
  ]);
  const binary = Buffer.from(coordinates.buffer);
  const gltf = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: binary.length }],
    bufferViews: [{ buffer: 0, byteLength: binary.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 12, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [{ mesh: 0, translation: [10000, 0, 0], scale: [100, 100, 100] }],
    scenes: [{ nodes: [0] }], scene: 0,
  };
  const json = Buffer.from(JSON.stringify(gltf).padEnd(Math.ceil(JSON.stringify(gltf).length / 4) * 4, ' '));
  const glb = Buffer.alloc(12 + 8 + json.length + 8 + binary.length);
  glb.writeUInt32LE(0x46546c67, 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(json.length, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  json.copy(glb, 20);
  glb.writeUInt32LE(binary.length, 20 + json.length);
  glb.writeUInt32LE(0x004e4942, 24 + json.length);
  binary.copy(glb, 28 + json.length);
  const modelXml = `<?xml version="1.0"?>
    <model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
      <resources><object id="1" type="model"><mesh>
        <vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/><vertex x="0" y="0" z="1"/></vertices>
        <triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3"/></triangles>
      </mesh></object></resources><build><item objectid="1"/></build>
    </model>`;
  const threeMf = Buffer.from(zipSync({
    '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" Target="/3D/3dmodel.model"/></Relationships>'),
    '3D/3dmodel.model': strToU8(modelXml),
  }));
  const stl = `solid tetrahedron\n${Array.from({ length: 4 }, (_, face) => `facet normal 0 0 0\nouter loop\n${
    Array.from({ length: 3 }, (_, vertex) => `vertex ${Array.from(coordinates.subarray(face * 9 + vertex * 3, face * 9 + vertex * 3 + 3)).join(' ')}`).join('\n')
  }\nendloop\nendfacet`).join('\n')}\nendsolid tetrahedron`;

  for (const [name, content] of [
    ['existing.stl', Buffer.from(stl)],
    ['existing.gltf', Buffer.from(JSON.stringify({
      ...gltf, buffers: [{ byteLength: binary.length, uri: `data:application/octet-stream;base64,${binary.toString('base64')}` }],
    }))],
    ['existing.glb', glb],
    ['existing.3mf', threeMf],
  ] as const) {
    test(`preserves ${name} geometry and fits translated or differently scaled models`, async ({ page }) => {
      await page.goto('/');
      await page.locator('file-picker input[type="file"]').setInputFiles({
        name, mimeType: 'application/octet-stream', buffer: content,
      });
      const viewer = page.locator('three-viewer');
      await expect(fileToolbar(page).locator('.ui-toolbar-info')).toContainText('1 meshes · 4 triangles');
      await expect(viewer.getByRole('alert')).toHaveCount(0);
      await expectRendered(viewer);
    });
  }

  for (const [file, format, minimumTriangles] of [
    ['test.blend', 'blend', 1000],
    ['test.fbx', 'fbx', 1000],
    ['test.obj', 'obj', 1000],
    ['test.mtl', 'mtl', 1000],
  ] as const) {
    test(`renders supplied ${file} with visible framed geometry`, async ({ page }) => {
      const viewer = await openModel(page, file);
      await expect(viewer).toHaveJSProperty('format', format);
      const rendered = await viewer.evaluate(element => {
        const viewer = element as ModelViewer;
        viewer.renderer!.render(viewer.model!.parent as import('three').Scene, viewer.camera!);
        return viewer.renderer!.info.render.triangles;
      });
      expect(rendered).toBeGreaterThan(minimumTriangles);
      await expectRendered(viewer);

      await page.setViewportSize({ width: 375, height: 812 });
      await page.locator('file-viewer').first().getByRole('button', { name: 'Fit model', exact: true }).click();
      await expectRendered(viewer);
      const bounds = await viewer.locator('canvas').boundingBox();
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375);
    });
  }

  test('previews standalone MTL names and colors', async ({ page }) => {
    const viewer = await openModel(page, 'test.mtl');
    const materials = viewer.getByRole('list', { name: 'Materials', exact: true });
    await expect(materials.getByRole('listitem')).toHaveCount(6);
    await expect(materials).toContainText('Metal_Yellow');
    const yellow = materials.getByRole('listitem').filter({ hasText: 'Metal_Yellow' });
    await expect(yellow.locator('.swatch')).toHaveCSS('background-color', 'rgb(191, 68, 0)');
  });

  test('applies and clears the supplied companion MTL despite its renamed filename', async ({ page }) => {
    const viewer = await openModel(page, 'test.obj');
    const input = viewer.locator('input[type="file"]');
    await input.setInputFiles(path.join(fixtures, 'test.mtl'));
    await expect(viewer.locator('.status').first()).toContainText('test.mtl');
    await expect(fileToolbar(page).locator('.ui-toolbar-info')).toContainText(/[1-9]\d* meshes/);
    const colors = await viewer.evaluate(element => {
      const colors: Record<string, string> = {};
      (element as ModelViewer).model!.traverse(object => {
        if (!('isMesh' in object)) return;
        const mesh = object as Mesh;
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          if ('color' in material) colors[material.name] = (material as import('three').MeshPhongMaterial).color.getHexString();
        }
      });
      return colors;
    });
    expect(colors.Metal_Yellow).toBe('bf4400');
    expect(Object.keys(colors)).toContain('Glass');
    await expectRendered(viewer);
    await page.locator('file-viewer').first().getByRole('button', { name: 'Clear materials', exact: true }).click();
    await expect(page.locator('file-viewer').first().getByRole('button', { name: 'Clear materials', exact: true })).toHaveCount(0);
    await expect(viewer.locator('.status')).toContainText('Optional: load a companion MTL');
    await expect(fileToolbar(page).locator('.ui-toolbar-info')).toContainText(/[1-9]\d* meshes/);
    await expectRendered(viewer);
  });

  test('reads gzip-compressed Blender files and respects extension over generic MIME types', async ({ page }) => {
    await page.goto('/');
    await page.locator('file-picker input[type="file"]').setInputFiles({
      name: 'compressed.BLEND',
      mimeType: 'application/octet-stream',
      buffer: gzipSync(await readFile(path.join(fixtures, 'test.blend'))),
    });
    const viewer = page.locator('three-viewer');
    await expect(viewer).toHaveJSProperty('format', 'blend');
    await expect(fileToolbar(page).locator('.ui-toolbar-info')).toContainText(/[1-9]\d* meshes/);
    await expectRendered(viewer);
  });

  for (const [name, content, message] of [
    ['invalid.blend', 'not a Blender file', 'Invalid Blender file header'],
    ['future.blend', 'BLENDER-v500', 'supports Blender 2.80 through 3.6'],
    ['broken.blend', 'BLENDER-v306', 'Incomplete Blender file'],
    ['invalid.fbx', 'not an FBX file', ''],
    ['empty.obj', '# no geometry', 'No renderable mesh geometry'],
    ['empty.mtl', '# no materials', 'No materials found'],
  ]) {
    test(`reports ${name} instead of leaving a blank successful viewer`, async ({ page }) => {
      await page.goto('/');
      await page.locator('file-picker input[type="file"]').setInputFiles({
        name, mimeType: 'application/octet-stream', buffer: Buffer.from(content),
      });
      const viewer = page.locator('three-viewer');
      await expect(viewer.getByRole('alert')).toContainText('Loading Failure:');
      if (message) await expect(viewer.getByRole('alert')).toContainText(message);
      await expect(viewer.getByRole('status')).toHaveCount(0);
      await expect(page.locator('file-viewer').first().getByRole('button', { name: 'Fit model', exact: true })).toBeDisabled();
    });
  }

  test('reports invalid companion materials and can recover with a valid MTL', async ({ page }) => {
    const viewer = await openModel(page, 'test.obj');
    const input = viewer.locator('input[type="file"]');
    await input.setInputFiles({ name: 'empty.mtl', mimeType: 'text/plain', buffer: Buffer.from('# empty') });
    await expect(viewer.getByRole('alert')).toContainText('No materials found');
    await input.setInputFiles(path.join(fixtures, 'test.mtl'));
    await expect(viewer.getByRole('alert')).toHaveCount(0);
    await expect(fileToolbar(page).locator('.ui-toolbar-info')).toContainText(/[1-9]\d* meshes/);
    await expectRendered(viewer);
  });

  test('does not fetch external material textures', async ({ page }) => {
    const viewer = await openModel(page, 'test.obj');
    const requests: string[] = [];
    page.on('request', request => {
      if (request.url().includes('external-model-texture')) requests.push(request.url());
    });
    await viewer.locator('input[type="file"]').setInputFiles({
      name: 'external.mtl', mimeType: 'text/plain',
      buffer: Buffer.from('newmtl Metal_Yellow\nKd 1 1 0\nmap_Kd https://example.com/external-model-texture.png\n'),
    });
    await expect(viewer.getByRole('alert')).toContainText('External model resources are not loaded automatically');
    expect(requests).toEqual([]);
  });

  test('releases the previous model and ignores a stale asynchronous load', async ({ page }) => {
    const viewer = await openModel(page, 'test.obj');
    await viewer.evaluate(async element => {
      const viewer = element as ModelViewer;
      let disposed = 0;
      viewer.model!.traverse(object => {
        if ('isMesh' in object) (object as Mesh).geometry.addEventListener('dispose', () => disposed++);
      });
      let resolve!: (buffer: ArrayBuffer) => void;
      const delayed = new File([], 'delayed.obj');
      delayed.arrayBuffer = () => new Promise<ArrayBuffer>(done => { resolve = done; });
      viewer.file = delayed;
      await (element as import('lit').LitElement).updateComplete;
      viewer.file = new File(['# empty'], 'empty.obj');
      await (element as import('lit').LitElement).updateComplete;
      await viewer.loadModel();
      resolve(new TextEncoder().encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n').buffer);
      await new Promise<void>(done => requestAnimationFrame(() => done()));
      if (viewer.model) throw new Error('A stale model replaced the latest result');
      if (!disposed) throw new Error('Previous mesh geometry was not disposed');
    });
    await expect(viewer.getByRole('alert')).toContainText('No renderable mesh geometry');
    await expect(fileToolbar(page).locator('.ui-toolbar-info')).toContainText('0 meshes');
  });

  test('disposes GPU resources and stops rendering when the viewer is removed', async ({ page }) => {
    const viewer = await openModel(page, 'test.obj');
    const disposed = await viewer.evaluate(element => {
      const viewer = element as ModelViewer;
      const renderer = viewer.renderer!;
      let geometry = 0, material = 0, rendererDisposed = false;
      const originalDispose = renderer.dispose.bind(renderer);
      renderer.dispose = () => { rendererDisposed = true; originalDispose(); };
      viewer.model!.traverse(object => {
        if (!('isMesh' in object)) return;
        const mesh = object as Mesh;
        mesh.geometry.addEventListener('dispose', () => geometry++);
        for (const entry of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          entry.addEventListener('dispose', () => material++);
        }
      });
      viewer.remove();
      return { geometry, material, rendererDisposed, model: viewer.model, renderer: viewer.renderer };
    });
    expect(disposed.geometry).toBeGreaterThan(0);
    expect(disposed.material).toBeGreaterThan(0);
    expect(disposed.rendererDisposed).toBe(true);
    expect(disposed.model).toBeNull();
    expect(disposed.renderer).toBeNull();
  });
});
