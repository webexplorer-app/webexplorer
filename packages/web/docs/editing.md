# Viewer editing development plan

## First release scope

Provide opt-in UTF-8 source editing for code, JSON/XML, Markdown, NAODOC,
Mermaid, Graphviz, PlantUML, Vega, GeoJSON, Draw.io, Excalidraw, Tiled maps
and SVG. Other viewers remain read-only.

1. Build a shared CodeMirror editing session with original source, draft,
   undo/redo, dirty state, validation errors and discard confirmation.
2. Integrate that session around eligible viewers. The read view receives a new
   in-memory File; the original File is never mutated or reconstructed from
   rendered content.
3. Commit validates and publishes the draft in memory, then returns to read mode.
   Save As in read mode downloads that updated file. A successful
   download initiation becomes the new saved baseline; browser download
   completion cannot be guaranteed. No writable file handle or overwrite is used.
4. Protect app navigation, file replacement and browser unload while dirty.
5. Verify editing, downloaded bytes, previews, validation, undo/redo, discard,
   navigation, replacement, Unicode, line endings and bounded input with E2E tests.

## Validation and preservation

### Toolbar modes

Use the PDF toolbar's read/edit separation: read mode exposes **Edit** and, once
initialized, **Save As**, without undo/discard controls. Editing mode exposes grouped
editing tools, history and navigation/view controls together on the left,
and **Commit** / **Exit** actions on the right. Do not reserve a middle section;
PDF retains center navigation because its document controls need it.
No edit-mode Preview button.
At widths up to 48rem, contextual Tools and Actions use compact menus.
Exit with uncommitted edits opens a modal offering **Commit**, **Discard changes**,
and **Cancel**, matching PDF's pending-change decision while preserving originals.
Commit validates and displays an in-memory copy in read mode without persistence;
Discard restores the last committed version (or original) and displays that in read mode.
Cancel preserves editing and history. Errors keep the dialog and draft intact.
Exit without uncommitted edits returns directly to read mode, even if the
committed copy has not yet been persisted. Read-mode Save As persists the current
copy and stays in read mode. Ctrl/Cmd+S commits in edit mode and saves in read mode.
Navigation/unload protection tracks unsaved changes independently from the commit
boundary. Explicit embed save-file can persist drafts in either mode without
implicitly committing or exiting. Native PDF behavior is unchanged.
The original File is never overwritten.

Render one toolbar per document. The outermost shared toolbar composes the active
editor and nested preview contributions into the standard groups. NAODOC's JSON
tree contributes expansion/search/node information to the same bar as Edit and the
view selector. Retain the original handler host and stable keyed input containers.
Remove contributions on disconnect, restore them on reconnect, and suppress read
contributions while editing. Independent nested file-viewers form separate document
boundaries; PDF continues to use its existing library-managed toolbar.

Toolbar-triggered tool/information panes follow PDF's non-modal side-panel
pattern, using shared panel/header styles and active toggle states. Keep the
document visible and usable alongside the pane. Markdown preview is a side panel;
PDF editing controls share that layout, retaining native document keyboard
shortcuts. Dialogs are reserved for required confirmation/export/print workflows.
Compact toolbar menus and document mode dropdowns are not tool panes.

Use a shared native **View mode** select for Preview/Text/JSON variants, and an
**Editing mode** select for source/JSON-field/notebook-cell editing variants.
Keep navigation, view, tools, edit and actions in related button groups. Selects
retain native keyboard behavior; toolbar arrow navigation remains for buttons.
HTML preview switches inline rather than covering the mode selector with a modal,
retaining the existing sandbox. Source-only controls are hidden in HTML preview.

Editing reads the original bytes, not prettified, repaired or truncated previews.
Only valid UTF-8 input up to 5 MiB is accepted. Uniform LF, CRLF or CR endings
and UTF-8 BOM are retained; mixed endings are refused rather than normalized.
JSON/XML are syntax-checked before preview or download. NAODOC additionally uses
the existing preview validator; this is not full producer JSON Schema validation.
Other code and diagram languages are not compiled or semantically validated by
Save As. Their preview viewers report rendering failures.

JSON remains source text: unknown properties, resources, notebook-like extension
data and raw payloads are not rebuilt from a reduced display model. NAODOC source
provenance is preserved but may become stale; it is not an editing anchor.
External-resource behavior is unchanged. In particular, PlantUML preview uses its
existing public rendering endpoint only when returning to read mode, not on each
keystroke.

## Second release: source and cell editing

Completed source opt-ins: configuration, subtitles, ICS/VCF, logs, diffs, URL
shortcuts, clipboard JSON, notebook JSON, UTF-8 RTF/EML/Mbox and OBJ/MTL/glTF.
Notebook and clipboard JSON are syntax-checked; cells are not executed. Original
metadata, outputs and unknown fields remain source, not reconstructed previews.
Raw MIME/RTF and model source editing does not promise semantic validity.

The shared cell session uses the same toolbar helpers, Save As download helper
and unsaved-changes guard as the source session. It supplies confirmed Exit,
discard, bounded undo/redo and typed existing-cell updates.

| Format | Editing and preservation |
| --- | --- |
| CSV | Patch only the selected field in the original UTF-8 comma-separated source; preserve comments, BOM, quoting and mixed line endings elsewhere. Escape modified commas, quotes and multiline values. |
| XLSX | Keep the full workbook/cell records; update typed values or formula source and export XLSX. Preserve untouched sheets/cells, formulas, number formats and merged ranges. Disable merged and array-formula cells; visibly warn about advanced Office round-trip limitations and lack of recalculation. |
| SQLite | Full SQL.js database, non-null primary-key row identities, bound updates and transactions. Preserve the database, not the displayed row subset. Keys, BLOBs, generated columns and tables without usable primary keys remain read-only; constraint failures leave history unchanged. |

Limits: 5 MiB original/export, 200 displayed columns, 100,000 CSV cells,
1,000 visible rows and 20 history states. Never silently truncate a downloaded
file. No row/column creation or removal yet. Save As establishes a new discard
baseline without overwriting the original.
SQLite primary-key values must be text or JavaScript-safe integers; BLOB or
imprecisely represented numeric identities remain read-only.

Verification covers exact CSV bytes at/beyond limits, multiline/quoted/empty
fields, unseen rows, parsed downloaded workbooks/databases, untouched content,
formula/format retention, key/constraint restrictions, undo/redo, discard,
navigation and reconnect. Source-format tests verify original preservation,
explicit preview and exact downloaded bytes.

## Third release: raw byte editing

Binary/hex editing reuses the shared cell session, with its own lazily loaded
byte-preserving adapter. Read the entire original byte buffer, not the truncated
binary/hex preview. Validate exactly two hex digits per byte; preserve every
other byte, file length, filename and MIME type. No insertion/deletion or implicit
format reconstruction is provided. A visible warning explains that raw edits
can invalidate the underlying format.

Display 16 bytes per row and 256 rows per page. Previous/Next and decimal or
`0x`-prefixed offset jumps reach every byte, including beyond the hex preview's
1 MiB limit. Offset jumps align the row and focus the selected byte; paging and
preview switches retain history. Keep the existing 5 MiB input limit and
20-state history. The legacy binary component uses the same session when
explicitly selected, without exporting its 1 KiB preview.

Verification covers exact downloaded bytes, non-UTF8/BOM preservation, partial
last rows, page boundaries, beyond-preview offsets, invalid bytes/offsets,
case-only no-ops, keyboard Save As, history/discard/navigation/reconnect, empty
files and input sizes at/beyond the limit.

## Fourth release: static raster image editing

Support browser-decoded static PNG/JPEG with 90-degree rotation, horizontal and
vertical flips, explicit resizing and current-image-coordinate cropping. Use the
shared toolbar, Save As helper and dirty-navigation guard. Original files remain
unchanged; export is explicitly a PNG conversion. Metadata and original compression
are not preserved; these limitations are documented rather than shown in a
persistent editor banner. SVG keeps its existing source editor.

Reject animated PNG and multi-picture JPEG before decoding/export; keep GIF, WebP,
PSD and unsupported raster formats read-only. Inputs/exports are bounded at 5 MiB,
dimensions at 8192 per side and 16,777,216 pixels. Validate sizes/crop bounds before
allocating transform canvases. Failed operations/exports retain the draft and
history; stale reads/exports cannot replace or download a newer session.

Store transform descriptions rather than full-size image history copies. Retain
20 undo states with a maximum of 40 transforms per session; download and reopen
the PNG for further transforms. Save establishes the discard baseline, while
Exit publishes the resolved draft on explicit request. Resize/Crop toolbar toggles
open mutually exclusive, non-modal side panels beside the canvas. Close or Escape
restores focus to the tool button (or compact Tools menu). Parameters remain
unapplied until Apply; opening or closing a panel does not create image history.

Verification decodes real downloads and checks transformed pixels/transparency,
crop/resize dimensions, JPEG naming/conversion, original preservation,
history/save/discard/navigation/reconnect, animated/multi-picture refusal, byte
and pixel boundaries, oversized real PNG export recovery, stale reads/exports,
keyboard Save As and narrow layouts.

## Fifth release: WebAssembly through WAT

Reuse the source session for generated WAT, with undo/redo, discard/save baseline,
validated Exit, Save As and unsaved-navigation protection. WABT reads
the original binary, resolves/validates edited WAT and writes `.wasm`. Browser
validation rejects compiled features it does not support. User modules are never
instantiated or executed.

Display a rebuild warning: custom/debug sections can change or disappear. This
is not lossless binary round-tripping; original files remain intact. Limit edit
inputs, generated text, drafts and compiled outputs to 5 MiB without truncation.
Release WABT documents in finally blocks; stale reads and compilation completions
must not publish/download a replaced file or reset its editing baseline.

The existing WASM preview now reports load/validation errors and releases parsed
modules; original preview reads are not subject to the editing size limit.
Verification checks compiled downloaded bytes, syntax/type/name errors, custom
section loss, trapping start functions without execution, history/discard,
navigation, keyboard saving and edit limits.

## Sixth release: structured notebook sources

Notebook code, Markdown and raw cell sources can be edited independently without
executing code or reconstructing a reduced preview. Both source and cell modes
use one canonical CodeMirror draft/history, the shared Save As/discard baseline
and unsaved-navigation guard. Select any existing cell number, not just the first
500 preview cells. Unknown cell types stay read-only.

A bounded JSON token scanner patches only the selected source value; untouched
metadata, attachments, IDs, outputs/counts, unknown fields and exact numeric tokens
remain original bytes. Preserve BOM, outer formatting/endings and string versus
array source representation. Edited arrays are split into source lines. Retained
outputs and execution counts may be stale, with a visible warning.

Require valid nbformat 4, string/string-array sources and unambiguous JSON keys.
Bound structural scanning at depth 64 and 100,000 values; retain existing source
size limits. Source mode remains available for repair and larger structural
complexity. No cell insertion/deletion/reordering or implicit execution.

Verification checks exact downloaded source patches, raw numeric/unknown-field
preservation, attachments/outputs/IDs, escaped keys and nested fields, sequential
edits, beyond-preview cells, shared history/save/discard/reconnect/navigation,
keyboard controls, invalid/empty/unknown cells and complexity/size refusals.

## Seventh release: WAV sample-frame trimming

Support little-endian RIFF/WAVE PCM 8/16/24/32-bit and IEEE 32-bit float with
1–8 channels and sample rates up to 192 kHz. Read full original bytes, validate
format/rates/block alignment/chunk boundaries and trim exact interleaved sample
frames without decoding or re-encoding. Inclusive start/exclusive end refer to the
current draft. Range fields are parameters until Apply trim, not implicit edits.

Rebuild RIFF lengths/padding and float fact counts, retaining the format payload
and selected sample bytes. Drop ancillary metadata with a visible warning; do
not retain stale cue markers. Keep filename and export as audio/wav without
changing originals. Reuse toolbar/download/discard/navigation helpers and retain
20 history states. Guard reconnect and stale reads; failed loads cannot enable
downloads of the original in place of a draft.

Bound inputs/exports at 5 MiB. Reject compressed/extensible formats, duplicate
fmt/data, nested wavl, partial frames and malformed containers; no partial export.
Other audio and video formats stay read-only.

Verification covers exact PCM/float/stereo/odd-byte samples, RIFF sizes/padding,
float counts, metadata removal, real browser preview duration, subsequent trims,
range/format errors, original preservation, history/discard/reconnect/navigation,
keyboard download, narrow layouts and exact input/export boundaries.

## Eighth release: typed JSON scalar fields

JSON and the existing JSON-backed source formats (including NAODOC, notebooks,
GeoJSON, Vega, clipboard and textual glTF) offer **Edit JSON fields** in the
**Editing mode** dropdown after entering **Edit**. Reuse the
canonical source draft/history and Save As/discard/navigation protection. Select
an existing scalar by field number or JSON Pointer; pointers escape `/` and `~`
in keys. Strings, exact JSON number literals, booleans and null are supported.
Type/value controls are parameters until **Apply field**, not implicit edits.

Reuse the bounded original-text scanner from notebook editing and replace only
the selected scalar token. Preserve all other bytes, unknown fields, resources,
provenance, large numeric tokens, outer whitespace, BOM and original line endings.
Number editing validates JSON grammar without converting through JavaScript
numbers, so precision is not silently lost. Reject ambiguous duplicate keys,
depth above 64, more than 100,000 values and source/export sizes above 5 MiB.
Empty containers have no editable scalar fields. Source mode remains available
for repairing syntax and editing more complex documents.

Exit and Save As retain existing JSON syntax and NAODOC format validation.
Changing a discriminator or field type can make a NAODOC draft invalid; validation
blocks export without losing the draft/history. Provenance is retained, not
rewritten or interpreted as an editing anchor. No object/array insertion,
deletion, key renaming, implicit execution or new external resource loading.

Verification covers exact token patches, number precision and grammar, typed
conversions, escaped pointers, roots/empty containers, field navigation,
complexity/size boundaries, shared source history, repair, Save As baseline,
discard/navigation/reconnect/replacement, keyboard controls, narrow layouts and
NAODOC preservation/validation. Notebook regressions cover the shared scanner.

## Remaining staged batches

- NAODOC block insertion/deletion/reordering with complete source preservation.
- Notebook cell insertion/deletion/reordering with explicit output policies.
- Data row/column editing and more workbook formats after writer verification.
- Structural binary editing and byte insertion/deletion with format-aware checks.
- Additional raster/audio formats and video editing with explicit export conversions.
- Dedicated package writers before editing Office, EPUB or archive containers.

Keep format capability separate from toolbar presentation. Do not enable Save
for a partial preview, or claim lossless round-tripping from an extracted model.

Read-only until dedicated writers and preservation tests exist:

- PDF, Word, PowerPoint, OpenDocument and iWork rich documents.
- EPUB/MOBI and archive/comic/folder containers; extraction is not serialization.
- Unsupported raster formats/PSD, non-WAV audio/video, scores, fonts and DICOM.
- Blender/FBX and other binary 3D formats (no format-aware editor yet).
- Parquet, MSG, Fiddler SAZ, certificates and torrents.
- Legacy/macro workbooks and unsupported SQLite cells/tables.

These viewers retain their existing preview/export capabilities, but do not
receive misleading edit controls.
