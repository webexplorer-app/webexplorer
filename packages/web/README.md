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
Use `ui-control` on application-owned side-panel buttons and form controls so
they match toolbar controls. Keep compact close/collapse sizing, and do not
apply chrome styles to buttons inside rendered document content.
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
work without another shadow boundary. `previewSourceSelect` keeps Preview/Text
dropdowns consistent, with an optional label for structured
source views such as JSON.

Each document has one shared toolbar. The editor wrapper and nested preview
components contribute their active controls to it, rather than displaying
stacked bars. For example, NAODOC's Edit, Preview/JSON selector, tree expand/collapse,
search and document/node information appear together. Contributions preserve their
owning component's handlers, input focus and lifecycle; editing hides read controls.
Nested independent files (such as clipboard attachments) retain their own toolbar,
and PDF retains its library-managed toolbar.

Toolbar buttons that reveal tools or information should toggle a non-modal side
panel, with `aria-pressed` reflecting the active tool, like PDF's metadata/search
panels. Keep the document usable underneath the panel. Use `ui-viewer-layout`,
`ui-viewer-panels`, `ui-viewer-panel`, `ui-viewer-panel-header`, and `ui-viewer-content` for shared
panel layout and theme tokens. Compact Tools/Actions dropdowns remain menus;
Preview/source dropdowns remain document mode switches. Reserve dialogs for
confirmation and modal workflows such as Save As and Print, not ordinary previews.
Markdown's Preview panel floats over its source; PDF's annotation, form,
extraction and stamp controls also occupy a side panel, not a second top bar.

Place contextual tools/edit groups, navigation/view controls and file information
together on the left, with actions on the right. Do not reserve a middle section
without a specific need; PDF retains its library-managed center navigation.
Viewer pages have no outer content padding; toolbars span the available width
directly below the page header. Keep internal button padding and document-specific
content spacing, but do not add margins around a toolbar.
The shared toolbar container stays sticky below the measured page header while
the document scrolls (at the top of the iframe in embeds). Keep it outside
document scroll containers so menus remain unclipped; PDF keeps its existing
viewport layout and internal page scrolling.
Side panels use `ui-viewer-panel` (or `ui-sticky-panel` for existing navigation
panels) to stick below the measured header and toolbar, with viewport-bounded
internal scrolling. Place them inside an absolutely positioned `ui-viewer-panels`
layer within `ui-viewer-layout`, using `ui-viewer-panels-end` for right-aligned
panels. The layer passes pointer events through to the document outside panels.
Panels float above the full-width canvas, including on narrow screens, so toggling
them cannot resize content or change fitted zoom. Plan's collapsed pane rails stay
accessible too, with zoom controls clear above both panels. PDF retains sibling
panels with absolute positioning to preserve its native keyboard shortcuts.
Shared side panels and collapsed rails have a complete `--border-strong` outline,
`--ui-radius` corners, and a subtle `--shadow-sm` elevation in both themes.
They reserve `--ui-gap` (8px by default) below the toolbar and above the viewport
bottom, including when sticky or shown in PDF's fixed-height layout.
Keep these shared boundaries instead of adding viewer-specific dividers.
Empty groups are omitted. Use view for
display-only toggles (including code prettification), tools for search, filters,
zoom, or rendering settings, and actions for separate operations such as opening
a preview window. Navigation buttons surround their page/frame indicator.
Buttons have accessible names, native disabled states, and `aria-pressed` only
when they are toggles. Tab retains native focus order; Left/Right and Home/End
move between enabled toolbar buttons without changing select/input behavior.
At container widths up to 48rem, side groups use Tools/Actions menus while the
navigation/view controls remain inline on the left. Menus close on Escape, outside
clicks and button actions;
Escape restores focus to the toggle. Popup dimensions stay within the container.

The optional `edit` region holds content-changing and history controls;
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

## Source editing

See [the development plan](docs/editing.md) for scope, validation and later phases.
Eligible viewers expose one **Edit** button in read mode. Editing mode replaces
it with grouped Undo/Redo and Discard changes on the left, and **Commit** and
**Exit** actions on the right. There is no Preview button in edit mode.
**Commit** validates and updates the in-memory file, then returns to read mode
without downloading or requesting host persistence. **Exit** with uncommitted
edits offers **Commit**, **Discard changes**, or **Cancel**.
Discard restores the last committed version (or original), then returns to read
mode. Cancel retains the draft/history in edit mode. Validation/export failures
remain visible in the dialog without losing the draft. Clean Exit returns directly
to read mode. Re-entering without further edits does not prompt again on Exit.
JSON/notebook editing variants use an **Editing mode** dropdown instead of
multiple mode buttons. Preview/Text (or JSON) read variants use a **View mode**
dropdown. HTML preview is inline and sandboxed; source-only display controls
are hidden while previewing.
Read mode exposes **Edit** and **Save As** for an initialized draft.
**Save As** downloads the updated copy (or requests host persistence in embeds);
the original
file is unchanged. App navigation and file replacement ask before discarding
unsaved edits, including committed but not yet persisted changes, and browser
unload uses the native unsaved-changes prompt. Ctrl/Cmd+S commits in edit mode
and invokes Save As in read mode. Explicit embed `save-file` remains available
in either mode and does not implicitly commit or exit.

Editing uses original UTF-8 source, never a prettified, repaired or truncated
preview. Inputs and drafts are limited to 5 MiB. Uniform line endings and UTF-8
BOM are preserved; mixed line endings and invalid UTF-8 are refused.
JSON/XML are syntax-checked and NAODOC additionally uses its existing validator.
Other languages may still contain errors; preview reports renderer failures.
Source editing also supports configuration files, subtitles, calendar/contacts,
logs, diffs, URL shortcuts, clipboard JSON, notebook JSON, UTF-8 RTF/EML/Mbox
and textual OBJ/MTL/glTF. Notebook editing never executes cells. Raw email and RTF
editing does not validate MIME structure, charset declarations or rich-text syntax.

## JSON field editing

JSON and JSON-backed source formats (including NAODOC) offer **Edit JSON fields**
in the **Editing mode** dropdown, sharing the source draft, Undo/Redo, Exit,
Discard and Save As.
Select an existing scalar by field number or **JSON Pointer**, choose its type
(text, number, boolean or null), and press **Apply field**. Unapplied parameters
do not change the draft. JSON numbers retain literal precision; only the selected
token changes, preserving all other bytes, unknown fields, resources and provenance.

Scanning is limited to depth 64 and 100,000 values, in addition to the source
5 MiB limit. Duplicate keys are refused as ambiguous; source mode remains available
for repairs. Empty objects/arrays have no scalar fields. Exit and Save As still
validate JSON/NAODOC, so invalid semantic changes cannot be exported. Provenance
may become stale. No container insertion/deletion or key renaming is provided.

## Cell editing

Spreadsheet previews render at most 1,000 rows at a time. For larger sheets,
use the toolbar's row-range selector to reach every row without rendering the
entire sheet into the DOM. Saving still includes the complete file.

CSV, SQLite and `.xlsx` expose **Edit** for cell editing through the same toolbar, with
Undo/Redo, confirmed Discard changes, Exit and Save As. Originals remain
unchanged, and navigation/unload protection also covers a focused unfinished cell.
Cell changes commit on leaving the cell; Ctrl/Cmd+S commits the focused cell first.
Only existing cells are editable; row/column insertion and deletion are not provided.

- CSV patches individual original fields, preserving other bytes, BOM, comments,
  quoting and line endings (including mixed endings). Only UTF-8 comma-separated
  CSV is supported. Quotes, commas and multiline edited values are escaped.
- XLSX retains the complete workbook and updates individual typed cell records,
  including text, numbers, booleans, empty cells and formulas. Unmodified sheets,
  formulas, number formats and cells beyond the visible rows are exported.
  Merged/array-formula cells are read-only. Formulas are **not recalculated**.
  The editor visibly warns that advanced Office features may not round-trip.
  Legacy Excel and macro-enabled formats remain read-only.
- SQLite updates non-key cells using bound values and transactions. Tables without
  a usable non-null primary key, key cells, BLOBs and generated columns are
  read-only. Key values must be text or JavaScript-safe integers, not BLOBs.
  Constraints reject changes without modifying the draft. Save As
  exports the entire database, including unseen rows, indexes and triggers.

Cell editing is limited to 5 MiB inputs and exports, 200 displayed columns and
100,000 CSV cells. The grid shows the first 1,000 rows, not a truncated export.
Undo retains 20 states. Other rich-document/media viewers remain
read-only pending dedicated writers.

## Byte editing

The hex viewer for binary files exposes **Edit** for byte editing, using the same session,
toolbar, undo/redo, discard, Exit, navigation protection and Save As.
Enter exactly two hexadecimal digits (`00-FF`) per byte. Only selected bytes
change; no text decoding, byte insertion/deletion, or format reconstruction occurs.
The editor warns that raw changes can invalidate the underlying file format.

The grid displays 16 bytes per row and 256 rows per page. Previous/Next rows and
**Byte offset** reach the entire original file, including bytes beyond the
read-only hex preview's 1 MiB limit. Offsets accept decimal or `0x`-prefixed hex;
jumping aligns the first row and focuses the requested byte. The legacy binary
component also uses the shared session when explicitly selected.

Inputs are limited to 5 MiB, with no truncation; Save As preserves the original
length, filename, MIME type and every unmodified byte. Empty files have no writable
cells. Byte editing loads independently of workbook/database editing libraries.

## AI planning files

Open `.plan` files as structural diagrams backed by a small Markdown subset:
a goal heading, numbered lists for ordered steps, bullet lists for no required
order, nested lists for subtasks, and blockquotes for notes. Choices and repetition
are described in ordinary prose, with no special keywords or saved IDs.
Recipients can add preferences and annotations without JSON or programming rules.
The viewer and diagram editor share an X6 canvas with Dagre auto-layout,
pan/zoom, keyboard navigation, and Fit diagram. Its styles are adopted inside
each component's shadow root; Markdown remains the source of truth.
Editing defaults to **Arrange steps**, with **What to do** and **Notes and extra
guidance** fields. **Write plan** is available for typing the outline; both views
share one draft and undo history. Add, remove, reorder, or drag steps into the
diagram, add subtasks, and choose each group's list order. Side panels float above the canvas on all screen sizes. Controls, diagrams, and diagnostics
are localized without changing the saved document.
Edits validate before acceptance and before Save As or Exit. Nothing is executed;
there are no expressions, variables, tool calls, or execution policies.
This replaces Flow and the earlier code-like Plan proposal without silently
converting or discarding their data. See the
[Plan format specification](./docs/plan.md) and
[complete example](./e2e/fixtures/test.plan).

## Static image editing

PNG and JPEG expose **Edit** with rotate left/right (90 degrees), horizontal
and vertical flips, explicit Resize/Crop, Undo/Redo, confirmed Discard changes,
Exit and Save As. Crop coordinates refer to the current transformed
image. **Resize** and **Crop** toolbar buttons open one side panel at a time,
over the image without resizing it. Close it with the active button, **Close panel**, or Escape.
Parameter changes take effect only when **Apply** is pressed.
The shared navigation/unload guard protects applied, unsaved edits.

Export always creates a PNG copy (`photo.jpg` becomes `photo.png`); the original
File remains untouched. A visible warning explains that metadata, original
compression and advanced format features are not preserved. JPEG pixels use the
browser-decoded image; original JPEG encoding is not preserved.
Animated PNG and multi-picture JPEG are rejected without flattening. GIF, WebP,
PSD and other raster formats remain read-only; SVG retains source editing.

Inputs and PNG exports are limited to 5 MiB, dimensions to 8192 per side and
16,777,216 pixels. Invalid crops/sizes and failed exports leave the current draft
unchanged. Sessions retain 20 undo states and allow up to 40 transforms; reopen a
downloaded PNG to continue beyond that limit. History stores transform descriptions,
not full-size image copies, and decoding/export discard stale asynchronous results.

## WebAssembly editing

WebAssembly exposes **Edit** for WAT through the shared source session, including
Undo/Redo, confirmed Discard, Exit, Save As and navigation protection.
The editor generates WAT from the original binary, then resolves names, validates
types and compiles edited WAT back to `.wasm`. Browser validation also checks the
compiled module before download. Neither preview nor editing executes user modules.

This is a rebuild, not lossless binary patching: a visible warning explains that
custom/debug sections may change or disappear. Originals remain unchanged; use
the raw byte editor when byte-level preservation is required. Inputs, generated
WAT, drafts and compiled downloads are limited to 5 MiB. Unsupported WABT/browser
features and invalid source report errors without downloading partial results.

## Notebook cell editing

`.ipynb` offers **Edit notebook cells** alongside **Edit source** in the same
editing session. Select any existing cell by number, including beyond the
500-cell preview limit, and edit code/Markdown/raw source. Both modes share one
draft, Undo/Redo, Commit, Discard and navigation protection. Ctrl/Cmd+S commits from
the cell textbox; Ctrl/Cmd+Z and Shift+Z use the shared source history.

Only the selected JSON source token is replaced. Metadata, attachments, cell IDs,
outputs, execution counts, unknown fields, original numeric tokens, outer
formatting, BOM and line endings remain untouched. String sources remain strings;
array sources remain arrays, with edited text split into lines. Unknown cell
types are read-only. No cell creation/deletion/reordering or execution is provided.
Existing outputs/counts may be stale after editing; the UI warns rather than
silently clearing them.

Structured mode requires valid nbformat 4 JSON and string/string-array sources.
Duplicate JSON keys are refused as ambiguous. Its scanner supports depth 64 and
100,000 JSON values; source editing remains available for repair or more complex
notebooks within the existing 5 MiB source limit.

## WAV audio editing

Uncompressed `.wav` files expose **Edit**, with exact sample-frame trimming,
Undo/Redo, confirmed Discard, Exit and Save As. Start is inclusive
and end is exclusive, measured in frames (one sample per channel); the UI displays
sample rate and channel count. Ranges refer to the current draft. **Apply trim**
changes the draft; editing range parameters alone is not an unsaved document edit.
Ctrl/Cmd+S commits only applied edits; Save As in read mode downloads them.

Little-endian RIFF/WAVE PCM 8/16/24/32-bit and IEEE 32-bit float are supported,
with 1–8 channels and sample rates up to 192 kHz. Selected interleaved sample
bytes and format data are preserved without decoding, normalization or re-encoding.
Export rebuilds RIFF sizes/padding and float `fact` counts, dropping ancillary
metadata (cue markers, tags, etc.) with a visible warning. Filename is retained,
output type is `audio/wav`, and the original File is unchanged.

Inputs and exports are limited to 5 MiB. Invalid containers, compressed/extensible
WAV, duplicate format/data chunks, partial frames and invalid ranges report errors
without creating history or partial downloads. Empty audio has no applicable trim.
Undo retains 20 states; Commit establishes the discard checkpoint, and Save As
establishes the saved baseline. Other audio
formats and video remain read-only pending verified writers.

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

### Editing and host saving

Embedded editing is **disabled by default**. Enable it after `ready` with
`configure.editing`; standalone editing and downloads are unchanged:

```js
iframe.contentWindow.postMessage({
  protocol: 'webexplorer', version: 1, type: 'configure', requestId: 'editing-1',
  editing: {
    enabled: true,
    viewers: { plan: ['source', 'plan-visual'], image: ['resize', 'crop'], pdf: ['annotation', 'form'] },
  },
}, viewerOrigin);
```

Omit `viewers` to enable every supported editor. When present it is a complete
allowlist: omitted viewers are read-only. `ready.capabilities.editing.viewers`
lists valid viewer IDs/features; `editing-capabilities` reports the current
file's supported and enabled features, correlated by `fileRequestId`.

Read-mode Save As, read-mode save shortcuts, and native PDF Commit send
`save-request` with the edited structured-cloned `File`, a unique `requestId`,
the original open request's `fileRequestId`, and `viewer`. Hosts must persist
the file and reply with `save-result` carrying both IDs and `ok: true`, or
`ok: false, error: { message: '...' }`. No local download or automatic retry
occurs in embeds. Failure or a 60-second timeout retains dirty state and undo
history. PDF edits are exported from a temporary document and applied to the
displayed document only after host success; PDF extraction also uses host saving.
Original input Files are never modified.
Non-PDF Commit and edit-mode Ctrl/Cmd+S update only the in-memory file and return
to read mode; they never request persistence or clear dirty/navigation protection.
Exit offers Commit / Discard / Cancel for changes since the last commit.
Archive entries and clipboard subfiles are read-only in embeds; open a child
directly to edit/save it rather than implicitly replacing its containing file.

Editing-policy changes while dirty/busy, and file replacement during a pending
save, fail with `editing-busy` instead of silently losing changes. Styles-only
configuration still works. See [the integration specification](./public/embed.html)
for message schemas and a runnable host-persistence example.

### Host/AI draft synchronization

`ready.capabilities.synchronization` advertises additive version-1 support for:

- `file-changed`: lightweight revision/dirty notifications for the current
  `fileRequestId` (no file bytes on each keystroke).
- `get-file` / `get-file-result`: request the latest structured-cloned `File`,
  including unsaved edits and pending cells, plus its `revision` and `dirty`.
  This does not save, clear undo/dirty state, or blur the current input.
- `update-file` / `update-file-result`: supply a complete replacement `File`
  (or bytes and a filename), the original `fileRequestId`, and the snapshot's
  `baseRevision`. Stale work is rejected with `revision-conflict`. Matching
  updates replace the draft without a dialog, reset undo, and establish a clean
  host-owned baseline while keeping the session ID and editing permissions.

All editable viewers participate, including native PDF operations, WAT-to-WASM,
image transforms, WAV trimming, table/byte cells, and structured source editors.
Read-only files can also be snapshotted. Invalid raw text can be returned for AI
repair; edits that cannot be encoded as their binary format fail explicitly with
`snapshot-failed`. Unapplied panel properties/settings are not draft changes.
Serialization and file updates are blocked while an editor is initializing/saving;
edits during asynchronous export produce a conflict rather than stale bytes.
Snapshots never implicitly acknowledge persistence.

Use the snapshot revision unchanged when applying an AI result. On conflict,
read the new draft and rerun/merge rather than forcing old results over newer edits.
Native WebViews need an HTTP(S) host page wrapping the iframe and their own bridge
to the chat UI; native-only/top-level or opaque-origin messaging is not added.
See the [synchronization contract and host chat example](./public/embed.html#synchronization).

For review-before-save collaboration, negotiate `ready.capabilities.collaboration`
and opt in with `editing: { enabled: true, hostEdits: true }` plus the desired
viewer feature allowlist. `apply-edit` accepts the snapshot's `fileRequestId`,
`sessionId` and `baseRevision` and applies an undoable draft edit across all
editable viewers; it never silently changes `update-file` semantics. `save-file`
requests an explicit user-authorized save, including clean imports, through the
existing acknowledged host-persistence flow. `get-draft-state` / `draft-state`
report readiness, permission/availability, busy/saving and supported diagnostics.
Negotiate the optional `collaboration.editingState: true` capability for explicit
`editing.active` and feature-name `editing.mode` in both state messages, including
mode-only changes at the same revision. Use it only for panel visibility, retaining
prompts across exits and checking both file/session tokens. Without this capability,
mode-aware visibility is unavailable; busy/error/dirty state is not an exit signal.
Hosts own Save/Discard/Cancel close confirmation and recovery storage. See the
[collaboration contract](./public/embed.html#collaboration) for format-specific
undo behavior, duplicate-request rules, limits and truthful rendering status.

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
