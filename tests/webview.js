'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { findInstalledRuntime } = require('../package/extension/prosemirrorRuntime');

const extension = path.resolve(__dirname, '../package/extension');
const origin = 'https://paper.test';

function storagePath() {
  const config = process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library/Application Support')
    : process.env.APPDATA || process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return process.env.PAPER_DESIGNER_STORAGE ||
    path.join(config, 'Code/User/globalStorage/alessandro-pinto.latex-paper-designer');
}

function webviewHtml(manifest) {
  const file = path.join(extension, 'extension.js');
  const localRequire = createRequire(file);
  const vscode = { Uri: { joinPath: path.posix.join, file: name => name.replaceAll('\\', '/') } };
  const Provider = vm.runInNewContext(fs.readFileSync(file, 'utf8') + '\nPaperDesignerProvider', {
    module: {},
    require: name => name === 'vscode' ? vscode : localRequire(name),
  }, { filename: file });
  const provider = new Provider({ extensionUri: '/extension' });
  return provider.getHtml({
    cspSource: origin,
    asWebviewUri: uri => origin + uri,
  }, { manifest, dir: '/runtime' });
}

// Use the extension's own HTML, script order, CSP and module loader. The webview
// gets a synthetic paper and records outgoing messages instead of writing a file.
async function openWebview(page, model) {
  const runtime = await findInstalledRuntime(storagePath());
  if (!runtime) throw new Error('ProseMirror runtime missing. See BUILD.md for setup.');
  const html = webviewHtml(runtime.manifest);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    const [, root, ...rest] = url.pathname.split('/');
    if (root === 'runtime' && rest[0] === 'web_modules')
      return route.fulfill({ path: path.join(runtime.dir, ...rest) });
    if (root === 'extension' && rest[0] === 'media')
      return route.fulfill({ path: path.join(extension, ...rest) });
    return route.abort();
  });
  await page.addInitScript(paper => {
    window.messages = [];
    window.acquireVsCodeApi = () => ({
      getState() {},
      setState() {},
      postMessage(message) {
        window.messages.push(message);
        if (message.type === 'ready') window.postMessage({ type: 'model', model: paper });
        if (message.type === 'replaceFileBlocks') {
          const { generation, fileRelative } = message;
          if (window.failNextSave) {
            window.failNextSave = false;
            window.postMessage({ type: 'operationError', generation, fileRelative, message: 'Simulated save failure' });
          } else window.postMessage({ type: 'saved', generation, fileRelative });
        }
        if (message.type === 'runtimeError') throw new Error(message.message);
      },
    });
  }, model);
  await page.goto(origin);
  await page.waitForSelector('.ProseMirror');
}

module.exports = { openWebview, webviewHtml };
