# Plan: ordinary Markdown for AI planning

A **Plan** describes how an AI should approach a task. It uses a small subset of
standard Markdown, not a custom language. The editor remains a **diagram** so you
can understand and arrange the plan visually without learning Markdown.
There are no JSON attributes, special planning keywords, or reference lines.

## Example

```markdown
# Prepare a research summary

> Audience: people who are new to the topic.
> Please explain unfamiliar words.

1. Clarify the topic and what the reader needs.
2. Investigate these areas in no required order.

   - Gather evidence.
     1. Find trustworthy sources.
     2. Keep useful citations.
   - Identify uncertainties and conflicting claims.

     > Reviewer: Please also consider accessibility.

3. Decide whether there is enough evidence.

   - If there is enough evidence, write the summary.
   - If evidence is missing, explain the gaps and ask for clarification.

4. Review the summary until claims are supported; ask for help if blocked.
```

## The Markdown subset

| Markdown | Meaning |
| --- | --- |
| One `#` heading at the beginning | The goal of the plan. |
| `1.`, `2.`, ... | Steps to approach in the listed order. |
| `-`, `*`, or `+` bullets | Steps with no required order. Not necessarily simultaneous work. |
| A nested list | Subtasks belonging to the enclosing step. Each group can choose its own list style. |
| Paragraphs | Task descriptions and additional explanation. |
| `>` blockquotes | Free-form notes, preferences, and annotations attached to the containing step or goal. |

Use ordinary Markdown nesting: indent a sublist or note to align with the text
after its parent's list marker. For `1. Task`, that is three spaces; for `- Task`,
two spaces. Blank lines between steps are allowed. Numbering establishes the
display order, not executable dependencies. The editor renumbers lists for you.

Each group uses one list style for its immediate children. To combine ordered
and unordered work, nest a list inside a step, as in the example. There are no
minimum group sizes. A step may start without subtasks and gain them later.

Choices and repetition are **ordinary prose**, not special blocks. Write
"If evidence is missing, ask for clarification" or "Review until the claims are
supported". Nothing evaluates these sentences, executes tools, schedules work,
or runs loops. A bullet list by itself does not mean "choose one" or "run in
parallel"; explain your intent in the enclosing task's description.

Extra headings, thematic breaks, fenced/indented code blocks, and raw
HTML blocks are outside this subset and produce a visible error. Examples may
be included in a quoted note, where their contents remain literal guidance.
Inline markup is retained as text rather than interpreted as actions or links.
Table-like text and other Markdown extensions have no special meaning.
Images, URLs, and HTML in descriptions or notes never load external resources.
Literal Markdown punctuation can be backslash-escaped using Markdown's rules.

## Sharing and annotations

Recipients can edit a particular step's **What to do** text or append to its
**Notes and extra guidance**, then save a copy. Notes are normal text:

```markdown
1. Compare the available options.

   > Original guidance: Prefer clear explanations over technical detail.
   > My preference: Focus on choices available in my area.
   > Reviewer: Explain why you recommend an option.
```

There are no required note fields or author names. Labels such as "Reviewer"
are ordinary prose, not verified identities. Quoted paragraphs, lists, code-like
examples, and text such as `Step:` are notes, not additional plan steps.
Use `>` on a blank quoted line to preserve a paragraph break within a note.
Separate quote blocks on the same step are combined with a paragraph break in
the diagram editor. Descriptions can also continue over multiple paragraphs.

## Diagram editing

Opening a Plan shows a diagram. Numbered connections indicate ordered steps;
dashed connections indicate that no order is required. Select any step to
inspect or customize its description and notes.

The viewer and diagram editor share an X6 canvas with automatic Dagre layout. Their controls
provides **Zoom in**, **Zoom out**, **Reset**, and **Fit diagram** (25%-400%).
The initial view fits the diagram within those limits, up to 100%. **Reset**
restores 100% and centers the goal; **Fit diagram** fits and centers the layout.
Drag the background or use arrow keys to pan. Ctrl/Command plus the mouse wheel
zooms around the pointer; `+`/`-` zoom from the keyboard and `Home` fits the diagram.
Switching to **Read plan** and back preserves pan and zoom without changing the
saved Markdown. Nodes and connections cannot be modified in read mode.

Choose **Edit** to **Arrange steps**. The editor stays diagram-based:

- Add a step from **Build your plan**, by click, keyboard, or drag and drop.
- Select a step and choose **Add substep** to create a nested group.
- Choose whether a group's steps should be done in order or in no required order.
- Move steps up/down or remove a step and its subtasks.
- Edit **What to do** and **Notes and extra guidance**, then **Apply changes**.
- Use **Zoom in** and **Zoom out** in the floating controls at the bottom center
  of the page in read and edit modes (25%-400%); **Reset** restores
  100% and **Fit diagram** centers the layout. Pan and zoom change only the view,
  preserving the draft and unapplied fields.
- Select diagram steps by click, Enter, or Space. Escape from the details panel
  returns focus to the selected step. Pan and zoom remain available in the editor.

Dropping a step on a leaf inserts before it; dropping on a group adds inside it.
The side panels and collapsed tabs float above the canvas, including on narrow
screens. Both panels can remain open; hiding or showing them does not resize the
diagram or change its zoom. Zoom controls float above the canvas and side panels.
The canvas pans inside a viewport instead of growing the document as steps are
added. Editing keeps the current pan and zoom. Step order and grouping are
changed through structural controls, not arbitrary graph connections or saved
canvas coordinates.
**Write plan** provides Markdown editing with list continuation; **Read plan**
shows the exact committed Markdown. Both editing modes share a draft, Undo/Redo,
and **Commit** validation. Commit updates the in-memory plan and returns to read
mode without saving externally. **Save As** in read mode downloads the updated
file or requests host persistence. Exit offers Commit, Discard changes, or Cancel
for edits since the last commit. Committed changes stay unsaved until Save As
succeeds; the original file is not overwritten.

Opening a plan or switching languages does not change its contents. Diagram
edits format the affected step or group as Markdown, renumbering its lists and
preserving descriptions, notes, and descendants. Unaffected source outside that
group remains unchanged. Multiline descriptions follow Markdown paragraph rules;
insignificant paragraph spacing may be normalized during diagram edits.
Step identities are internal outline paths, not saved IDs or markup. Moving a
step carries its notes and subtasks with it; integrations should read the current
draft rather than retain path IDs across external structural edits.

Controls, defaults, errors, and diagram descriptions of list order are localized
in all seven interface languages. All user-written text can be in any language.
The saved format needs no translated keywords.

## File and integration details

Files use UTF-8, the `.plan` extension (case-insensitive), and optional MIME type
`application/vnd.webexplorer.plan`. Their contents are standard Markdown and can
be opened in an ordinary Markdown reader. Generic `.md` files continue to use
the existing Markdown viewer rather than automatically becoming Plans.
LF/CRLF, an initial UTF-8 BOM, and files without a final newline are supported.
Structural indentation uses spaces.

`parsePlan(source)` returns the outline. `compilePlan(source)` returns
`{ schema: "plan/1", root, graph }`, with plain descriptions, notes, child list
order, source spans, and generated path IDs. Graph edges describe containment and
list order only, not executable control flow. This JSON is integration data,
available under collapsed **Technical details**, never an authoring requirement.
Offsets are zero-based UTF-16 indices, with exclusive ends; diagnostic lines and
Unicode-code-point columns are one-based. Text fields normalize line endings to LF.

Limits are 1 MiB of UTF-8 text, 20,000 lines, 400 steps including the goal, and
48 nesting levels. Invalid structure is reported with its location. Invalid
drafts remain editable but cannot be saved.

This replaces Flow and the earlier code-like and labelled-outline Plan proposals.
They are not silently converted or discarded; their source remains available
for rewriting. See the [complete Markdown example](../e2e/fixtures/test.plan).
