# Changelog

## 1.4.0

- Edit `quote` and `quotation` environments as indented paragraphs with formatting and math.
- Render chapters in the paper and outline. Preserve starred chapters, short titles and labels.
- Right-click to add an inline TODO. Follow the cursor in a collapsible task tree, jump between files and click a note to edit or delete it. Tasks use `todonotes` and appear in the PDF by default.
- Choose a filename before creating a Draw.io diagram. Paper Designer checks both the editable SVG and the generated PDF for name conflicts. Press Escape to cancel without inserting a figure.

## 1.3.0

First Visual Studio Marketplace release under `alessandro-pinto.latex-paper-designer`.

- Insert editable Draw.io diagrams alongside your paper. Save to update the preview and export a cropped PDF for LaTeX.
- Reopen a diagram by double-clicking the figure. Import existing `.drawio.svg` files from the figure picker or by dropping them into the paper.
- Check for missing or outdated diagram PDFs before compiling. A failed conversion keeps the previous PDF and stops the build.

## 1.2.1

- Preserve the paper's scroll position when applying or closing an equation.
- Read project-local style packages and render bold symbols written with `\bm`.
- Keep object selections stable after paragraph splits, flush edits before switching files and preserve complex figures as raw LaTeX.

## 1.2.0

- Added a redesigned writing workspace, an equation editor with live previews, searchable citations and threaded comments.

[Earlier development notes](https://github.com/alessandro-pinto/latex-paper-designer/blob/main/docs/history.md)
