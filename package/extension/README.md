# LaTeX Paper Designer

Edit a LaTeX paper visually in VS Code while keeping the manuscript in ordinary `.tex` files. Click an equation for a live preview, search your BibTeX entries, and attach a comment to a passage. Use **Source** to open the corresponding LaTeX.

![Paper Designer showing a sample paper, a rendered update equation, the section outline and a comment on a highlighted phrase](https://raw.githubusercontent.com/alessandro-pinto/latex-paper-designer/main/docs/editor.png)

## Get started

1. Install **LaTeX Paper Designer** by Alessandro Pinto in VS Code 1.90 or newer. The extension ID is `alessandro-pinto.latex-paper-designer`.
2. Open a trusted project folder. Right-click a `.tex` file and select **Paper Designer: Open Designer**, or run **Paper Designer: New Article** from the Command Palette.
3. Allow the first launch to download the pinned ProseMirror packages from the npm registry. They are cached in VS Code's extension storage.
4. Type `/` in an empty paragraph to insert a block. Use **Ctrl+E** or **Cmd+E** to write an equation, or click a rendered formula to edit it.
5. Choose **Build PDF** to run `latexmk` on the root document. This requires a local LaTeX distribution with `latexmk`. Set `latexPaperDesigner.latexmkPath` if needed.

If you installed the earlier local VSIX, disable or uninstall `local-research-tools.latex-paper-designer` and reload VS Code before using the Marketplace version. Both builds register the same editor and commands.

## Working with a project

- **Multiple files.** Use **Paper Designer: Set Root Document** to choose the main paper. Follow included files from the outline and file list.
- **Equations and symbols.** Define commands in your preamble, a project-local `.sty` package, or an included `.tex` file. MathJax previews common definitions and bold symbols such as `\bm{x}`. Check the compiled PDF for package-specific typesetting.
- **Citations and references.** Search project bibliography files from **References**. Compile to refresh label numbers from the auxiliary file.
- **Comments.** Select a passage and choose **Comment**. Threads live in `.paper-designer/comments.json` alongside the project.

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

## Source and backups

The designer saves edits to the LaTeX source. It understands a subset of LaTeX and keeps unsupported blocks as raw source where possible. Saving can normalize spacing. Use version control, check the first diff on a new project and avoid simultaneous changes to the same file in the source and visual editors.

Project-local backups, diagnostics and comments can contain manuscript text. Review the contents of `.paper-designer/` before sharing them.

[Example project](https://github.com/alessandro-pinto/latex-paper-designer/tree/main/examples/symbols) · [Source code](https://github.com/alessandro-pinto/latex-paper-designer) · [Report an issue](https://github.com/alessandro-pinto/latex-paper-designer/issues)
