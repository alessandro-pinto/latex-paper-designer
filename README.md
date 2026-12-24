# LaTeX Paper Designer

Edit a LaTeX paper visually in VS Code while keeping the manuscript in ordinary `.tex` files. Click an equation for a live preview, search your BibTeX entries, and attach a comment to a passage. Use **Source** to open the corresponding LaTeX.

![Paper Designer showing a sample paper, a rendered update equation, the section outline and a comment on a highlighted phrase](docs/editor.png)

## Get started

1. Install [LaTeX Paper Designer from the Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=alessandro-pinto.latex-paper-designer) in VS Code 1.90 or newer.
2. Open a trusted project folder. Right-click a `.tex` file and select **Paper Designer: Open Designer**, or run **Paper Designer: New Article** from the Command Palette.
3. Allow the first launch to download the pinned ProseMirror packages from the npm registry. They are cached in VS Code's extension storage.
4. Type `/` in an empty paragraph to insert a block. Use **Ctrl+E** or **Cmd+E** to write an equation, or click a rendered formula to edit it.
5. Choose **Build PDF** to run `latexmk` on the root document. This requires a local LaTeX distribution with `latexmk`. Set `latexPaperDesigner.latexmkPath` if needed.

You can also install from a terminal or download the VSIX from [GitHub Releases](https://github.com/alessandro-pinto/latex-paper-designer/releases/latest).

```sh
code --install-extension alessandro-pinto.latex-paper-designer
```

If you installed the earlier local VSIX, disable or uninstall `local-research-tools.latex-paper-designer` and reload VS Code before using the Marketplace version. Both builds register the same editor and commands.

## Working with a project

- **Multiple files.** Use **Paper Designer: Set Root Document** to choose the main paper. Follow included files from the outline and file list.
- **Chapters and quotes.** Edit chapter titles and quoted paragraphs directly. Use **Insert** or the slash menu to add a chapter or quote.
- **Equations and symbols.** Define commands in your preamble, a project-local `.sty` package, or an included `.tex` file. MathJax previews common definitions and bold symbols such as `\bm{x}`. Check the compiled PDF for package-specific typesetting.
- **Citations and references.** Search project bibliography files from **References**. Compile to refresh label numbers from the auxiliary file.
- **Comments.** Select a passage and choose **Comment**. Threads live in `.paper-designer/comments.json` alongside the project.
- **TODOs.** Right-click in the paper and choose **Add TODO**. The **TODOs** tab follows the cursor and groups tasks by chapter and section across files. Notes are saved as `\todo[inline]{...}` and appear in the PDF by default. See [how to hide TODOs before sharing](package/extension/README.md#todos).
- **Diagrams.** Choose **Insert → Draw.io diagram**, enter a filename such as `system-architecture`, then press Enter. Edit beside the paper and save. Double-click the figure to reopen it. Install Draw.io Integration by hediet for editing and Draw.io Desktop for PDF export. Include `\usepackage{graphicx}` in your preamble.

## Source and backups

The designer saves edits to the LaTeX source. It understands a subset of LaTeX and keeps unsupported blocks as raw source where possible. Saving can normalize spacing. Use version control, check the first diff on a new project and avoid simultaneous changes to the same file in the source and visual editors.

Project-local backups, diagnostics and comments can contain manuscript text. Review the contents of `.paper-designer/` before sharing them.

## Development

The extension is plain JavaScript in [package/extension](package/extension). See the [build and release instructions](BUILD.md) for Node.js 22 setup, tests and packaging. The [symbol example](examples/symbols) demonstrates local preamble imports. The [extension guide](package/extension/README.md) covers diagram files and macro support.

[Changelog](package/extension/CHANGELOG.md) · [Earlier development notes](docs/history.md) · [Report an issue](https://github.com/alessandro-pinto/latex-paper-designer/issues)

Licensed under [AGPL-3.0](LICENSE). See the [third-party notices](package/extension/THIRD_PARTY_NOTICES.md).
