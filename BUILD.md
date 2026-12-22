# Building LaTeX Paper Designer

Use Node.js 22, npm and Google Chrome. Run these commands from the repository root. The lockfile pins the test and VS Code packaging tools.

```sh
npm ci --ignore-scripts
export PAPER_DESIGNER_STORAGE="$PWD/node_modules/.cache/designer"
node -e 'require("./package/extension/prosemirrorRuntime").ensureRuntime(process.env.PAPER_DESIGNER_STORAGE)'
npm run package
```

The runtime installer downloads the same pinned ProseMirror packages as the extension. You can also point `PAPER_DESIGNER_STORAGE` at an existing Paper Designer storage folder containing `prosemirror-runtime`.

Run `npm test` for the tests alone. The webview tests launch Chrome and simulate VS Code messages. The symbol tests use the bundled MathJax with a Node DOM adapter. The diagram tests simulate the Draw.io executable on Unix.

The package command runs the tests and invokes `vsce` in `package/extension/`. It creates `latex-paper-designer-<version>.vsix` there. The extension manifest is `package/extension/package.json`. No transpilation or manual VSIX metadata is needed.

## Release

1. Update the extension version and [changelog](package/extension/CHANGELOG.md). Run the package command and install the VSIX in a clean VS Code profile.
2. Test opening [the sample paper](examples/symbols/main.tex), editing an equation, saving and reopening. With Draw.io Integration and Draw.io Desktop installed, insert a diagram in a new article, save a change and check the compiled PDF.
3. Push to `main` and check [Build VSIX](https://github.com/alessandro-pinto/latex-paper-designer/actions/workflows/build.yml). The build uploads a VSIX artifact.
4. Run [Publish to Visual Studio Marketplace](https://github.com/alessandro-pinto/latex-paper-designer/actions/workflows/publish.yml) on `main`, entering the exact manifest version without a leading `v`. This workflow builds, tests and publishes the artifact from the same commit.
5. Confirm the version in the Marketplace and install it in a clean VS Code profile.

The `alessandro-pinto` publisher uses [Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#_publish-with-github-actions-and-trusted-publishing) for the repository `alessandro-pinto/latex-paper-designer`, workflow `publish.yml`, with the environment field empty. Only the publication job requests an identity token.
