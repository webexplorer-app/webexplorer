# WebExplorer embed draft transactions for host-assisted editing

Status: reviewed and implemented as an additive embed v1 extension; the original
customer proposal is retained below as historical context.
Updated 2026-12-14 after reviewing the published specification and upstream source.
## Maintainer review and implemented contract

The ownership split and optimistic transaction design are sound. In particular,
AI edits must not silently reuse the clean `update-file` replacement operation.
The implementation adds:

- Capability negotiation through `ready.capabilities.collaboration`.
- Explicit `editing.hostEdits` opt-in alongside viewer editing permissions.
- `apply-edit` for revision-checked, undoable draft imports in every editable
  viewer family, with format validation and no implicit persistence.
- `save-file` for user-authorized saves through the existing save acknowledgment
  handshake, including clean imported files.
- `get-draft-state` / `draft-state` for lifecycle and availability; existing
  `file-changed` remains the revision/dirty notification.
- An opaque `sessionId` per accepted open, preventing stale transactions even
  when hosts reuse an open request ID.
- Bounded duplicate-request rejection: admitted mutation IDs are single-use
  within a session, with at most 256 retained IDs.

The host owns close confirmation using state plus explicit save, as agreed.
There is no second close-dialog protocol. Rendering status is explicit about
coverage: PDF open status and initialized Plan/JSON source diagnostics are
reported; other renderers use `not-reported`, not a false success signal.
Identical source imports may stay clean, matching normal editor dirty semantics.
Binary file histories retain 20 states; PDF host imports have explicit toolbar
undo/redo boundaries alongside native annotation history.
Non-PDF editors use Commit to publish their draft in memory and return to read
mode, without persistence. Save As in read mode uses the host save handshake.
Committed but unpersisted changes remain dirty and protected. Discard restores
the last committed version. Explicit host save-file remains available in either
mode and does not implicitly commit or exit.

The normative schemas, failure behavior, limits and close/recovery sequence are
in the [public collaboration contract](../public/embed.html#collaboration).
Integration coverage lives in [the embed tests](../e2e/embed.spec.ts).

### Editing-state extension

The local protocol now advertises `collaboration.editingState: true` and includes
`editing: { active, mode }` in state replies and unsolicited notifications.
Mode uses the advertised editing feature name across editor families; a raster
editor with no exclusive tool has an active state with a null mode. Read mode and
completed exits are inactive with a null mode. Canceled exits and busy/error
states retain the actual editing state, and transitions notify even without a
document revision change.

Assistant may use the negotiated signal only for panel visibility, preserving
prompt text on hide/re-entry and matching origin, source, file, and session.
Draft preservation, revision-checked AI edits, explicit saves, and close
confirmation remain required. Until the updated contract is published upstream
and the runtime advertises the capability, mode-aware visibility must remain
explicitly unavailable, without DOM, focus, dirty-state, or phase heuristics.

## Original customer proposal (historical)

## Goal and ownership

Assistant creates a named `.plan` document and opens it in WebExplorer in a
WebView. WebExplorer owns file preview, source/visual editing, the live buffer,
dirty state, editing undo/redo and user save actions. A floating Assistant chat
asks an authenticated, durable host session to generate changes. The model
does not run inside WebExplorer. The host remains responsible for authorization,
compilation, persistence and workflow execution.

We need a documented embed extension to connect those responsibilities without
reimplementing an editor or bypassing WebExplorer's save lifecycle.

## Current documented support

Reference: [official embed v1 specification](https://www.webexplorer.app/embed.html)
and [its source](https://github.com/webexplorer-app/webexplorer/blob/main/packages/web/public/embed.html).

The updated protocol adds synchronization capabilities without changing the
envelope version from 1. Negotiate `ready.capabilities.synchronization`; checking
the version alone is insufficient.

| Requirement | Documented support | Remaining gap |
| --- | --- | --- |
| Read the current unsaved draft | `get-file` returns a structured-cloned `File`, file identity, revision and dirty state | None for Plan snapshots; verify runtime behavior |
| Read temporarily invalid Plan syntax | `get-file` includes current UTF-8 Plan source even when its syntax is invalid | None for source syntax; visual property fields require Apply first |
| Observe edits and saved-state changes | `file-changed` reports file identity, revision and dirty state | No initialization, saving, edit/save availability or render-status reporting |
| Detect concurrent edits or a changed document | `update-file` requires matching `fileRequestId` and `baseRevision`; otherwise `revision-conflict` | Retain these checks for a future edit transaction |
| Apply AI source as an editable draft | `update-file` provides full replacement within the same file session | Replacement clears undo/selection and establishes a clean baseline |
| Save through host persistence | Existing `save-request` / `save-result` handshake | No documented host-triggered save request or explicit clean-import save contract |
| Native WebView integration | HTTP(S) parent containing the iframe bridges browser `File`/bytes to the native host | No native adapter is needed for our existing owned-parent architecture |

`get-file` is non-mutating and can return `editing-busy`, `snapshot-failed` or
`revision-conflict` when a consistent export is unavailable. Revisions are opaque,
monotonically increasing safe integers within one accepted `open-file` session;
they are not content hashes and can advance when saving establishes a baseline.
Use the snapshot response revision for AI work, not the latest notification.

`update-file` preserves the file session identity and editing permissions, but
explicitly replaces the full draft, including matching unsaved edits, without a
discard dialog. It resets local undo/selection and returns a clean baseline
(`dirty: false`); the host is responsible for preserving or persisting that
baseline. Acceptance does not establish parsing/rendering success.

These are useful, supported synchronization operations, but clean replacement is
not the dirty, undoable AI edit required by Assistant's review-before-save UX.
We are not asking upstream to change the existing replacement semantics silently.

## Remaining gaps and historical evidence

During testing on 2026-12-14, the actual published viewer was loaded with sample
data through an isolated local public-asset proxy because direct browser loading
stalled. A host replacement through `open-file` selected the new source, but it
was clean: entering edit mode displayed “No unsaved changes” and disabled
“Save As.” It did not represent an undoable AI edit.

That earlier test concerned `open-file`, not the newly documented `update-file`.
The new update contract documents the same clean-baseline issue explicitly;
the conclusions here about the new APIs are specification-based, not a new
runtime test.

The updated protocol still lacks a documented way to:

- Apply host-generated content to that same draft as a dirty, undoable edit.
- Observe initialization, saving, edit/save availability and rendering status.
- Request a user-authorized save through WebExplorer's existing host-save flow.
- Resolve unsaved state through viewer-owned save/discard UI before host close.

Dirty state is now observable through `file-changed` and `get-file`; the original
snapshot, revision and basic dirty-notification requests are no longer missing.

Disabling editing is not a draft transaction or a revision check. Opening a
replacement file is not an edit operation. Host-side alternate saving, private
APIs, DOM manipulation and artificial edits are not acceptable substitutes.

## Requested capabilities

The following operation names are illustrative proposals, not existing APIs.
Maintainers should choose final names, schemas and protocol-version strategy.
Each capability must be explicitly advertised; absent capabilities mean the
host keeps the corresponding feature unavailable.

### 1. Retain the supported snapshot and revision contract

Reuse `get-file` and `file-changed` rather than introduce duplicate snapshot APIs.
Preserve consistent snapshots, invalid Plan source support, revision checks,
documented limits and exact parent/frame origin checks.
State explicitly whether any additional opt-in is required for new draft-edit
capabilities. Existing synchronization support must not imply support for
dirty, undoable apply.

### 2. Apply an edit transaction

Accept a replacement draft `File`, the expected file identity and expected draft
revision. Apply it only when those expectations still match and editing permits
the operation. Return the accepted new revision or an explicit typed error.
This could be a separately advertised operation or an explicitly negotiated
edit mode; the final schema is for upstream review. Preserve existing
`update-file` clean-replacement behavior for existing clients.

On success:

- Keep the same open-file identity and edit session.
- Mark the draft dirty and enable normal save actions.
- Record one user-undoable edit, preserving useful existing undo history.
- Refresh source/visual views and normal diagnostics.
- Do not save, download, execute the file, reload the iframe or clear the draft.

On conflict, busy state, invalid payload or unsupported editing, preserve the
current source, dirty state and undo history. Hosts must never use “force”
replacement to discard newer manual work. Syntax-invalid source should follow
the same rules as normal source editing, with diagnostics rather than data loss.

Correlate operations and document duplicate-request behavior so an uncertain
response cannot accidentally apply the same edit twice.

### 3. Observe draft state and readiness

Extend the existing state contract with save/edit availability and
initialization/saving status; do not duplicate `file-changed` revision/dirty
notifications. Distinguish file
acceptance from successful viewer initialization or a rendering/parse error.

This allows accessible loading states, honest AI/save availability and close
confirmation without probing implementation details. A new `open-file` session
or iframe reload must invalidate previous session tokens and pending operations.
Updates within a session must advance its revision so older AI results conflict.

### 4. Request an explicit save through the existing protocol

Allow a user-authorized host action to ask WebExplorer to save the active draft.
It must use the existing `save-request` / `save-result` handshake; the host
acknowledges only after compilation and persistence succeed.

Include well-defined behavior for a newly imported, not-yet-persisted file
whose content is otherwise clean. Failed persistence must retain the dirty
draft and undo history. Concurrent saves should produce an explicit busy result.
Neither applying an AI edit nor taking a snapshot should automatically save.

For host navigation/close, also define a viewer-owned save/discard/cancel flow,
or document how the host should combine the state and save operations without
silently discarding edits. Reload recovery must state what is retained; the
current protocol explicitly loses in-memory drafts/revisions on iframe reload.

## Proposed Assistant sequence after upstream support

1. Negotiate the documented draft capabilities and open the named `.plan` file.
2. On chat submission, use `get-file` to snapshot the current draft and revision.
3. Generate/validate a candidate in the host's existing durable WebSocket turn.
   The viewer does not receive model credentials or execute workflow actions.
4. Apply the candidate as a dirty, undoable edit against the captured revision
   using the future negotiated edit capability, not clean `update-file`.
5. On conflict, retain both the user's live draft and the proposed change; ask
   for an explicit next action, without silently regenerating or overwriting.
6. On success, show the edited file in WebExplorer with normal dirty/undo/save UI.
7. Let the user save through WebExplorer's existing host-managed save protocol.
8. Use draft-state reporting to guard close/navigation; never discard implicitly.

## Acceptance scenarios

Retain regression coverage for the newly documented synchronization behavior:

- A snapshot includes manual unsaved source, including syntactically invalid Plan.
- Snapshotting does not save, change focus, clear dirty state or consume undo.
- User edits during a multi-minute AI turn cause a revision conflict, not overwrite.
- Changing the open file invalidates an older snapshot/apply request.
- `file-changed` reports edits, undo/redo/discard and saved-baseline changes.
- Existing `update-file` retains its documented clean-replacement semantics.

Add coverage for the remaining proposed edit/save lifecycle:

- An accepted AI edit enables Save As and can be undone as one operation.
- Failed apply, encoding/size errors and unsupported modes preserve the draft.
- Failed compilation, revision conflict or storage failure retains dirty edits.
- A newly imported file can be explicitly saved without a synthetic content edit.
- Late/duplicate responses cannot double-apply edits or acknowledge the wrong save.
- Closing/reloading with dirty or in-flight state has explicit, recoverable behavior.
- Messages retain exact parent/frame origin checks, version/capability negotiation,
  bounded payloads and correlation IDs; no host credentials enter the frame.

## Delivery and interim behavior

Request upstream implementation, documentation and iframe integration tests for
the remaining dirty/undoable edit, richer state and viewer-owned save/close
capabilities. Do not resubmit snapshots and revision-safe synchronization as
unimplemented requests.

Assistant can now test the published `get-file`, `file-changed` and `update-file`
contract independently. Enable the full AI draft-editing journey only after the
remaining required edit capability is documented, advertised and runtime-tested.
Until then, use WebExplorer for manual preview/edit/save and show AI authoring
as unavailable. Do not ship guessed protocol messages or a temporary fallback.
