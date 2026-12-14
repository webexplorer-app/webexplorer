# Flow v1

Flow is a UTF-8, plain-text language for describing AI workflows and jobs.
Files use `.flow` (case-insensitive) or the application-local media type
`application/vnd.webexplorer.flow`. This is a new format, not an Enso dialect.
Enso's equivalent textual and visual representations are an inspiration;
Flow deliberately uses explicit structured control flow instead of implicit
dataflow scheduling.

Web Explorer parses, validates and compiles Flow into a data-only plan and
visualizes its control flow. It **does not execute anything**: no expression
evaluation, AI requests, tool calls, imports, network access, or runtime is
provided. Tool identifiers are opaque strings, not JavaScript, URLs, or shell
commands to execute. The plan is an interchange contract for a future,
separately authorized AI executor, not a runnable application today.

## Example

```flow
flow 1;
entry Research;

workflow Summarize(text) {
  task result = "ai.summarize"({text: text}) retry 2 backoff 500 timeout 30000;
  yield result;
}

workflow Research(topic) {
  parallel research {
    branch facts {
      task result = "ai.search"({query: topic});
      yield result;
    }
    branch risks {
      task result = "ai.review"({topic: topic});
      yield result;
    }
  }
  if report (research.risks.approved) {
    call summary = Summarize({text: research.facts.text});
    yield summary;
  } else {
    yield {status: "needs review"};
  }
  yield report;
}
```

The [complete fixture](../e2e/fixtures/test.flow) also demonstrates sequences,
both loop forms, and error recovery.

## Syntax

Keywords and identifiers are case-sensitive. Identifiers match
`[A-Za-z_][A-Za-z0-9_]*`, up to 128 characters. Keywords, `__proto__`,
`constructor`, and `prototype` cannot be binding identifiers. These strings
may still be literal object keys. Comments start with `//` and end at a newline.
Strings use JSON double-quote/escape rules, including Unicode escapes.
Whitespace and LF/CRLF line endings are insignificant. A leading UTF-8 BOM is
accepted. Semicolons are required where shown; newlines do not insert them.

```text
document   = "flow" "1" ";" "entry" identifier ";" workflow+
workflow   = "workflow" identifier "(" parameters? ")" block
parameters = identifier ("," identifier)*
block      = "{" step* "yield" expression ";" "}"
step       = "let" identifier "=" expression ";"
           | "task" identifier "=" string "(" object ")" policy* ";"
           | "call" identifier "=" identifier "(" object ")" policy* ";"
           | "sequence" identifier block
           | "parallel" identifier "{" branch branch+ "}"
           | "if" identifier "(" expression ")" block "else" block
           | "for" identifier "(" identifier "in" expression ")"
               "limit" integer block
           | "while" identifier "(" identifier "=" expression ";"
               expression ")" "limit" integer block
           | "try" identifier block "catch" "(" identifier ")" block
branch     = "branch" identifier block
policy     = "retry" integer | "backoff" integer | "timeout" integer
```

`object` means an object literal expression, not a variable holding an object.
Every block has exactly one final `yield`. There are no early returns,
break/continue, assignment statements, recursion, imports, or arbitrary function
calls. Workflow definitions may appear in any order. The selected entry must
exist; its parameters specify the inputs a future host must supply. Parameters
are required and have no implicit defaults.

## Control and value semantics

These are the normative semantics for a future executor. The current compiler
checks structure and lexical references, not runtime values or tool schemas.

| Construct | Execution/value contract |
| --- | --- |
| `let name = expr;` | Evaluate a JSON-compatible value; bind it once. |
| `task name = "tool"({...});` | Request the named host-provided tool with an object of arguments; bind its JSON-compatible response after success. No tool implementation is embedded. |
| `call name = Child({...});` | Invoke a workflow in this document with exactly its declared named parameters; bind its yielded value. Indirect/direct recursion is rejected, including in otherwise unreachable definitions. |
| `sequence name { ... }` | Execute steps in order, then bind the block's yielded value to `name`. Ordinary steps within every block are also serial. |
| `parallel name { branch a {...} branch b {...} }` | Start all branches with the same outer bindings, await all, then bind an object `{a: valueA, b: valueB}`. At least two uniquely named branches are required. No branch sees another branch's locals or partial results. A branch failure fails the group; there is no success-shaped partial result. |
| `if name (condition) {...} else {...}` | Evaluate a boolean condition, run only the selected branch, and bind its yielded value. `else` is required. |
| `for name (item in items) limit 100 {...}` | Evaluate an array once; run its items serially in input order with a fresh local `item`; collect yielded values into an array, including `[]` for empty input. Fail before starting if the array length exceeds the limit; never silently truncate. |
| `while name (state = initial; condition) limit 10 {...}` | Evaluate initial state once. Before each iteration, evaluate the boolean condition against the current state. The body yields the next state; each iteration has fresh locals. Bind the final state to `name`. An initially false condition yields initial state without running the body. After the allowed iterations, a still-true condition raises a limit error rather than returning partial success. |
| `try name {...} catch (error) {...}` | On success, bind the try block's yield. On a failure (including expression, loop-limit, or exhausted task/call policy failure), run catch and bind its yield. Catch sees outer bindings plus an error object, never incomplete try locals. Catch errors propagate to the next outer handler. |

Bindings are immutable. Shadowing any visible name is rejected. Locals never
escape their block except through `yield`. A step's own result is not available
until that step completes. Both sides of conditionals and all branches are
statically validated even if they might not run. Sub-workflows see only their
parameters, not caller locals.

### Retries, backoff and timeouts

Task and call policy options may appear in any order, at most once each:

- `retry N`: 0-10 **additional** attempts, default 0.
- `backoff M`: constant delay in integer milliseconds between retries,
  0-3,600,000, default 0. An explicit backoff requires positive retries.
- `timeout M`: integer milliseconds per attempt, 1-86,400,000, default 60,000.
  A call's timeout covers the whole child invocation for that attempt.

A step binds its result only after success. Catch runs after retries are
exhausted, not after each failed attempt. Each child retry starts with fresh
locals and the same arguments. Retrying non-idempotent tools can duplicate
effects; a future executor must enforce tool permissions, idempotency,
cancellation and resource budgets. Failed parallel groups must cancel or settle
outstanding branches before entering a handler; there is no rollback promise.
Cancellation from the host is not catchable or retryable in v1.
Error objects use `{code: string, message: string, stepId: string}`.

### Expressions

Supported values: finite IEEE-754 binary64 numbers, JSON strings, booleans, null, arrays and
objects. Arrays/objects may have a trailing comma. Duplicate object keys are
rejected. Object keys may be quoted strings or words, including keywords.

Expressions support names, grouping, member/index access (`result.text`,
`items[0]`, `record["odd key"]`), unary `!`, `-`, `+`, and these binary operators
in descending precedence:

1. `* / %`
2. `+ -`
3. `< <= > >=`
4. `== !=`
5. `&&`
6. `||`
7. `??`
8. `condition ? thenValue : elseValue`

Member/index access binds most tightly, then unary operators. Binary operators
are left-associative; ternaries nest right-associatively. `&&`, `||`, `??` and
ternaries short-circuit. There is no JavaScript coercion: arithmetic/unary `+ -`
requires numbers; comparisons require two numbers or two strings; `+` also
supports two strings; logical conditions require booleans. Equality compares
JSON values structurally, with object key order ignored. `??` selects its right
side only for null. Member lookup reads own JSON properties only, never
prototypes; indexes must be valid array integers or object strings. Missing
properties, wrong types, division/modulo by zero and non-finite arithmetic are
errors, not implicit undefined/NaN values. Array length is not an implicit
property; a host tool can supply counts explicitly.

The parser preserves expressions as AST nodes and **never evaluates them**.
There are no interpolated strings, JavaScript expressions, arbitrary calls,
environment variables, or built-in host capabilities.

## Compiler API and plan contract

`src/common/flow.ts` exports:

- `parseFlow(source): FlowDocument`: syntax AST with source spans; semantic
  reference checks have not yet been performed.
- `parseFlowExpression(source): FlowExpression`: one complete expression, without
  evaluating it or resolving names. Visual fields use this to reject extra statements.
- `compileFlow(source): FlowPlan`: parse, validate all definitions and compile.
- `FlowError`: `diagnostic = {code, message, span}`; its message starts with
  `line:column`.

The compiler rejects syntax errors, duplicate names/keys, shadowed or unavailable
bindings, missing entry/call targets, wrong call arguments, recursive call
graphs and invalid policy/loop bounds. It deliberately does not resolve tool
identifiers, infer response types, prove termination, or evaluate constant
expressions. These remain runtime/host responsibilities.

Compilation is deterministic for the same source. The JSON-serializable result
has this envelope:

```json
{
  "schema": "flow-plan/1",
  "entry": "Main",
  "workflows": [],
  "graphs": []
}
```

The arrays are populated by compilation. The exported types in
`src/common/flow-types.ts` are the structural schema:

- Each workflow contains `name`, `parameters`, `body`, and `span`.
- A block contains ordered `steps`, a yielded `result` expression, and `span`.
- Each step retains its `kind`, binding name, expression trees, child blocks,
  branch names, bounds or target. Task/call policies are normalized to explicit
  `retries`, `backoffMs`, `timeoutMs`.
- Each step has a document-unique structural `id`, e.g. `w2.3.then.1`. IDs are
  stable for the same source structure, not permanent across insertions.
- Editing metadata includes each step's `nameSpan`, loop `limitSpan` and each
  block's `yieldSpan`. These identify exact tokens without guessing from comments.
- Each workflow graph contains nodes `{id, kind, label, span}` and edges
  `{from, to, kind}`. Edge kinds are `next`, `true`, `false`, `branch`, `join`,
  `repeat`, `done`, and `error`. Branches, yields and joins have synthetic node
  IDs. Calls reference other workflows rather than expanding them.
- Spans contain `start`/`end` positions with zero-based UTF-16 offsets,
  one-based lines and Unicode-code-point columns, and exclusive end positions.

The **structured steps are authoritative execution semantics**, not the
visualization graph. Graph error edges show propagation to handlers after a
step's policy is exhausted; retries and timeout machinery stay on the step,
not duplicated in the diagram. Loops are never unrolled. An external plan
consumer must validate the schema and enforce this contract; importing or
viewing arbitrary plan JSON as trusted executable input is not implemented.

Limits: 1 MiB UTF-8 source, 20,000 tokens, 100 workflows, 400 total steps plus
parallel branches, 48 nested blocks/expressions, 200-character tool identifiers,
and loop limits from 1 to 10,000. These bounds protect local parsing and diagram
generation; they do not substitute for an executor's budgets.

## Viewer and editing

The single full-width toolbar offers **Diagram / Source / Compiled plan**.
Diagram mode also selects which workflow to display. The default is the entry.
Diagrams include fork/join, decisions, loop back-edges and error paths.
Graphviz renders only compiler-generated DOT with quoted labels: source files
cannot supply graph attributes, hyperlinks or executable markup.
Source and plan views display inert text. Parse failures remain visible while
Source is still available for inspection.

**Edit** uses the existing source editor with Undo/Redo, Save As, discard
confirmation and dirty navigation protection. Save As and publishing on Exit
compile the draft first. Invalid drafts cannot be downloaded as a successful
compiled edit. Original files are never modified. The image/PDF-style toolbar
read/edit behavior is preserved; there is no Run button.

### Source and visual editing modes

Editing initially opens the **Visual editor**, when permitted by the embed
editing policy. Source-only embeds still open the source editor. The
**Editing mode** dropdown switches between **Edit source** (CodeMirror,
including Flow syntax highlighting) and **Visual editor**. Both share the same
CodeMirror document, dirty state, undo/redo history and save baseline. Switching
modes does not serialize or replace the draft. Invalid source remains editable;
visual editing shows diagnostics until Source mode fixes the document.

In Visual editor:

- The left **Node types** palette lists all step types, the canvas is in the
  center, and **Node properties** is on the right. On narrow screens these
  stack as palette, canvas, and properties without widening the page.
- In the side-by-side layout, both panes and their collapsed expand controls
  stick below the toolbar while the canvas scrolls. Tall panes scroll internally
  within the available viewport. Stacked narrow-screen panes remain in normal
  document flow so they do not cover the canvas.
- Each pane collapses independently using its header button (or Escape while
  focused inside it). A labeled expand button remains beside the canvas.
  Collapsing does not change the draft, selection, or unapplied property inputs.
  Selecting a diagram node reopens its properties without expanding the palette.
- Drag a type onto the canvas to insert it. Dropping on a step inserts before
  that step in its containing block; dropping on a block (including branch,
  start, or yield nodes) appends before its final yield. Empty canvas space
  uses the selected step/block as its insertion target. The drag hint names
  the target. Positions and connections remain compiler-controlled.
- Clicking a palette button, or activating it with Enter/Space, inserts at
  the selected target without dragging. New nodes are selected immediately
  so their properties can be edited. Calls are unavailable until a
  non-recursive helper workflow exists. Insertions share source-mode undo.
- Click a diagram node, or focus it and press Enter/Space, to open **Node
  properties** on the right. A **Node** dropdown provides equivalent
  keyboard navigation. The panel also selects the workflow.
- Edit task/call targets, arguments, retry/timeout options, values, conditions,
  loop initial state/iterable/bounds, and block yield expressions. **Apply node**
  validates and applies those fields as one undoable change. Unapplied field
  values are parameters, not saved edits; selecting another node resets them.
- **Rename binding** updates the selected step and its lexical uses, including
  uses in nested blocks. Unrelated scopes, object keys, strings and comments
  are not renamed.
- Select a block (including workflow start, yield, branch or loop-body nodes)
  to append any supported step type before its final yield. Calls initially
  target an existing non-recursive helper; edit the target/arguments afterward.
- Step controls reorder within the containing block or remove a step.
  Parallel nodes add, reorder and remove branches, retaining at least two.
  Edits that break lexical dependencies, create recursion or otherwise fail
  compilation are rejected visibly, without altering the draft.
- **Parent block** navigates outward. Close/Escape dismisses the non-modal
  panel and returns focus to the diagram.

Edits patch only affected source ranges. Task/call property application
normalizes that selected statement's syntax/policy, so comments inside that
statement may be replaced; comments and formatting elsewhere are retained.
Step/branch moves exchange their statement ranges and keep intervening comments
in place. Structural changes are applied immediately and can be undone.
The compiler still does not infer tool response types or validate dynamic
object member access.

This is a structured control-flow editor, not an arbitrary dataflow-port editor.
Connections and layout follow the language, not free-form rewiring. Workflow
definitions/parameters and local iterator/state/catch names remain editable in
Source mode. No graphical position metadata or runtime is introduced.
