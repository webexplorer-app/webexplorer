# Web Explorer

The browser application for Web Explorer. Files are processed locally and are not uploaded.

## Development

From the repository root:

```sh
npm run dev --workspace packages/web
npm run build --workspace packages/web
npm run e2e --workspace packages/web
```

## Component styling

Components extend `StyledLitElement`, or `LocalizedLitElement` when localized.
The base applies shared Lit `css` styles after component-local styles so replacing
`static styles` does not opt out of the design system. No additional styling
dependency is needed.

`src/components/component-styles.ts` defines common toolbar, control, panel, and
dialog appearance. Existing chrome classes are supported; new chrome can use
`ui-toolbar`, `ui-control`, `ui-panel`, `ui-panel-header`, `ui-dialog`,
`ui-dialog-header`, and `ui-dialog-overlay`. Keep viewer-specific layout and
document rendering in local styles; shared styles target chrome, not arbitrary
document buttons or inputs. PDF's nested shadow roots adopt the same styles.

The `--ui-*` tokens in `src/theme.css` define spacing, sizing, typography, and
radii. Colors use the existing theme variables, including embed palettes.
Controls share active, disabled, hover, and keyboard-focus states.
PDF mode marks `file-viewer` with `fill-viewport`: the page layout fills the
viewport below the header (or the entire iframe in embed mode), while PDF pages
scroll inside the viewer. Other viewers keep their natural-height layout.
The PDF sidebar is collapsed unless a sidebar plugin is selected.
PDF toolbar side groups show inline buttons on wide containers and Tools/Actions
dropdowns at container widths up to 48rem, retaining the library's keyboard and
dismissal behavior. Shared control styles must not override menu-toggle display.

### File-viewer toolbars

Use the Lit template components in `src/components/viewer-toolbar.ts`:
`viewerToolbar`, `toolbarButtonGroup`, and `toolbarButton`. They render native
elements into the viewer's shadow root, so events, focus, and shared theme styles
work without another shadow boundary. `previewSourceButtons` keeps Preview/Text
ordering and pressed states consistent, with an optional label for structured
source views such as JSON.

Toolbar regions always appear in this order: navigation, view, tools, edit,
actions, then trailing file information. Empty regions are omitted. Use view for
display-only toggles (including code prettification), tools for search, filters,
zoom, or rendering settings, and actions for separate operations such as opening
a preview window. Navigation buttons surround their page/frame indicator.
Buttons have accessible names, native disabled states, and `aria-pressed` only
when they are toggles. Tab retains native focus order; Left/Right and Home/End
move between enabled toolbar buttons without changing select/input behavior.
Groups wrap on small screens rather than hiding commands.

The optional `edit` region is reserved for future content-changing controls;
`actions` can host Save/Export when a viewer actually supports them. Keep edit
capability, dirty state, undo history, and persistence in the viewer/document
model, not the toolbar. Viewing source or prettifying code does not enable editing
or modify the original file. Do not show placeholder edit/save buttons.

All application-owned viewer toolbars use these components. PDF retains its
library-managed toolbar and responsive menus with the shared control styles;
native media controls, sheet/detail tabs, document content, and inline actions
are not toolbars and retain their existing behavior.

Browser tests must wait for the actual toolbar or rendered PDF canvas, not just
the visible viewer shell. Lazy libraries and PDF WASM initialization can exceed
the default five-second assertion timeout under parallel load. Allow 15 seconds
for these readiness milestones; subsequent interaction/layout assertions retain
the default timeout. Do not use fixed sleeps or skip rendered-content checks.

## NAODOC documents

The `.naodoc` viewer recognizes `application/vnd.nao.document` and the
`nao-doc/1` JSON representation described in [the format specification](docs/naodoc.md).
It provides a read-only rich preview and the shared Preview/JSON toolbar.
The JSON view uses the existing structured tree viewer with expand/collapse and
search controls; it does not edit or rewrite the file.
JSON property names are displayed literally, including numeric keys and names
starting with `@` or `#`; they are not interpreted as XML attributes or content.

The preview supports flowing documents, fixed pages with per-page headers and
footers, rich text, links, lists, tables with spans, code, quotations, and
flow/flex/grid/absolute containers. Page dimensions are used as stored, without
swapping them for landscape orientation. Common text and box styling is applied;
colors must use `#RRGGBB` or `#RRGGBBAA`. Advanced font features, provenance,
automatic pagination from `DefaultPage`, and pixel-identical export layout are
not implemented.
Placement fields are validated and applied only for their relevant parent layout;
unrelated grid, flex, and absolute-positioning hints are ignored.

Resource descriptors do not contain their bytes. Images and other media appear
as labeled placeholders with their captions; the viewer never resolves local
paths or fetches resource URLs or fonts automatically. Raw payloads are displayed
as literal text, never executed as HTML. Only absolute HTTP(S) and mailto links
are enabled, opening with opener/referrer protection.

The reader checks the schema marker and the structures used for preview,
resource IDs/references, numeric values, and supported union cases. This is not a
full implementation of the producer's JSON Schema validator. Preview limits are
10 MB, 200 pages, 64 levels of JSON nesting, and 100,000 JSON values, with bounded
numeric dimensions/spans. Invalid or unsupported documents show a visible error;
their JSON remains accessible. Malformed JSON and documents exceeding the JSON
complexity limits show their source as plain text rather than building a tree.
Malformed JSON can be repaired only after the user explicitly chooses the existing
Repair JSON action; the JSON view then displays the repaired data.

```sh
npm run e2e --workspace packages/web -- e2e/naodoc.spec.ts
```

## 3D model previews

The 3D viewer opens GLTF/GLB, STL, 3MF, OBJ, FBX, Blender (`.blend`), and
Wavefront material libraries (`.mtl`). It frames the model automatically; use
**Fit model** to reset the camera after orbiting, panning, or zooming.

- **OBJ:** geometry opens without a material library. Use **Load materials
  (.mtl)** in the viewer to select the companion library. Materials match by
  their `newmtl`/`usemtl` names, so renaming the library does not break matching.
  **Clear materials** restores the geometry-only preview.
- **MTL:** opening a library on its own displays material spheres and a
  labeled color palette; MTL files do not contain model geometry.
- **FBX:** previews mesh geometry and materials, including binary FBX files.
  Animation playback is not currently provided.
- **Blender:** previews saved mesh objects from Blender 2.80 through 3.6,
  including object transforms and basic material colors. Uncompressed and gzip
  files are supported. Modifiers, procedural/node shading, animation, and
  non-mesh objects are not evaluated. Newer Blender layouts and Zstandard
  compression are not supported; export these files as GLB or OBJ for preview.

Model parsing runs locally. Self-contained resources (including embedded glTF
buffers and FBX textures) are supported. External texture/buffer URLs are not
fetched automatically; missing external resources produce a visible error.
Malformed files and files without renderable geometry also show errors instead
of a blank successful preview.

Run the model regression tests with:

```sh
npm run e2e --workspace packages/web -- e2e/three-model.spec.ts
```

The supplied Blender, FBX, OBJ, and MTL fixtures are exercised with checks for
rendered triangles and nonblank pixels, desktop/mobile framing, material colors,
invalid inputs, stale loads, and cleanup. Generated small STL, GLTF/GLB, and 3MF
models cover existing-format regressions.

## Embed API

A third-party page can open Web Explorer in an iframe and send it a file with `postMessage`. Set `embed=1` and bind the viewer to the exact parent origin:

```js
const viewerOrigin = 'https://viewer.example';
const parentOrigin = window.location.origin;
const iframe = document.createElement('iframe');

window.addEventListener('message', event => {
  if (event.source !== iframe.contentWindow || event.origin !== viewerOrigin) return;

  if (event.data?.protocol === 'webexplorer' && event.data?.type === 'ready') {
    const bytes = new TextEncoder().encode('{"hello":"world"}');
    iframe.contentWindow.postMessage({
      protocol: 'webexplorer',
      version: 1,
      type: 'open-file',
      requestId: crypto.randomUUID(),
      data: bytes.buffer,
      name: 'example.json',
      mimeType: 'application/json',
    }, viewerOrigin, [bytes.buffer]);
  }
});

const query = new URLSearchParams({
  embed: '1',
  parentOrigin,
  lang: 'en-US',
  theme: 'system',
  accent: '#0066cc',
});
iframe.src = `${viewerOrigin}/?${query}`;
document.body.append(iframe);
```

Install the message listener before appending the iframe so the immediate `ready` message is not missed. Always use exact origins for both the query parameter and `postMessage` target; do not use `*`.

### Appearance

The iframe URL supports these optional presentation parameters:

- `lang`: `en-US`, `zh-CN`, `ja-JP`, `ko-KR`, `es-ES`, `fr-FR`, or `de-DE`.
- `theme`: `light`, `dark`, or `system`. The default is `system`.
- `accent`: the basic brand and loading-indicator color.

The accent must be a six-digit hex value. `URLSearchParams` handles encoding the leading `#`; when writing a URL manually, encode it as `%23`.

The `ready` message includes a `capabilities` object listing supported languages and themes. Set the iframe's dimensions and border in the host page:

```css
.webexplorer-frame {
  width: 100%;
  min-height: 40rem;
  border: 0;
}
```

For a larger custom palette, send a `configure` message after receiving `ready`:

```js
iframe.contentWindow.postMessage({
  protocol: 'webexplorer',
  version: 1,
  type: 'configure',
  requestId: 'styles-1',
  styles: {
    background: '#101820',
    backgroundAlt: '#17232d',
    surface: '#20313f',
    surfaceHover: '#294252',
    border: '#486477',
    borderStrong: '#6b899e',
    text: '#f2f6f8',
    textSecondary: '#b8c6ce',
    codeBackground: '#0b1217',
    codeText: '#d8e2e8',
  },
}, viewerOrigin);
```

The supported style names are `accent`, `background`, `backgroundAlt`, `surface`, `surfaceHover`, `border`, `borderStrong`, `text`, `textSecondary`, `codeBackground`, and `codeText`. Every value must be a six-digit hex color. The viewer replies with `configure-result` using the same `requestId` and `ok: true` or `false`.

The `ready.capabilities.styles` array provides the current allowlist. Arbitrary CSS and variable names are rejected. The host is responsible for choosing accessible text/background and focus/background contrast.

### Open a File

Send an `open-file` request containing exactly one of:

- `file`: a structured-cloned `File` object.
- `data`: an `ArrayBuffer` or `Uint8Array`, with `name` and optional `mimeType` and `lastModified` fields.

```js
iframe.contentWindow.postMessage({
  protocol: 'webexplorer',
  version: 1,
  type: 'open-file',
  requestId: 'request-1',
  file,
}, viewerOrigin);
```

Files are limited to 200 MB. Names are reduced to their basename, and MIME types are validated before the viewer opens the file.

### Responses

The viewer sends a readiness message:

```js
{ protocol: 'webexplorer', version: 1, type: 'ready' }
```

Each accepted request receives an `open-file-result` with the same `requestId`:

```js
{
  protocol: 'webexplorer',
  version: 1,
  type: 'open-file-result',
  requestId: 'request-1',
  ok: true,
  file: { name: 'example.json', size: 17, type: 'application/json' },
}
```

Invalid requests return `ok: false` and an error with one of these codes: `invalid-request`, `invalid-file`, or `file-too-large`. Messages from any window other than the direct parent, or from an origin other than `parentOrigin`, are ignored.
