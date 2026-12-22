# Third-Party Notices

LaTeX Paper Designer is licensed under GNU AGPL-3.0.

The extension installs the following pinned third-party runtime packages from the official npm registry into VS Code's local extension storage. These packages are not modified by Paper Designer.

- `prosemirror-model` 1.25.11 — MIT
- `prosemirror-transform` 1.12.0 — MIT
- `prosemirror-state` 1.4.4 — MIT
- `prosemirror-view` 1.42.3 — MIT
- `prosemirror-commands` 1.7.2 — MIT
- `prosemirror-keymap` 1.2.3 — MIT
- `prosemirror-history` 1.5.0 — MIT
- `prosemirror-schema-list` 1.5.1 — MIT
- `orderedmap` 2.1.1 — MIT
- `w3c-keyname` 2.2.8 — MIT
- `rope-sequence` 1.3.4 — MIT

The extension also bundles MathJax for local mathematical rendering. Its license text is retained under `media/mathjax/LICENSE.txt`.

The bundled English spelling word list is derived from the SCOWL/Hunspell `en_US` dictionary distributed by Debian. The full upstream copyright and redistribution notice is included as `media/SPELL_DICTIONARY_NOTICE.txt`.

No Texpile source code is copied into this extension. Texpile informed the architecture of the visual editor; the VS Code integration, LaTeX AST bridge, and project model in this extension are separate implementation work.
