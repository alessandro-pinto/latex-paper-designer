# LaTeX Paper Designer 1.3.0

## Draw.io diagrams

Choose **Insert → Draw.io diagram** or type `/` in an empty paragraph and search for Draw.io. The diagram opens beside the paper. Save it with Ctrl+S or Cmd+S. Double-click the image to edit it again, or use **Edit in Draw.io** in the Object tab. The caption stays editable in the paper.

Install **Draw.io Integration** by hediet (`hediet.vscode-drawio`) in VS Code for editing and **Draw.io Desktop** for PDF export. If the extension cannot find Desktop, set `latexPaperDesigner.drawioPath` in User Settings to the full path of the executable. Use `\usepackage{graphicx}` in the paper's preamble. New Article includes it.

Paper Designer creates `figures/diagram.drawio.svg` and generates `figures/diagram.drawio.pdf`. Later diagrams get numbered filenames. The figure uses standard LaTeX.

```latex
\begin{figure}[t]
\centering
\includegraphics[width=0.8\linewidth]{figures/diagram.drawio.pdf}
\caption{Diagram}
\label{fig:diagram}
\end{figure}
```

You can also choose an existing `.drawio.svg` with **Insert → Figure** or drop it into the paper. Edit the project copy inside `figures/`. While the designer is open, saving the SVG updates its preview and regenerates its PDF. **Build PDF** checks for missing or outdated diagram PDFs before starting LaTeX. If export fails, the previous PDF is kept and the build stops. Correct the problem and retry **Build PDF**.

Keep both files in version control. Collaborators can compile the paper using the generated PDFs with ordinary LaTeX, without Draw.io or shell escape. Removing a figure from the paper leaves its files in place.

## What changed in 1.2.1

- Paper Designer reads project-local `.sty` packages and previews bold symbols written with `\bm`. See [Project symbols](#project-symbols).
- Applying or closing an equation returns focus without scrolling the paper. The editor renders the changed formula immediately, and tall previews scroll inside the dialog.
- Switching files from the sidebar, outline or comments sends pending edits before loading the next file.
- Splitting a paragraph keeps the Object panel linked to the correct block after autosave. A failed save can be retried without another edit.
- Equations inside theorems keep their labels. The theorem inspector uses a label at the start of the environment.
- Figures with multiple images or unsupported content stay editable as raw LaTeX so that saving another part of the paper preserves the complete figure.

## Project symbols

Use your existing `\usepackage{preamble}` in the root document. For example, `preamble.sty` can contain the following definitions.

```latex
\RequirePackage{amsmath,bm}
\newcommand{\dom}[1]{\text{Dom}(#1)}
\newcommand{\vx}{\bm{x}}
\newcommand{\ie}{\emph{i.e.}}
```

Write `$\dom{f}$` or `$\vx_i$` in the paper. The preview uses MathJax's `\boldsymbol` for `\bm`. Keep the `bm` package for the PDF. Simple text shortcuts such as `\ie` and `\newcommand{\now}{\textsc{now}}` display with their text formatting in prose. The source keeps the macro calls.

You can also put definitions in `preamble.tex` or `symbol.tex` and use `\input{preamble}` or `\input{symbol}` before `\begin{document}`. The filename has no special meaning. Paper Designer follows nested `\input`, `\include`, `\usepackage` and `\RequirePackage` declarations. Save a discovered file to refresh previews. Use **Refresh** after adding a previously missing file.

Preview support covers simple `\newcommand`, `\renewcommand` and `\providecommand` definitions with up to nine required arguments. Optional defaults, conditional TeX code and arbitrary system packages are outside the preview's scope. Use **Build PDF** to check the final typesetting.

## What changed in 1.2.0

- Light writing workspace with a document bar, grouped toolbar, and separate Comments, Object, and Page tabs.
- Bibliography search across project .bib files, multiple reference selection, editable citation commands, and author/year chips. Click a citation to reopen its picker.
- Comments compose and reply directly in the sidebar. Select text for a floating comment action. Resolve, show resolved threads, and reopen them in place. Existing project comment files remain readable.
- One equation editor for insertion and editing, with highlighted LaTeX, a live MathJax preview, templates, command completion, and project macros. Click a formula to edit it.
- Cmd/Ctrl+E opens the equation editor. Cmd/Ctrl+Shift+C opens bibliography search. Cmd/Ctrl+Alt+M adds a comment. Typing `$`, `\(`, or `\[` opens the corresponding equation editor. Escape restores a typed delimiter when insertion is canceled.
- The v1.1.3 source-line parsing fix is included.

The interface uses the existing ProseMirror document schema. MathJax remains the renderer for project-defined math macros. Citation selections serialize to the selected LaTeX citation command. Comments remain in the existing `.paper-designer/comments.json` format.


## What changed in 1.1.3

- Wrapped LaTeX source lines appear as one editable paragraph. Blank lines separate paragraphs, including inside list items, and `\\` still creates a line break within the paragraph.

## What changed in 1.1.2

- The live ProseMirror editor now creates the actual `.paper` wrapper targeted by the width setting, so changing paper width visibly resizes the title and editing surface.
- Example and Remark now retain distinct built-in identities and display names; both are available directly from the Add and slash menus.

## What changed in 1.1.1

- Paper width now applies directly, including widths larger than the middle viewport (with horizontal scrolling).
- The equation editor's live MathJax preview now receives and renders the current LaTeX source correctly.

## What changed in 1.1.0

- **ProseMirror restored.** The source-preserving CodeMirror prototype has been
  retired. The visual editor is again based on the proven 0.9.36 ProseMirror
  implementation.
- **All mature 0.9 features retained.** Multi-file navigation, comments,
  citations, project macros and theorem definitions, the equation editor,
  slash insertion, cursor-position block insertion, font controls, resizable
  panes, protected-object safety checks, diagnostics, and deletion viewport
  restoration remain available.
- **Upgrade-safe release number.** Version 1.1.0 installs over the 1.0.x
  prototype without requiring a manual downgrade.

## What changed in 0.9.36

- **Deletion no longer jumps the editor.** Delete operations carry an explicit refresh reason and the nearest surviving sibling. After rebuilding the ProseMirror document, the editor selects the start of the next sibling—or the end of the previous sibling—while restoring the exact previous scroll position.
- **Predictable caret fallback.** If the deleted object has no sibling, the selection collapses at the former object position rather than restoring the deleted node's old selection range.
- **Other refresh behavior is unchanged.** Ordinary edits and external refreshes retain the existing cursor-relative viewport anchoring; the absolute-scroll rule applies only to confirmed object deletion.

## What changed in 0.9.35

- **Font controls now affect the live editor.** Font family and size are applied directly to the actual ProseMirror surface (`.pm-host` / `.ProseMirror`) rather than an obsolete `.paper` container. Body paragraphs, lists, theorem text, and headings now change together.
- **Immediate size preview.** The paper updates while the font-size number is typed or adjusted; the validated 10–32 px value is persisted when the control is committed.
- **Regression coverage for the live DOM.** Tests now require both typography variables on the selectors that `buildCenter()` actually creates.

## What changed in 0.9.34

- **Independent paper font size.** The right panel now has an **Editor → Paper font size (px)** control. It adjusts the paper body from 10–32 px and scales titles, headings, captions, algorithms, tables, and mathematics with it; the left panel, right panel, and toolbar remain at the VS Code UI size.
- **Font-preference error fixed.** Paper appearance is now saved in extension-owned persistent storage instead of attempting to write an unregistered VS Code setting. Changing either font control no longer produces a `message-setEditorFont` diagnostic.
- **Adjustable white paper.** The central paper stays white and its width can be tuned independently and is remembered across sessions.
- **Polished authoring dialogs.** Citation search and equation editing use the richer prototype-style interfaces, including citation metadata, live math preview, basic syntax diagnostics, highlighting, and command completion.
- **Shared across papers.** Font family and size update all open Paper Designer tabs and survive VS Code restarts without changing the LaTeX source.

## What changed in 0.9.33

- **Independent paper font.** The right panel now includes an **Editor → Paper font** selector with Georgia, Times New Roman, Palatino, Charter, system serif/sans-serif, and the configured VS Code editor font.
- **VS Code-native interface typography.** The toolbar and both side panels inherit VS Code's UI font independently of the selected paper font.
- **Font-family persistence (repaired in 0.9.34).** v0.9.33 introduced persistence through a VS Code setting; v0.9.34 replaces that path with reliable extension-owned storage.


## What changed in 0.9.32

- **True cursor-position insertion.** Block additions use the live ProseMirror position. At the start or end of a paragraph they insert on that boundary; in the middle they split the paragraph and insert between the two text halves; an empty paragraph is replaced by the new block.
- **Slash insertion palette.** Type `/` in an empty paragraph to open a searchable **Insert at cursor** menu for sections, theorem-like blocks, equations, tables, figures, raw LaTeX, and inline objects. The existing `\\(` inline-math shortcut remains unchanged and conflict-free.
- **Figures use the same anchor.** The native Figure picker retains the cursor anchor while the file dialog is open instead of appending the figure at the end of the file.


## What changed in 0.9.31

- **Subsection insertion fixed for multi-file papers.** **+ Add → Subsection** now inserts into the physical `.tex` file currently open in the designer, even when no block is selected, instead of silently falling back to the root file.
- **Subsubsection menu command.** **+ Add → Subsubsection** creates a level-3 heading serialized as `\\subsubsection{...}`.
- **Safe, visible insertion.** Pending prose edits are saved before insertion, and the newly created heading is selected after the editor refreshes. New headings use level-appropriate placeholders: “New Section,” “New Subsection,” or “New Subsubsection.”


## What changed in 0.9.30

- **Resizable three-pane layout.** Drag either vertical divider to resize the left Document/Files pane, central editor, or right Properties/Comments pane.
- **Persistent widths.** Chosen side-pane widths survive editor redraws and are restored from the VS Code webview state.
- **Safe limits and accessibility.** The editor retains a useful minimum width, side panes cannot accidentally collapse, and focused dividers can be resized with Left/Right Arrow (or Shift+Arrow for larger steps).


## What changed in 0.9.29

- **Literal-dollar round trip.** LaTeX such as `\$10` is displayed as `$10` in ordinary prose and serializes back to `\$10`, rather than becoming an unmatched math delimiter.
- **Safe visual entry.** Typing a dollar amount such as `$10` directly in the visual editor now writes valid LaTeX as `\$10`. Actual inline-math nodes continue to serialize with their proper math delimiters.


## What changed in 0.9.28

- **Clickable input/include blocks.** Click a rendered `\\input{...}` or `\\include{...}` block in the paper to open that physical `.tex` file in the designer, just as you can from the Files panel.
- **Safe navigation.** Pending visual-editor changes are saved before the file switch, and the extension resolves the destination from its trusted project model rather than accepting a filesystem path from the webview.
- **Clear unresolved behavior.** An include that cannot be resolved stays visible and reports the problem instead of silently doing nothing.


## What changed in 0.9.26

- **Keyboard deletion for protected objects.** Pressing Delete or Backspace while an Algorithm, Table, or Raw LaTeX Block is selected now routes through the same explicit, confirmed `deleteBlock` command as **Properties → Delete Object**.
- **Safety guard remains fail-closed.** Generic ProseMirror synchronization still cannot make source-preserving objects disappear. Only an explicit deletion operation is authorized to remove them.
- **No accidental-source-loss relaxation.** The source-preservation and serialization guards, diagnostics, and rotating backups remain unchanged.


## What changed in 0.9.25

- **Consecutive UID-shift false-positive fix.** Protected objects are now matched by exact type + preserved LaTeX source before any UID fallback. This prevents a run of position-derived UIDs shifted by one from cross-matching neighbouring raw/comment blocks.
- **Intentional edits still work.** After unchanged source objects have been consumed, same type + UID remains as a fallback for a protected object whose LaTeX was intentionally edited in place.
- **Deletion detection remains strict.** Matching is still one-to-one and multiplicity-aware, so a shifted neighbouring object cannot hide genuine loss of a protected table, algorithm, or raw-LaTeX block.


## What changed in 0.9.24

- **Safety-check false-positive fix.** Source-preserving tables, algorithms, and raw-LaTeX blocks are no longer considered lost merely because an unrelated edit changes their position-derived project UID.
- **Two-pass protected-object matching.** The guard first matches same type + UID (which still permits intentional in-place edits), then matches any remaining objects by same type + exact preserved LaTeX source. Matching consumes occurrences, so duplicate identical protected objects remain multiplicity-safe.
- **No relaxation of the write guard.** A genuinely missing protected object is still blocked before the `.tex` file is changed, and the independent serialization check remains active.

## What changed in 0.9.23

- **Double-bracket MathJax compatibility.** The bundled MathJax preview now defines `\llbracket` and `\rrbracket` as math-open/math-close aliases for Unicode `⟦` and `⟧`. This lets project macros such as `\newcommand{\semantics}[1]{\llbracket #1 \rrbracket}` render correctly while leaving the original LaTeX untouched.
- **Centralized compatibility table.** Preview-only MathJax aliases live in `mathjaxCompat.js` under `PAPER_DESIGNER_MATHJAX_MACROS`, separate from project-discovered `\newcommand` definitions, so future compatibility shims remain explicit and removable.

## What changed in 0.9.22

- **Recursive preamble definition discovery.** A conventional `\input{preamble}` or `\include{preamble}` before `\begin{document}` is now followed recursively. Nested definition files can declare `\newtheorem`, `\newtheorem*`, `\newcommand`, `\renewcommand`, and `\providecommand` constructs used by the paper.
- **Definition files remain definition files.** Preamble dependencies contribute to the theorem and MathJax macro registries but are not inserted into the visual paper body or shown as fake body content.
- **Live registry refresh.** Saving a discovered preamble/definition file triggers a project reload so theorem choices and math macro rendering update without moving declarations into `main.tex`. Editing the root preamble through Paper Designer does the same.

## What changed in 0.9.21

- **Project-defined theorem environments.** Paper Designer discovers `\newtheorem` and `\newtheorem*` declarations, including shared-counter and within-counter forms. Environments such as `\newtheorem{property}[theorem]{Property}` are parsed and edited as first-class theorem-like objects across included files. The Environment type selector is populated from the project theorem registry.
- **Native small caps.** `\textsc{...}` is now a real ProseMirror formatting mark, renders as small caps, round-trips back to `\textsc`, and has an **SC** toolbar control.
- **Project math macros.** Straightforward `\newcommand`, `\renewcommand`, and `\providecommand` definitions with zero to nine required arguments are discovered and supplied to MathJax previews without expanding or rewriting the source. For example, `\semantics{P}` remains exactly `\semantics{P}` in the `.tex` file while rendering from its project definition. Macros with optional default arguments are deliberately left unsupported rather than approximated incorrectly.
- **Inline Raw LaTeX.** **Add → Raw LaTeX** now inserts an inline raw-LaTeX node at the cursor (Cmd/Ctrl+Shift+L). The previous block behavior remains available as **Add → Raw LaTeX Block**.
- **Source-first design.** User definitions are used only to improve structure and preview rendering; the original preamble definitions and macro calls remain the source of truth. Existing safety checks, diagnostics, and rotating backups remain enabled.


## What changed in 0.9.20

- **Actionable diagnostic reports.** Any blocked safety save or editor exception now creates a local Markdown incident report under `.paper-designer/diagnostics/`. Nothing is transmitted automatically.
- **One-click access.** Error notifications and the in-editor error dialog include **Open Report** / **Open diagnostic report** actions. The command palette also provides **Paper Designer: Open Diagnostics Folder**.
- **Useful debugging context.** Reports include the extension/VS Code/platform versions, error stack, incident ID, triggering editor message summary, recent editor-event history, source hashes/sizes, protected-object inventories, and the exact missing source-preserving object when a safety invariant fires.
- **Path redaction.** Project and home-directory prefixes in diagnostic stacks/event history are redacted before the report is written.
- **Bounded storage.** The latest 30 diagnostic reports are retained per project.

## 0.9.19: data-loss protection

- **Critical table data-loss fix.** Tables survive the ProseMirror → LaTeX synchronization path; 0.9.18 omitted the reverse mapping and could remove tables after an unrelated edit.
- **Fail-closed source protection.** Generic editor synchronization is rejected if a source-preserving table, algorithm, or raw-LaTeX block unexpectedly disappears. Explicit deletion still uses the confirmed Delete Object action.
- **Independent serialization guard.** Before writing a `.tex` file, Paper Designer verifies that source-preserving blocks are present verbatim in the serialized output.
- **Rotating source backups.** Before a changed `.tex` file is written, its previous contents are snapshotted under `.paper-designer/backups/`.

## 0.9.17: selectable theorem-like environments

The heading of a theorem-like environment is now an explicit selection handle. Click **Theorem**, **Lemma**, **Proposition**, **Definition**, and similar headings to select the entire environment. The Properties panel then exposes the environment-level fields, including **Environment type**, **Name / optional title**, and **Label**. Clicking or selecting text in the body still edits/selects the body normally.

This fixes the 0.9.16 regression where the non-editable theorem heading could leave ProseMirror with a nearby text selection instead of selecting the containing environment.

## 0.9.16: keyboard math and semantic copy/paste

Inline mathematics no longer requires a toolbar click. Inside normal prose you can either:

- press **Cmd/Ctrl+Shift+M**; or
- type `\(`. Paper Designer recognizes that delimiter and immediately opens the inline-math editor.

Copy/paste now preserves semantic inline mathematics inside Paper Designer. Rich clipboard data carries math nodes explicitly, and the plain-text fallback recognizes both `\(...\)` and `$...$` so pasted formulas do not turn into escaped literal LaTeX such as `\textbackslash{}`. References, citations, labels, and raw inline LaTeX also carry semantic clipboard metadata.

A structured visual editor for native LaTeX projects inside VS Code, using a real ProseMirror editing surface.

## What changed in 0.9.18

- **Visual tables.** `table`, `table*`, `tabular`, `tabular*`, `tabularx`, and `longtable` are now recognized as first-class table objects instead of raw LaTeX blocks.
- Existing table source is preserved exactly on round-trip, including `booktabs`, custom column types, `\multicolumn`, and package-specific commands.
- The visual editor renders a paper-like grid preview, including inline mathematics and basic text styling inside cells. Common `booktabs`/horizontal-rule commands are omitted from cell text.
- Click selects the table; double-click or **Edit table LaTeX** opens the full source editor. **+ Add → Table** inserts a starter table.


## What changed in 0.9.16

- **Keyboard-first inline math.** Press **Cmd/Ctrl+Shift+M** anywhere in prose to insert inline mathematics. You can also simply type `\(`; Paper Designer recognizes the LaTeX opening delimiter and immediately opens the compact math editor.
- **Semantic math copy/paste.** Copying visual prose now carries inline math as semantic ProseMirror nodes instead of flattening formulas to literal text. Pasting back into Paper Designer preserves the formulas.
- **LaTeX-aware plain-text fallback.** If rich clipboard metadata is unavailable, pasted `\(...\)` and `$...$` expressions are recognized and converted back into inline-math nodes rather than later serializing as `\textbackslash{}` / escaped braces.
- **Semantic inline clipboard metadata.** References, citations, labels, and raw inline LaTeX also carry structured clipboard attributes.
- Existing local live spell checking from 0.9.14 remains enabled and fully local.

## What changed in 0.9.11

- Clicking a comment thread now jumps to its exact anchored text, switching to the owning `.tex` file when necessary.
- Commented text is highlighted with a ProseMirror inline decoration; the active comment uses a stronger highlight.
- The selected comment card is highlighted in the side rail and remains associated with the visible source range.
- Comment navigation uses ProseMirror selections/decorations only; it does not mutate source text.


## What changed in 0.9.10

- **Paragraph selection no longer de-renders inline math.** Selection highlighting now uses a ProseMirror `Decoration` rather than directly adding/removing CSS classes on ProseMirror-owned paragraph DOM. This prevents ProseMirror's DOM observer from reparsing MathJax-generated SVG as literal `\(...\)` text.

This release focuses on algorithm calls, reliable inline-math editing, and large-document responsiveness:

- **`\Call` in algorithms.** `\Call{Function}{args}` is rendered as a function call both as a pseudocode statement and when it occurs inside algorithm mathematics. For the MathJax preview only, algorithmic `\Call` is translated to an equivalent `\operatorname{Function}(args)` expression; the LaTeX source is never rewritten.
- **Inline math uses a real ProseMirror NodeView.** Clicking an inline formula selects the actual ProseMirror math node, and double-clicking it opens the compact TeX editor. This remains reliable after MathJax has replaced the node's visible contents.
- **Incremental/lazy mathematics.** Ordinary prose typing no longer asks MathJax to re-typeset the entire document. Paper Designer tracks which formulas have actually changed and typesets only those formulas. Off-screen math is deferred until it approaches the visible viewport.
- **Less aggressive source synchronization.** ProseMirror-to-LaTeX synchronization is debounced to 900 ms instead of 280 ms, so a long physical `.tex` file is not serialized/saved repeatedly while the user is continuously typing. Cmd/Ctrl+S flushes pending ProseMirror changes immediately.
- **Smaller project model messages.** The left DOCUMENT pane now receives only section-outline records rather than a decorated duplicate of every object in the project. The current physical file remains the only full structured document sent to ProseMirror.


## Editing behavior

Because the editing surface is ProseMirror, normal word-processor behavior is handled by ProseMirror rather than custom DOM code. In particular:

- Backspace at the start of a paragraph joins it with the previous compatible paragraph.
- Delete at the end of a paragraph can join forward.
- Enter splits paragraphs.
- Cmd/Ctrl+B and Cmd/Ctrl+I toggle bold and emphasis marks.
- Undo/redo uses ProseMirror history.
- `itemize` and `enumerate` use ProseMirror list nodes and list commands.
- Enter splits list items.
- Tab / Shift-Tab indent and outdent list items.
- Copy/paste, selection, and cursor movement are provided by ProseMirror.

## LaTeX model

The `.tex` files remain the source of truth. Paper Designer parses each physical LaTeX file to a structured AST, converts the selected file to a ProseMirror document, and serializes ProseMirror transactions back to the owning `.tex` file.

Supported visual structures include:

- paragraphs;
- `section`, `subsection`, `subsubsection`, `paragraph`, and `subparagraph`;
- theorem-like environments including theorem, definition, lemma, proposition, corollary, example, remark, proof, assumption, axiom, conjecture, and claim;
- `itemize` and `enumerate`;
- inline and display mathematics, including AMS multi-line environments;
- algorithms and algorithmic pseudocode blocks;
- figures;
- labels and references;
- BibTeX citations;
- raw-LaTeX fallback blocks/chips for unsupported constructs;
- recursive `input` and `include` projects.

Unknown LaTeX is preserved rather than discarded.

## Multi-file projects

Open the root document (for example `main.tex`) with **Reopen Editor With... -> LaTeX Paper Designer**. Paper Designer follows recursive `input` and `include` statements and provides a project-wide outline, label index, bibliography index, and file navigator.

Each physical `.tex` file has its own ProseMirror document when selected. This keeps source ownership unambiguous.

If root detection is ambiguous, run **Paper Designer: Set Root Document**.

## Mathematics

Math is represented as semantic ProseMirror nodes and rendered with the bundled MathJax runtime. Double-click a math node to edit its native LaTeX source.

For an AMS environment such as:

```latex
\begin{align}
a &= b + c, \\
\label{eq:first}
d &= e + f.
\label{eq:second}
\end{align}
```

Paper Designer preserves the complete `align` environment and all row labels in the source while giving MathJax the actual `align` wrapper for the preview.

## Algorithms

Common algorithm floats and algorithmic pseudocode are represented as atomic Algorithm nodes. Paper Designer deliberately does not attempt to normalize the package-specific command language: the complete original environment is retained exactly when the file is saved. Double-click the Algorithm card or use **Edit algorithm LaTeX** to edit its source.

## Figures

Figures remain native LaTeX figure objects. Paper Designer resolves root-relative figure paths such as:

```latex
\includegraphics{figures/architecture}
```

and project `graphicspath` declarations. Drag/drop or the figure command can add files to the project `figures/` directory.

## References and citations

The reference picker indexes project labels. If the compiled `.aux` exists, displayed reference numbers use LaTeX's actual numbering.

The citation picker discovers files declared using `bibliography` / `addbibresource` and conventional files such as `references.bib`, `bibliography.bib`, and `refs.bib`.

## Comments

Comments are anchored to an actual ProseMirror text selection, so a comment can refer to a few selected words rather than an entire paragraph. Threads are stored outside LaTeX in:

```text
.paper-designer/comments.json
```

Comments support replies, resolve/reopen, and deletion.

## Rendering

**Render PDF** invokes `latexmk` on the root document. Configure the executable with:

```json
"latexPaperDesigner.latexmkPath": "latexmk"
```

## ProseMirror runtime

Paper Designer uses the pinned ProseMirror runtime installed in VS Code's extension storage. The toolbar shows a visible **ProseMirror** badge only after the real `EditorState`/`EditorView` has initialized. Runtime problems are reported in **View -> Output -> LaTeX Paper Designer**.

The command **Paper Designer: Install/Repair ProseMirror Runtime** deletes and reinstalls the local runtime.

## License

LaTeX Paper Designer is licensed under **GNU AGPL-3.0**.

ProseMirror and its runtime dependencies are third-party packages under their respective permissive licenses (primarily MIT); see `THIRD_PARTY_NOTICES.md`.


## V0.9.10 — stable paragraph selection and inline math

Inline mathematics now uses a stable atomic ProseMirror NodeView. Selection-only transactions do not repaint formulas, dirty MathJax work is accumulated instead of canceled, and inline math can be edited by double-click, the Properties **Edit TeX** action, or Enter while a formula is selected.


## Inserting inline mathematics

Paper Designer can now create new inline equations, not only edit existing ones. Place the caret inside a paragraph or heading (or select text to turn it into math) and use the **xᵢ** toolbar button or **+ Add → Inline Math**. Enter the TeX body without delimiters; Paper Designer inserts a semantic inline-math ProseMirror node and serializes it as native inline LaTeX.

### Change block type visually

The Properties panel can now convert compatible structured blocks without opening raw LaTeX:

- `theorem` ↔ `lemma` ↔ `definition` ↔ `proposition` ↔ `corollary` ↔ `example` ↔ `remark` ↔ `proof` and other common theorem-like environments;
- `section` ↔ `subsection` ↔ `subsubsection` ↔ `paragraph` ↔ `subparagraph`.

The conversion keeps the block contents, label, optional theorem title, comments, and position in the document.
