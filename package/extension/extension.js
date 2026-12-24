'use strict';

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const cp = require('child_process');
const crypto = require('crypto');
const { commandForLevel, isQuote } = require('./media/latex');
const { parseLatexFile, collectLabels, extractGraphicPaths } = require('./parser');
const { serializeFile, serializeBlocks, replaceMetadataCommand } = require('./serializer');
const { buildProject, flattenVisual, todoFiles, todoPreamble, findBlock, newUid, reanchorComments, projectRelative, walkBlocks, assignUids, replaceEditorBlocks } = require('./projectModel');
const { loadComments, saveComments, newThread } = require('./comments');
const { readAuxLabels } = require('./referenceResolver');
const { loadBibliography } = require('./bibliography');
const { ensureRuntime, findInstalledRuntime, invalidateRuntime } = require('./prosemirrorRuntime');
const { assertSourcePreservingBlocksRetained, assertSerializedSourcePreserved } = require('./sourceSafety');
const { writeDiagnosticReport, summarizeMessage } = require('./diagnostics');
const { PAPER_DESIGNER_MATHJAX_MACROS } = require('./mathjaxCompat');
const { insertBlockAtAnchor } = require('./blockInsertion');
const { createDiagram, promptForDiagram, diagramPaths, projectDiagrams, sourceStat, desktopCommand, ensureDiagramPdf } = require('./drawioSupport');

const VIEW_TYPE = 'latexPaperDesigner.editor';

function activate(context) {
  const output = vscode.window.createOutputChannel('LaTeX Paper Designer');
  context.subscriptions.push(output);
  const provider = new PaperDesignerProvider(context, output);
  context.subscriptions.push(vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
    webviewOptions: { retainContextWhenHidden: true },
    supportsMultipleEditorsPerDocument: false
  }));

  context.subscriptions.push(vscode.commands.registerCommand('latexPaperDesigner.addTodo', () => {
    const panel = Array.from(provider.panels).find(panel => panel.active);
    if (panel) return panel.webview.postMessage({ type: 'addTodo' });
  }));

  context.subscriptions.push(vscode.commands.registerCommand('latexPaperDesigner.openDesigner', async resource => {
    const uri = resource instanceof vscode.Uri ? resource : vscode.window.activeTextEditor?.document.uri;
    if (!isTexUri(uri)) return vscode.window.showErrorMessage('Open a .tex file first.');
    const root = await resolveRootUri(uri, true);
    await vscode.commands.executeCommand('vscode.openWith', root || uri, VIEW_TYPE);
  }));

  context.subscriptions.push(vscode.commands.registerCommand('latexPaperDesigner.newArticle', async () => {
    const base = vscode.workspace.workspaceFolders?.[0]?.uri;
    const uri = await vscode.window.showSaveDialog({
      defaultUri: base ? vscode.Uri.joinPath(base, 'paper.tex') : undefined,
      filters: { LaTeX: ['tex'] }, saveLabel: 'Create Article'
    });
    if (!uri) return;
    await vscode.workspace.fs.writeFile(uri, Buffer.from(defaultArticleTemplate(), 'utf8'));
    await vscode.commands.executeCommand('vscode.openWith', uri, VIEW_TYPE);
  }));

  context.subscriptions.push(vscode.commands.registerCommand('latexPaperDesigner.setRootDocument', async resource => {
    const baseUri = resource instanceof vscode.Uri ? resource : vscode.window.activeTextEditor?.document.uri;
    const folder = baseUri ? vscode.workspace.getWorkspaceFolder(baseUri) : vscode.workspace.workspaceFolders?.[0];
    const picks = await vscode.window.showOpenDialog({ defaultUri: folder?.uri, canSelectMany: false, canSelectFiles: true, filters: { LaTeX: ['tex'] }, openLabel: 'Set Root Document' });
    if (!picks?.length || !folder) return;
    const rel = projectRelative(folder.uri.fsPath, picks[0].fsPath);
    await vscode.workspace.getConfiguration('latexPaperDesigner', folder.uri).update('rootDocument', rel, vscode.ConfigurationTarget.WorkspaceFolder);
    vscode.window.showInformationMessage(`Paper Designer root set to ${rel}.`);
  }));

  context.subscriptions.push(vscode.commands.registerCommand('latexPaperDesigner.renderPdf', async resource => {
    const uri = resource instanceof vscode.Uri ? resource : vscode.window.activeTextEditor?.document.uri;
    if (!isTexUri(uri)) return vscode.window.showErrorMessage('Open a .tex file first.');
    const root = await resolveRootUri(uri, false) || uri;
    await renderPdf(root, output, false);
  }));

  context.subscriptions.push(vscode.commands.registerCommand('latexPaperDesigner.installProseMirrorRuntime', async () => {
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Paper Designer: installing local ProseMirror runtime…', cancellable: false }, async progress => {
        progress.report({ message: 'Downloading official npm packages…' });
        await invalidateRuntime(context.globalStorageUri.fsPath);
        await ensureRuntime(context.globalStorageUri.fsPath, output, true);
      });
      vscode.window.showInformationMessage('Paper Designer ProseMirror runtime installed locally. Reopen the designer if it is already open.');
    } catch (err) {
      output.appendLine(`[ProseMirror] ${err?.stack || err}`);
      vscode.window.showErrorMessage(`Could not install ProseMirror runtime: ${err?.message || err}`);
    }
  }));


  context.subscriptions.push(vscode.commands.registerCommand('latexPaperDesigner.openDiagnostics', async resource => {
    const uri = resource instanceof vscode.Uri ? resource : vscode.window.activeTextEditor?.document.uri;
    let rootDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (isTexUri(uri)) {
      const root = await resolveRootUri(uri, false) || uri;
      rootDir = path.dirname(root.fsPath);
    }
    if (!rootDir) return vscode.window.showInformationMessage('Open a Paper Designer project first.');
    const dir = path.join(rootDir, '.paper-designer', 'diagnostics');
    if (!fs.existsSync(dir)) return vscode.window.showInformationMessage('No Paper Designer diagnostic reports have been generated for this project.');
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(dir));
  }));

}

class PaperDesignerProvider {
  constructor(context, output) { this.context = context; this.output = output; this.panels = new Set(); }

  async resolveCustomTextEditor(document, panel) {
    this.panels.add(panel);
    const rootUri = await resolveRootUri(document.uri, false) || document.uri;
    const rootDir = path.dirname(rootUri.fsPath);
    await vscode.workspace.fs.createDirectory(this.context.globalStorageUri);
    let pmRuntime = await findInstalledRuntime(this.context.globalStorageUri.fsPath);
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.context.extensionUri, this.context.globalStorageUri, vscode.Uri.file(rootDir), ...(vscode.workspace.workspaceFolders || []).map(f => f.uri)]
    };
    // IMPORTANT: do not assign webview.html until after onDidReceiveMessage
    // has been registered. Otherwise a fast webview can post its one-shot
    // `ready` message before the extension is listening, leaving the editor
    // permanently on the loading screen.

    let project = null;
    let editingFilePath = path.resolve(document.uri.fsPath);
    let comments = [];
    let internalWrite = 0;
    let disposed = false;
    let messageQueue = Promise.resolve();
    let externalRefreshTimer = null;
    const drawioTimers = new Map();
    const syncDiagram = async (pair, refresh) => {
      try {
        if (refresh && !disposed) {
          const block = { path: pair.relative };
          const previewUri = await resolveFigurePreview(block, project, this.context.globalStorageUri.fsPath);
          if (!disposed) panel.webview.postMessage({ type: 'drawioPreview', path: pair.relative, previewUri });
        }
        await updateDiagramPdf(pair, rootUri, refresh);
      } catch (err) {
        this.output.appendLine(`[Draw.io] ${pair.relative}: ${err.message}`);
        vscode.window.showErrorMessage(`Could not update ${pair.relative}. ${err.message} Retry with Build PDF.`);
      }
    };
    const scheduleDiagram = uri => {
      if (!project || disposed || !uri.fsPath.endsWith('.drawio.svg')) return;
      const pair = projectDiagrams(project).get(path.resolve(uri.fsPath));
      if (!pair) return;
      clearTimeout(drawioTimers.get(pair.source));
      drawioTimers.set(pair.source, setTimeout(() => {
        drawioTimers.delete(pair.source);
        void syncDiagram(pair, true);
      }, 200));
    };
    const recentEvents = [];
    const trace = (event, detail = '') => {
      recentEvents.push({ time: new Date().toISOString(), event: String(event || ''), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
      if (recentEvents.length > 100) recentEvents.splice(0, recentEvents.length - 100);
    };
    trace('editor-open', projectRelative(rootDir, document.uri.fsPath));

    const reportIncident = async ({ phase, error, file, currentText, proposedText, beforeBlocks, afterBlocks, message }) => {
      try {
        const report = await writeDiagnosticReport({
          rootDir: project?.rootDir || rootDir,
          extensionDir: this.context.extensionPath,
          extensionVersion: this.context.extension?.packageJSON?.version || 'unknown',
          vscodeVersion: vscode.version,
          phase,
          error,
          fileRelative: file?.relative || message?.fileRelative || (project ? projectRelative(project.rootDir, editingFilePath) : ''),
          rootRelative: project?.rootPath ? projectRelative(project.rootDir, project.rootPath) : path.basename(rootUri.fsPath),
          currentText,
          proposedText,
          beforeBlocks,
          afterBlocks,
          message,
          recentEvents
        });
        this.output.appendLine(`[diagnostic] ${report.incidentId} ${phase}: ${report.relative}`);
        trace('diagnostic-created', `${report.incidentId} ${report.relative}`);
        return report;
      } catch (reportError) {
        this.output.appendLine(`[diagnostic] FAILED to create report: ${reportError?.stack || reportError}`);
        return null;
      }
    };

    const notifyIncident = (error, report, title = 'LaTeX Paper Designer error') => {
      const suffix = report ? ` Diagnostic ${report.incidentId} was saved locally.` : ' Diagnostic report creation also failed; see the Output channel.';
      const actions = report ? ['Open Report', 'Reveal Report', 'Open Output'] : ['Open Output'];
      vscode.window.showErrorMessage(`${title}: ${error?.message || error}.${suffix}`, ...actions).then(async action => {
        if (action === 'Open Report' && report) await vscode.window.showTextDocument(vscode.Uri.file(report.path), { preview: false });
        else if (action === 'Reveal Report' && report) await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(report.path));
        else if (action === 'Open Output') this.output.show(true);
      });
    };

    const readSource = async filePath => {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
      return { text: doc.getText(), version: doc.version };
    };
    const exists = async p => { try { await fsp.access(p); return true; } catch (_) { return false; } };

    const reload = async () => {
      try {
        project = await buildProject(rootUri.fsPath, readSource, exists);
        comments = await loadComments(project.rootDir, async p => (await fsp.readFile(p)).toString('utf8'));
        comments = reanchorComments(project, comments);
        await postModel();
      } catch (err) {
        this.output.appendLine(`[reload] ${err?.stack || err}`);
        trace('reload-error', err?.message || String(err));
        const report = await reportIncident({ phase:'reload', error:err, message:{type:'reload'} });
        notifyIncident(err, report, 'Paper Designer reload failed');
        panel.webview.postMessage({ type: 'fatal', message: err?.message || String(err), incidentId: report?.incidentId, reportRelative: report?.relative });
      }
    };

    const postModel = async (operation = null) => {
      if (!project || disposed) return;
      refreshProjectDerived(project);
      // The left pane is an outline, not a second copy of the whole paper.
      // Sending/decorating every object twice was expensive for large papers.
      const blocks = flattenVisual(project)
        .filter(b => b.type === 'section' && Number(b.level ?? 1) <= 3)
        .map(b => ({ type:'section', uid:b.uid, fileRelative:b.fileRelative, level:b.level, command:b.command, title:b.title }));
      if (!project.files.has(path.resolve(editingFilePath))) editingFilePath = project.rootPath;
      const editingFile = project.files.get(path.resolve(editingFilePath)) || project.rootFile;
      const editingBlocks = await decoratePreviews(editingFile.blocks, project, this.context.globalStorageUri.fsPath);
      const model = {
        rootRelative: path.basename(project.rootPath),
        documentClass: project.rootFile?.documentClass || '',
        metadata: project.rootFile?.metadata || {},
        preamble: project.rootFile?.preamble || '',
        blocks,
        editingFileRelative: editingFile.relative,
        editingFileBlocks: editingBlocks,
        todoFiles: todoFiles(project),
        prosemirrorReady: Boolean(pmRuntime),
        labels: project.labels,
        warnings: project.warnings,
        comments,
        references: readAuxLabels(project.rootPath.replace(/\.tex$/i, '.aux')),
        citations: await loadBibliography(project, (await vscode.workspace.findFiles(new vscode.RelativePattern(project.rootDir, '**/*.bib'), '**/{node_modules,.git,.paper-designer}/**', 1000)).map(uri => uri.fsPath)),
        spellWords: await loadProjectSpellWords(project.rootDir),
        theoremDefinitions: project.theoremDefinitions || [],
        mathMacros: project.mathMacros || [],
        editorFont: this.context.globalState.get('editorFont', 'georgia'),
        editorFontSize: this.context.globalState.get('editorFontSize', 16),
        editorWidth: this.context.globalState.get('editorWidth', 820),
        files: [...project.files.values()].map(f => ({ relative: f.relative, name: f.name, depth: f.depth }))
      };
      trace('model-posted', `${editingFile.relative}; blocks=${editingFile.blocks?.length || 0}`);
      panel.webview.postMessage({ type: 'model', model, operation });
    };

    const backupBeforeWrite = async (file, currentText, nextText) => {
      if (currentText === nextText) return;
      const backupDir = path.join(project.rootDir, '.paper-designer', 'backups');
      await fsp.mkdir(backupDir, { recursive: true });
      const relKey = String(file.relative || path.basename(file.path)).replace(/[^A-Za-z0-9._-]+/g, '__');
      const hash = crypto.createHash('sha256').update(currentText).digest('hex').slice(0, 12);
      const existing = (await fsp.readdir(backupDir).catch(() => []))
        .filter(name => name.startsWith(`${relKey}--`) && name.includes(`--${hash}.bak.tex`));
      if (!existing.length) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        await fsp.writeFile(path.join(backupDir, `${relKey}--${stamp}--${hash}.bak.tex`), currentText, 'utf8');
      }
      const all = (await fsp.readdir(backupDir).catch(() => []))
        .filter(name => name.startsWith(`${relKey}--`) && name.endsWith('.bak.tex'))
        .sort().reverse();
      for (const stale of all.slice(20)) await fsp.unlink(path.join(backupDir, stale)).catch(() => {});
    };

    const writeFileModel = async (file, previousPreamble = null) => {
      const uri = vscode.Uri.file(file.path);
      const doc = await vscode.workspace.openTextDocument(uri);
      const currentText = doc.getText();
      // Adding a package for a note in a child file should leave the root
      // document body byte-for-byte intact, including unsupported LaTeX.
      if (previousPreamble !== null && !currentText.startsWith(previousPreamble))
        throw new Error('The root preamble changed externally. Refresh the project before adding a TODO.');
      const text = previousPreamble === null ? serializeFile(file)
        : file.preamble + currentText.slice(previousPreamble.length);
      trace('write-attempt', `${file.relative}; current=${currentText.length}; next=${text.length}`);
      // Independent serializer barrier: source-preserving blocks must appear
      // verbatim in the outgoing text. If a future serializer forgets a case,
      // fail closed rather than truncating the user's source.
      try {
        assertSerializedSourcePreserved(file.blocks, text);
      } catch (err) {
        trace('serializer-safety-block', err?.message || String(err));
        const report = await reportIncident({
          phase:'serializer-source-loss', error:err, file,
          currentText, proposedText:text, beforeBlocks:file.blocks, afterBlocks:file.blocks,
          message:{type:'writeFileModel', fileRelative:file.relative}
        });
        err.diagnosticReport = report;
        throw err;
      }
      internalWrite++;
      try {
        await backupBeforeWrite(file, currentText, text);
        if (currentText !== text) {
          const edit = new vscode.WorkspaceEdit();
          const end = doc.positionAt(currentText.length);
          edit.replace(uri, new vscode.Range(new vscode.Position(0,0), end), text);
          if (!await vscode.workspace.applyEdit(edit)) throw new Error(`VS Code rejected update of ${file.relative}.`);
        }
        // After a failed save, the buffer may already contain the proposed
        // edit. Retrying still needs to write that buffer to disk.
        if (doc.isDirty && !await doc.save()) throw new Error(`VS Code could not save ${file.relative}.`);
        trace('write-complete', `${file.relative}; bytes=${text.length}`);
      } finally { internalWrite--; }
    };

    const persistComments = async () => {
      await saveComments(project.rootDir, comments,
        async (p, text) => { await fsp.writeFile(p, text, 'utf8'); },
        async dir => { await fsp.mkdir(dir, { recursive: true }); });
    };

    let initialReadyReceived = false;
    let pmStartupWatchdog = null;
    let runtimeInstallInFlight = null;

    const launchEditor = runtime => {
      if (disposed || !runtime) return;
      pmRuntime = runtime;
      initialReadyReceived = false;
      if (pmStartupWatchdog) clearTimeout(pmStartupWatchdog);
      // VS Code webviews enforce localResourceRoots against the concrete
      // resource URI.  Do not rely only on the global-storage parent: some
      // desktop builds reject module loads from descendants unless the
      // runtime directory itself is an allowed root.
      const runtimeUri = vscode.Uri.file(runtime.dir);
      const webModulesUri = vscode.Uri.file(path.join(runtime.dir, 'web_modules'));
      panel.webview.options = {
        enableScripts: true,
        localResourceRoots: [
          this.context.extensionUri,
          runtimeUri,
          webModulesUri,
          this.context.globalStorageUri,
          vscode.Uri.file(rootDir),
          ...(vscode.workspace.workspaceFolders || []).map(f => f.uri)
        ]
      };
      this.output.appendLine(`[ProseMirror] webview resource root: ${webModulesUri.fsPath}`);
      panel.webview.html = this.getHtml(panel.webview, runtime);
      pmStartupWatchdog = setTimeout(() => {
        if (disposed || initialReadyReceived) return;
        this.output.appendLine('[ProseMirror] local runtime loaded but the editor did not complete its startup handshake.');
        panel.webview.html = this.getRuntimeSetupHtml(panel.webview,
          'ProseMirror is installed locally, but the editor failed to initialize. Use Repair Runtime and reopen the designer.', true);
      }, 8000);
    };

    const installAndLaunch = async (force = false) => {
      if (runtimeInstallInFlight) return runtimeInstallInFlight;
      panel.webview.html = this.getRuntimeSetupHtml(panel.webview,
        'Installing ProseMirror locally from the official npm packages…', false);
      runtimeInstallInFlight = (async () => {
        try {
          if (force) await invalidateRuntime(this.context.globalStorageUri.fsPath);
          const runtime = await ensureRuntime(this.context.globalStorageUri.fsPath, this.output, force);
          launchEditor(runtime);
          return runtime;
        } catch (err) {
          this.output.appendLine(`[ProseMirror install] ${err?.stack || err}`);
          if (!disposed) panel.webview.html = this.getRuntimeSetupHtml(panel.webview,
            `Could not install ProseMirror: ${err?.message || err}`, true);
          return null;
        } finally {
          runtimeInstallInFlight = null;
        }
      })();
      return runtimeInstallInFlight;
    };

    const handle = async msg => {
      trace(`message:${msg?.type || 'unknown'}`, summarizeMessage(msg));
      if (msg.type === 'installRuntime') { await installAndLaunch(true); return; }
      if (!project && msg.type !== 'ready') return;
      switch (msg.type) {
        case 'ready': await reload(); break;
        case 'refresh': await reload(); break;
        case 'setEditorFont': {
          const allowed = new Set(['georgia','times','palatino','charter','system-serif','system-sans','vscode-editor']);
          const editorFont = allowed.has(String(msg.value || '')) ? String(msg.value) : 'georgia';
          await this.context.globalState.update('editorFont', editorFont);
          const editorFontSize = this.context.globalState.get('editorFontSize', 16);
          const editorWidth = this.context.globalState.get('editorWidth', 820);
          for (const openPanel of this.panels) openPanel.webview.postMessage({type:'editorAppearanceChanged',editorFont,editorFontSize,editorWidth});
          break;
        }
        case 'setEditorFontSize': {
          const requested = Math.round(Number(msg.value));
          const editorFontSize = Number.isFinite(requested) ? Math.max(10, Math.min(32, requested)) : 16;
          await this.context.globalState.update('editorFontSize', editorFontSize);
          const editorFont = this.context.globalState.get('editorFont', 'georgia');
          const editorWidth = this.context.globalState.get('editorWidth', 820);
          for (const openPanel of this.panels) openPanel.webview.postMessage({type:'editorAppearanceChanged',editorFont,editorFontSize,editorWidth});
          break;
        }
        case 'setEditorWidth': {
          const requested = Math.round(Number(msg.value));
          const editorWidth = Number.isFinite(requested) ? Math.max(560, Math.min(1600, requested)) : 820;
          await this.context.globalState.update('editorWidth', editorWidth);
          const editorFont = this.context.globalState.get('editorFont', 'georgia');
          const editorFontSize = this.context.globalState.get('editorFontSize', 16);
          for (const openPanel of this.panels) openPanel.webview.postMessage({type:'editorAppearanceChanged',editorFont,editorFontSize,editorWidth});
          break;
        }
        case 'loadFile': {
          const rel = String(msg.fileRelative || '');
          const file = [...project.files.values()].find(f => f.relative === rel);
          if (file) { editingFilePath = file.path; await postModel(); }
          break;
        }
        case 'openInclude': {
          // Resolve the target from the trusted project model rather than
          // accepting an arbitrary filesystem path from the webview.
          const loc = findBlock(project, String(msg.uid || ''));
          if (!loc || loc.block.type !== 'include' || !loc.block.resolvedPath) break;
          const file = project.files.get(path.resolve(loc.block.resolvedPath));
          if (file) { editingFilePath = file.path; await postModel(); }
          break;
        }
        case 'replaceFileBlocks': {
          const rel = String(msg.fileRelative || '');
          const file = [...project.files.values()].find(f => f.relative === rel);
          if (!file || !Array.isArray(msg.blocks)) return;
          // A generic ProseMirror synchronization is never allowed to make a
          // source-preserving object disappear. Explicit deletion goes through
          // deleteBlock, which is a separate confirmed command.
          try {
            assertSourcePreservingBlocksRetained(file.blocks, msg.blocks);
          } catch (err) {
            this.output.appendLine(`[safety] ${err?.stack || err}`);
            trace('prosemirror-safety-block', err?.message || String(err));
            const currentText = (await readSource(file.path)).text;
            const report = await reportIncident({
              phase:'prosemirror-source-loss', error:err, file, currentText,
              beforeBlocks:file.blocks, afterBlocks:msg.blocks, message:msg
            });
            notifyIncident(err, report, 'Paper Designer blocked a potentially destructive save');
            panel.webview.postMessage({ type:'saveRejected', message: err?.message || String(err), incidentId:report?.incidentId, reportRelative:report?.relative });
            await postModel();
            break;
          }
          const preamble = todoPreamble(project, file.blocks, msg.blocks);
          const next = { ...file };
          replaceEditorBlocks(next, msg.blocks);
          if (preamble) {
            const root = project.rootFile;
            if (file === root) next.preamble = preamble;
            else {
              await writeFileModel({ ...root, preamble }, root.preamble);
              root.preamble = preamble;
              project.todoDefined = true;
            }
          }
          await writeFileModel(next);
          Object.assign(file, next);
          if (preamble) project.todoDefined = true;
          refreshProjectDerived(project);
          comments = reanchorComments(project, comments);
          panel.webview.postMessage({ type:'saved', fileRelative: rel, generation: Number(msg.generation || 0) });
          break;
        }
        case 'updateInlines': {
          const loc = findBlock(project, msg.uid); if (!loc) return;
          if (msg.field === 'title' && loc.block.type === 'section') loc.block.title = msg.inlines || [];
          else if (msg.field === 'caption' && loc.block.type === 'figure') loc.block.caption = msg.inlines || [];
          else loc.block.inlines = msg.inlines || [];
          await writeFileModel(loc.file); panel.webview.postMessage({type:'saved', uid:msg.uid}); break;
        }
        case 'updateString': {
          const loc = findBlock(project, msg.uid); if (!loc) return;
          if (Object.prototype.hasOwnProperty.call(loc.block, msg.field)) loc.block[msg.field] = String(msg.value ?? '');
          await writeFileModel(loc.file);
          if (['path','label','env','options','placement','optional'].includes(msg.field)) await postModel(); else panel.webview.postMessage({type:'saved', uid:msg.uid});
          break;
        }
        case 'updateMetadata': {
          const root = project.rootFile;
          root.preamble = replaceMetadataCommand(root.preamble, msg.field, String(msg.value ?? ''));
          root.metadata[msg.field] = String(msg.value ?? '');
          await writeFileModel(root); panel.webview.postMessage({type:'saved'}); break;
        }
        case 'updatePreamble': {
          const root = project.rootFile;
          let value = String(msg.value || '');
          if (!/\\begin\s*\{document\}/.test(value)) value = value.replace(/\s*$/, '\n\n\\begin{document}');
          root.preamble = value;
          root.documentClass = commandValueSimple(value, 'documentclass');
          root.metadata = {
            title: commandValueSimple(value, 'title'), author: commandValueSimple(value, 'author'), date: commandValueSimple(value, 'date')
          };
          await writeFileModel(root); await reload(); break;
        }
        case 'splitBlock': {
          const loc = findBlock(project, msg.uid); if (!loc || loc.block.type !== 'paragraph') return;
          loc.block.inlines = msg.before || [];
          const next = { type:'paragraph', inlines:msg.after || [], uid:newUid(loc.file.relative,'paragraph'), fileRelative:loc.file.relative };
          loc.array.splice(loc.index + 1, 0, next);
          await writeFileModel(loc.file); await postModel(); break;
        }
        case 'addListItem': {
          const loc = findBlock(project, msg.uid); if (!loc || loc.block.type !== 'list') return;
          loc.block.items.push({ blocks:[{ type:'paragraph', inlines:[{type:'text',text:'New item'}], uid:newUid(loc.file.relative,'paragraph'), fileRelative:loc.file.relative }] });
          await writeFileModel(loc.file); await postModel(); break;
        }
        case 'addBlock': {
          const requestedFile = [...project.files.values()].find(f => f.relative === String(msg.fileRelative || ''));
          const foundTarget = msg.afterUid ? findBlock(project, msg.afterUid) : null;
          // A selection from a previously displayed file must not redirect a
          // new object away from the physical file named by the editor.
          const target = foundTarget && (!requestedFile || foundTarget.file === requestedFile) ? foundTarget : null;
          const file = requestedFile || target?.file || project.rootFile;
          const block = createBlock(msg.kind, file.relative, msg.level);
          if (Number.isInteger(Number(msg.insertIndex))) {
            insertBlockAtAnchor(file.blocks, block, msg);
          } else {
            const arr = target?.array || file.blocks;
            const idx = target ? target.index + 1 : arr.length;
            arr.splice(idx, 0, block);
          }
          assignUids(file.blocks, file.relative);
          comments = reanchorComments(project, comments);
          await writeFileModel(file); await postModel();
          panel.webview.postMessage({type:'blockAdded',uid:block.uid,fileRelative:file.relative});
          break;
        }
        case 'deleteBlock': {
          const loc = findBlock(project, msg.uid); if (!loc) return;
          loc.array.splice(loc.index, 1);
          const next = loc.array[loc.index] || null;
          const neighbor = next || loc.array[loc.index - 1] || null;
          comments = comments.filter(c => c.blockUid !== msg.uid);
          await persistComments();
          await writeFileModel(loc.file);
          await postModel({type:'delete',deletedUid:String(msg.uid||''),selectUid:neighbor?.uid||'',selectEdge:next?'start':'end',fileRelative:loc.file.relative});
          break;
        }
        case 'openDrawio': {
          const loc = findBlock(project, msg.uid);
          const pair = loc?.block.type === 'figure' && diagramPaths(rootDir, loc.block.path);
          if (pair && drawioAvailable()) await openDiagram(pair);
          break;
        }
        case 'createDrawio':
        case 'addFigureFile':
        case 'chooseFigureFile': {
          const requestedFile = [...project.files.values()].find(f => f.relative === String(msg.fileRelative || ''));
          const foundTarget = msg.afterUid ? findBlock(project, msg.afterUid) : null;
          const target = foundTarget && (!requestedFile || foundTarget.file === requestedFile) ? foundTarget : null;
          const file = target?.file || requestedFile || project.rootFile;
          const asset = await addFigureAsset(rootDir, msg);
          if (!asset) break;
          const { relative, stem, pair } = asset;
          const block = createBlock('figure', file.relative);
          block.path = relative;
          block.caption = [{ type: 'text', text: humanizeName(stem) }];
          block.label = uniqueLabel(project.labels.map(x => x.label), 'fig', stem);
          if (Number.isInteger(Number(msg.insertIndex))) insertBlockAtAnchor(file.blocks, block, msg);
          else { const arr = target?.array || file.blocks; const idx = target ? target.index + 1 : arr.length; arr.splice(idx, 0, block); }
          assignUids(file.blocks, file.relative);
          comments = reanchorComments(project, comments);
          trace('figure-add', `${file.relative}; ${block.path}`);
          await writeFileModel(file); await postModel();
          panel.webview.postMessage({type:'blockAdded',uid:block.uid,fileRelative:file.relative});
          if (pair) {
            void syncDiagram(pair, false);
            if (msg.type === 'createDrawio') await openDiagram(pair);
          }
          break;
        }
        case 'openSource': {
          const loc = findBlock(project, msg.uid);
          if (loc) await openBlockSource(loc);
          else {
            const file = [...project.files.values()].find(f => f.relative === msg.fileRelative);
            if (file) await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(file.path)), { viewColumn: vscode.ViewColumn.Beside });
          }
          break;
        }
        case 'commentAdd': {
          const anchor = msg.anchor || {}; const text = String(msg.text || '').trim(); if (!text) return;
          comments.push(newThread(anchor, text)); comments = reanchorComments(project, comments); await persistComments(); await postModel(); break;
        }
        case 'commentReply': {
          const t = comments.find(x => x.id === msg.id); if (!t || !String(msg.text || '').trim()) return;
          t.messages.push({ id: crypto.randomUUID(), text: String(msg.text).trim(), createdAt: new Date().toISOString() });
          await persistComments(); await postModel(); break;
        }
        case 'commentResolve': {
          const t = comments.find(x => x.id === msg.id); if (!t) return; t.resolved = Boolean(msg.resolved);
          await persistComments(); await postModel(); break;
        }
        case 'commentDelete': comments = comments.filter(x => x.id !== msg.id); await persistComments(); await postModel(); break;
        case 'spellAddWord': {
          const word = normalizeSpellWord(msg.word);
          if (!word) return;
          await addProjectSpellWord(project.rootDir, word);
          break;
        }
        case 'openDiagnostic': {
          const rel = String(msg.reportRelative || '');
          const diagnosticsDir = path.resolve(project.rootDir, '.paper-designer', 'diagnostics');
          const candidate = path.resolve(project.rootDir, rel);
          if ((candidate === diagnosticsDir || candidate.startsWith(diagnosticsDir + path.sep)) && candidate.endsWith('.md') && await exists(candidate)) {
            await vscode.window.showTextDocument(vscode.Uri.file(candidate), { preview:false });
          }
          break;
        }
        case 'render': await renderPdf(rootUri, this.output, false, project); await postModel(); break;
        case 'openPdf': await openPdf(rootUri); break;
      }
    };

    const messageListener = panel.webview.onDidReceiveMessage(msg => {
      if (msg?.type === 'ready') {
        initialReadyReceived = true;
        if (pmStartupWatchdog) { clearTimeout(pmStartupWatchdog); pmStartupWatchdog = null; }
      }
      if (msg?.type === 'runtimeError') {
        initialReadyReceived = true;
        if (pmStartupWatchdog) { clearTimeout(pmStartupWatchdog); pmStartupWatchdog = null; }
        const detail = String(msg.message || 'Unknown ProseMirror module error');
        const err = new Error(detail); if (msg.stack) err.stack = String(msg.stack);
        this.output.appendLine(`[ProseMirror] module startup error: ${detail}`);
        if (msg.stack) this.output.appendLine(String(msg.stack));
        trace('runtime-error', detail);
        reportIncident({ phase:'prosemirror-runtime', error:err, message:msg }).then(report => notifyIncident(err, report, 'Paper Designer runtime error'));
        panel.webview.html = this.getRuntimeSetupHtml(panel.webview,
          `ProseMirror failed to initialize: ${detail}`, true);
        return;
      }
      messageQueue = messageQueue.then(() => handle(msg)).catch(async err => {
        this.output.appendLine(`[message] ${err?.stack || err}`);
        trace('message-error', `${msg?.type || 'unknown'}: ${err?.message || err}`);
        let report = err?.diagnosticReport || null;
        if (!report) {
          const rel = String(msg?.fileRelative || '');
          const file = project ? [...project.files.values()].find(f => f.relative === rel) || project.files.get(path.resolve(editingFilePath)) : null;
          let currentText;
          try { if (file) currentText = (await readSource(file.path)).text; } catch (_) {}
          report = await reportIncident({ phase:`message-${msg?.type || 'unknown'}`, error:err, file, currentText, beforeBlocks:file?.blocks, message:msg });
        }
        notifyIncident(err, report, err?.code?.startsWith?.('PAPER_DESIGNER_') ? 'Paper Designer blocked a potentially destructive save' : 'LaTeX Paper Designer error');
        panel.webview.postMessage({
          type: err?.code?.startsWith?.('PAPER_DESIGNER_') ? 'saveRejected' : 'operationError',
          generation: msg?.type === 'replaceFileBlocks' ? msg.generation : undefined,
          fileRelative: msg?.fileRelative,
          message: err?.message || String(err), incidentId:report?.incidentId, reportRelative:report?.relative
        });
      });
    });

    // Desktop edits and atomic saves can surface as file creation events.
    const diagramWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(rootDir, 'figures/*.drawio.svg'));
    diagramWatcher.onDidChange(scheduleDiagram);
    diagramWatcher.onDidCreate(scheduleDiagram);
    const saveListener = vscode.workspace.onDidSaveTextDocument(doc => {
      if (doc.uri.fsPath.endsWith('.drawio.svg')) return scheduleDiagram(doc.uri);
      if (internalWrite || !project) return;
      const abs = path.resolve(doc.uri.fsPath);
      const rel = path.relative(project.rootDir, abs);
      const isProjectBib = path.extname(abs).toLowerCase() === '.bib' && rel && !rel.startsWith('..') && !path.isAbsolute(rel);
      const isDefinitionFile = (project.definitionFiles || []).some(f => path.resolve(f.path) === abs);
      if (!project.files.has(abs) && !isProjectBib && !isDefinitionFile) return;
      // A normal Cmd/Ctrl+S in the custom editor saves the same text that the
      // ProseMirror model already produced.  Do not rebuild the webview in
      // that case: rebuilding destroys the editor selection and scroll anchor.
      // Definition-only preamble dependencies are different: any save there
      // may change theorem or math-macro registries, so always reload them.
      const known = project.files.get(abs);
      if (known && !isDefinitionFile && doc.getText() === serializeFile(known)) return;
      clearTimeout(externalRefreshTimer);
      externalRefreshTimer = setTimeout(reload, 150);
    });
    const refreshFiles = event => {
      if (!internalWrite && event.files.some(uri => !/\.drawio\.(svg|pdf)$/i.test(uri.fsPath))) reload();
    };
    const createListener = vscode.workspace.onDidCreateFiles(refreshFiles);
    const deleteListener = vscode.workspace.onDidDeleteFiles(refreshFiles);
    panel.onDidDispose(() => {
      disposed = true;
      this.panels.delete(panel);
      messageListener.dispose();
      saveListener.dispose(); createListener.dispose(); deleteListener.dispose();
      diagramWatcher.dispose();
      for (const timer of drawioTimers.values()) clearTimeout(timer);
      clearTimeout(externalRefreshTimer);
      if (pmStartupWatchdog) clearTimeout(pmStartupWatchdog);
    });

    // The webview message listener is active before either the setup page or
    // the editor is loaded, so a one-shot ready message cannot be lost.
    if (pmRuntime) launchEditor(pmRuntime);
    else void installAndLaunch(false);
  }

  getHtml(webview, runtime) {
    const nonce = crypto.randomBytes(16).toString('hex');
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'pm-main.js'));
    const latex = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'latex.js'));
    const todos = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'todos.js'));
    const symbols = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'symbols.js'));
    const workspaceStyle = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'workspace.css'));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'styles.css'));
    const mathjax = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'mathjax', 'tex-svg-full.js'));
    const spellWords = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'spell-words.txt'));
    const moduleUrls = {};
    for (const [name, rel] of Object.entries(runtime.manifest.webEntries || {})) {
      moduleUrls[name] = webview.asWebviewUri(vscode.Uri.file(path.join(runtime.dir, rel))).toString();
    }
    const modulesJson = JSON.stringify(moduleUrls).replace(/</g, '\\u003c');
    const loader = `
      const urls = ${modulesJson};
      try {
        const names = Object.keys(urls);
        const loaded = await Promise.all(names.map(name => import(urls[name])));
        globalThis.ProseMirrorModules = Object.fromEntries(names.map((name, i) => [name, loaded[i]]));
        globalThis.dispatchEvent(new Event('prosemirror-runtime-ready'));
      } catch (error) {
        console.error('[Paper Designer] ProseMirror module load failed', error);
        globalThis.dispatchEvent(new CustomEvent('prosemirror-runtime-error', { detail: {
          message: String(error && (error.message || error) || 'Unknown module load error'),
          stack: String(error && error.stack || '')
        }}));
      }
    `;
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource}; connect-src ${webview.cspSource}; font-src ${webview.cspSource} data:;">
      <link rel="stylesheet" href="${style}"><link rel="stylesheet" href="${workspaceStyle}"><title>LaTeX Paper Designer</title></head>
      <body><div id="app"><div class="loading">Starting ProseMirror…</div></div>
      <script nonce="${nonce}">window.PaperDesignerSpellWordsUrl=${JSON.stringify(spellWords.toString())};window.MathJax={tex:{macros:${JSON.stringify(PAPER_DESIGNER_MATHJAX_MACROS)},inlineMath:[['\\\\(','\\\\)']],displayMath:[['\\\\[','\\\\]']]},svg:{fontCache:'local'}};</script>
      <script nonce="${nonce}" src="${mathjax}"></script>
      <script nonce="${nonce}" src="${latex}"></script>
      <script nonce="${nonce}" src="${todos}"></script>
      <script nonce="${nonce}" src="${symbols}"></script>
      <script nonce="${nonce}" src="${script}"></script>
      <script nonce="${nonce}" type="module">${loader}</script></body></html>`;
  }

  getRuntimeSetupHtml(webview, message, failed = false) {
    const nonce = crypto.randomBytes(16).toString('hex');
    const safe = escapeHtml(String(message || 'Preparing ProseMirror…'));
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
      <title>LaTeX Paper Designer</title><style>
        body{font-family:var(--vscode-font-family,system-ui);color:var(--vscode-foreground,#ddd);background:var(--vscode-editor-background,#1e1e1e);display:grid;place-items:center;height:100vh;margin:0}
        .card{max-width:620px;padding:28px 32px;border:1px solid var(--vscode-panel-border,#555);border-radius:10px;background:var(--vscode-sideBar-background,#252526)}
        h2{margin-top:0}.muted{opacity:.75;line-height:1.45}button{margin-top:14px;padding:7px 14px;background:var(--vscode-button-background,#0e639c);color:var(--vscode-button-foreground,#fff);border:0;border-radius:3px;cursor:pointer}
      </style></head><body><div class="card"><h2>${failed ? 'ProseMirror setup needs attention' : 'Preparing Paper Designer'}</h2><div class="muted">${safe}</div>${failed ? '<button id="retry">Repair Runtime</button>' : '<div class="muted" style="margin-top:12px">This one-time installation is stored locally in VS Code. No CDN is used by the editor afterward.</div>'}</div>
      <script nonce="${nonce}">const vscode=acquireVsCodeApi();document.getElementById('retry')?.addEventListener('click',()=>vscode.postMessage({type:'installRuntime'}));</script></body></html>`;
  }
}



async function loadProjectSpellWords(rootDir) {
  const file = path.join(rootDir, '.paper-designer', 'dictionary.txt');
  try {
    const text = await fsp.readFile(file, 'utf8');
    return [...new Set(text.split(/\r?\n/).map(normalizeSpellWord).filter(Boolean))].sort();
  } catch (_) { return []; }
}

function normalizeSpellWord(value) {
  const word = String(value || '').trim().replace(/[’]/g, "'").toLowerCase();
  return /^[a-zà-öø-ÿ]+(?:'[a-zà-öø-ÿ]+)?$/i.test(word) ? word : '';
}

async function addProjectSpellWord(rootDir, word) {
  const dir = path.join(rootDir, '.paper-designer');
  const file = path.join(dir, 'dictionary.txt');
  await fsp.mkdir(dir, { recursive: true });
  const existing = new Set(await loadProjectSpellWords(rootDir));
  existing.add(word);
  await fsp.writeFile(file, [...existing].sort().join('\n') + '\n', 'utf8');
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}

function refreshProjectDerived(project) {
  project.labels = [];
  for (const file of project.files.values()) for (const l of collectLabels(file.blocks)) project.labels.push({ ...l, fileRelative: file.relative, filePath: file.path });
  project.graphicPaths = extractGraphicPaths(project.rootFile?.preamble || '');
}

function createBlock(kind, fileRel, level) {
  const uid = newUid(fileRel, kind);
  switch (kind) {
    case 'section': {
      const headingLevel = Math.max(0, Math.min(5, Number(level ?? 1)));
      const headingName = ({0:'Chapter',1:'Section',2:'Subsection',3:'Subsubsection',4:'Paragraph',5:'Subparagraph'})[headingLevel];
      return { type:'section', level:headingLevel, command:commandForLevel(headingLevel), title:[{type:'text',text:`New ${headingName}`}], label:'', uid, fileRelative:fileRel };
    }
    case 'quote': case 'quotation':
    case 'theorem': case 'definition': case 'lemma': case 'example': case 'remark': case 'proof':
      return { type:'environment', env:kind, optional:'', label:'', theoremLike:!isQuote(kind), blocks:[{type:'paragraph',inlines:[{type:'text',text:'Write here.'}],uid:newUid(fileRel,'paragraph'),fileRelative:fileRel}], uid, fileRelative:fileRel };
    case 'itemize': case 'enumerate': return { type:'list', ordered:kind==='enumerate', env:kind, items:[{blocks:[{type:'paragraph',inlines:[{type:'text',text:'First item'}],uid:newUid(fileRel,'paragraph'),fileRelative:fileRel}]}], uid, fileRelative:fileRel };
    case 'equation': return { type:'math', display:true, env:'equation', latex:'x = y', label:'', uid, fileRelative:fileRel };
    case 'figure': return { type:'figure', env:'figure', placement:'t', path:'', options:'width=0.8\\linewidth', caption:[{type:'text',text:'Figure caption'}], label:'', uid, fileRelative:fileRel };
    case 'table': return { type:'table', env:'table', placement:'t', caption:'Table caption', label:'', tabularEnv:'tabular', columnSpec:'ll', latex:'\\begin{table}[t]\n\\centering\n\\caption{Table caption}\n\\begin{tabular}{ll}\n\\hline\nColumn 1 & Column 2 \\\\ \n\\hline\nValue 1 & Value 2 \\\\ \n\\hline\n\\end{tabular}\n\\end{table}', uid, fileRelative:fileRel };
    case 'raw': return { type:'raw', latex:'% Raw LaTeX\n', display:'raw', uid, fileRelative:fileRel };
    default: return { type:'paragraph', inlines:[{type:'text',text:'New paragraph'}], uid, fileRelative:fileRel };
  }
}

async function decoratePreviews(blocks, project, cacheDir) {
  const cloned = JSON.parse(JSON.stringify(blocks));
  const tasks = [];
  function visit(arr) {
    for (const b of arr || []) {
      if (b.type === 'figure' && b.path) tasks.push((async () => { b.previewUri = await resolveFigurePreview(b, project, cacheDir); })());
      if (b.type === 'environment') visit(b.blocks);
      if (b.type === 'list') for (const item of b.items || []) visit(item.blocks);
    }
  }
  visit(cloned); await Promise.all(tasks); return cloned;
}

function drawioAvailable() {
  if (vscode.extensions.getExtension('hediet.vscode-drawio')) return true;
  vscode.window.showWarningMessage('Install Draw.io Integration by hediet to edit diagrams in VS Code.', 'View extension')
    .then(action => { if (action) vscode.commands.executeCommand('workbench.extensions.search', '@id:hediet.vscode-drawio'); });
  return false;
}

async function openDiagram(pair) {
  if (!await sourceStat(pair)) {
    vscode.window.showWarningMessage(`Missing editable diagram ${path.basename(pair.source)}.`);
    return;
  }
  await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(pair.source),
    'hediet.vscode-drawio-text', vscode.ViewColumn.Beside);
}

async function addFigureAsset(rootDir, msg) {
  const diagram = pair => ({ pair, relative: pair.relative, stem: path.basename(pair.pdf, '.drawio.pdf') });
  if (msg.type === 'createDrawio') {
    if (!drawioAvailable()) return null;
    const pair = await promptForDiagram(rootDir, options => vscode.window.showInputBox(options));
    return pair ? diagram(pair) : null;
  }
  const figuresDir = path.join(rootDir, 'figures');
  let source;
  if (msg.type === 'chooseFigureFile') {
    const picks = await vscode.window.showOpenDialog({
      defaultUri: vscode.Uri.file(fs.existsSync(figuresDir) ? figuresDir : rootDir),
      canSelectMany: false, canSelectFiles: true, canSelectFolders: false,
      openLabel: 'Add Figure',
      filters: { 'Figure files': ['png','jpg','jpeg','pdf','eps','svg','webp'] }
    });
    if (!picks?.length) return null;
    source = picks[0].fsPath;
  }
  const safe = sanitizeFileName(path.basename(source || msg.name || 'figure.png'));
  const data = source ? null : Buffer.from(String(msg.base64 || ''), 'base64');
  if (/\.drawio\.svg$/i.test(safe)) {
    // Reuse a picked project diagram. Imports get their own unique pair.
    const local = source && projectRelative(rootDir, source).replace(/\.svg$/, '.pdf');
    const pair = local && diagramPaths(rootDir, local);
    if (pair && await sourceStat(pair)) return diagram(pair);
    const stem = safe.replace(/\.drawio\.svg$/i, '');
    return diagram(await createDiagram(rootDir, stem, data || await fsp.readFile(source)));
  }
  await fsp.mkdir(figuresDir, { recursive: true });
  const dest = await uniqueFilePath(figuresDir, safe);
  if (source) await fsp.copyFile(source, dest);
  else await fsp.writeFile(dest, data);
  return { relative: projectRelative(rootDir, dest), stem: path.basename(dest, path.extname(dest)) };
}

async function resolveFigurePreview(block, project, cacheDir) {
  const raw = String(block.path || '').trim(); if (!raw) return '';
  const pair = diagramPaths(project.rootDir, raw);
  if (pair && await sourceStat(pair).catch(() => null)) {
    block.drawio = true;
    const svg = await fsp.readFile(pair.source).catch(() => null);
    if (svg && svg.length <= 7*1024*1024) return 'data:image/svg+xml;base64,' + svg.toString('base64');
  }
  const owner = [...project.files.values()].find(f => f.relative === block.fileRelative) || project.rootFile;
  const dirs = [project.rootDir, ...project.graphicPaths.map(d => path.resolve(project.rootDir, d)), path.dirname(owner.path)];
  const ext = path.extname(raw).toLowerCase();
  const names = ext ? [raw] : [raw + '.pdf', raw + '.png', raw + '.jpg', raw + '.jpeg', raw + '.svg', raw + '.webp'];
  let file = '';
  for (const d of dirs) for (const n of names) { const p = path.resolve(d,n); if (fs.existsSync(p)) { file=p; break; } if (file) break; }
  if (!file) return '';
  let preview = file; let e = path.extname(file).toLowerCase();
  if (e === '.pdf' || e === '.eps') {
    await fsp.mkdir(cacheDir,{recursive:true});
    const key = crypto.createHash('sha1').update(file + String(fs.statSync(file).mtimeMs)).digest('hex');
    const out = path.join(cacheDir, `fig-${key}.png`);
    if (!fs.existsSync(out)) {
      const base = out.replace(/\.png$/,'');
      const cmds = e === '.pdf' ? [
        ['pdftoppm',['-f','1','-singlefile','-png','-r','140',file,base]],
        ['pdftocairo',['-f','1','-singlefile','-png','-r','140',file,base]]
      ] : [['convert',[file,out]],['magick',[file,out]]];
      for (const [cmd,args] of cmds) { try { const r=cp.spawnSync(cmd,args,{stdio:'ignore'}); if (r.status===0 && fs.existsSync(out)) break; } catch(_){} }
    }
    if (fs.existsSync(out)) { preview=out; e='.png'; } else return '';
  }
  try {
    const data = await fsp.readFile(preview); if (data.length > 7*1024*1024) return '';
    const mime = ({'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.svg':'image/svg+xml'})[e] || 'application/octet-stream';
    return `data:${mime};base64,${data.toString('base64')}`;
  } catch (_) { return ''; }
}

async function openBlockSource(loc) {
  const uri = vscode.Uri.file(loc.file.path); const doc = await vscode.workspace.openTextDocument(uri);
  const snippet = serializeBlocks([loc.block]).trim(); const text = doc.getText(); const idx = snippet ? text.indexOf(snippet) : -1;
  const editor = await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false });
  if (idx >= 0) { const start=doc.positionAt(idx), end=doc.positionAt(idx+snippet.length); editor.selection=new vscode.Selection(start,end); editor.revealRange(new vscode.Range(start,end),vscode.TextEditorRevealType.InCenter); }
}

async function updateDiagramPdf(pair, rootUri, force) {
  if (!vscode.workspace.isTrusted) throw new Error('Draw.io export requires a trusted workspace.');
  const command = desktopCommand(vscode.workspace.getConfiguration('latexPaperDesigner', rootUri).get('drawioPath'));
  await ensureDiagramPdf(pair, command, force);
}

async function renderPdf(rootUri, output, openAfter, project) {
  const cwd = path.dirname(rootUri.fsPath), file = path.basename(rootUri.fsPath);
  const config = vscode.workspace.getConfiguration('latexPaperDesigner', rootUri); const latexmk = config.get('latexmkPath','latexmk');
  output.clear();
  if (project || fs.existsSync(path.join(cwd, 'figures'))) {
    const diagrams = projectDiagrams(project || await buildFromVscode(rootUri));
    for (const pair of diagrams.values()) {
      try { await updateDiagramPdf(pair, rootUri, false); }
      catch (err) {
        const message = `Build stopped at ${pair.relative}. ${err.message}`;
        output.appendLine(message);
        vscode.window.showErrorMessage(message);
        return;
      }
    }
  }
  output.appendLine(`$ ${latexmk} -pdf -interaction=nonstopmode -synctex=1 -file-line-error ${file}`);
  await vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title:`Rendering ${file}`,cancellable:false}, () => new Promise((resolve,reject)=>{
    const c=cp.spawn(latexmk,['-pdf','-interaction=nonstopmode','-synctex=1','-file-line-error',file],{cwd,shell:false});
    c.stdout.on('data',d=>output.append(d.toString())); c.stderr.on('data',d=>output.append(d.toString())); c.on('error',reject); c.on('close',code=>code===0?resolve():reject(new Error(`latexmk exited with code ${code}`)));
  })).catch(err=>{output.show(true);throw err;});
  if (openAfter) await openPdf(rootUri); else vscode.window.showInformationMessage(`Rendered ${file}.`);
}
async function openPdf(rootUri) { const p=rootUri.fsPath.replace(/\.tex$/i,'.pdf'); if (!fs.existsSync(p)) return vscode.window.showWarningMessage('No PDF exists yet. Render first.'); await vscode.env.openExternal(vscode.Uri.file(p)); }

async function buildFromVscode(rootUri) {
  return buildProject(rootUri.fsPath, async p => { const d=await vscode.workspace.openTextDocument(vscode.Uri.file(p)); return {text:d.getText(),version:d.version}; }, async p=>fs.existsSync(p));
}

async function resolveRootUri(uri, interactive) {
  if (!isTexUri(uri)) return uri;
  const folder=vscode.workspace.getWorkspaceFolder(uri); const cfg=vscode.workspace.getConfiguration('latexPaperDesigner',uri); const configured=String(cfg.get('rootDocument','')||'').trim();
  if (configured) { const base=folder?.uri.fsPath||path.dirname(uri.fsPath); const p=path.isAbsolute(configured)?configured:path.resolve(base,configured); if(fs.existsSync(p)) return vscode.Uri.file(p); }
  try { const d=await vscode.workspace.openTextDocument(uri); const p=parseLatexFile(d.getText()); if(!p.fragment && p.documentClass) return uri; } catch(_){}
  if(!folder) return uri;
  const candidates=await vscode.workspace.findFiles(new vscode.RelativePattern(folder,'**/*.tex'),'**/{.git,node_modules}/**',120); const matches=[];
  for(const c of candidates){ try{const d=await vscode.workspace.openTextDocument(c);const p=parseLatexFile(d.getText());if(p.fragment||!p.documentClass)continue;const pr=await buildFromVscode(c);if(pr.files.has(path.resolve(uri.fsPath)))matches.push(c);}catch(_){} }
  if(matches.length===1)return matches[0]; if(matches.length>1&&interactive){const pick=await vscode.window.showQuickPick(matches.map(x=>({label:path.basename(x.fsPath),description:projectRelative(folder.uri.fsPath,x.fsPath),uri:x})),{title:'Choose root LaTeX document'});return pick?.uri||uri;} return matches[0]||uri;
}

function commandValueSimple(text,name){const re=new RegExp('\\\\'+name+'\\s*\\{([^}]*)\\}');return re.exec(text)?.[1]||'';}
function isTexUri(uri){return Boolean(uri&&path.extname(uri.fsPath||'').toLowerCase()==='.tex');}
function sanitizeFileName(name){const ext=path.extname(name).toLowerCase();const stem=path.basename(name,path.extname(name)).replace(/[^A-Za-z0-9._-]+/g,'-').replace(/^-+|-+$/g,'')||'figure';return `${stem}${ext}`;}
async function uniqueFilePath(dir,name){const ext=path.extname(name),stem=path.basename(name,ext);let p=path.join(dir,name),i=2;while(fs.existsSync(p))p=path.join(dir,`${stem}-${i++}${ext}`);return p;}
function humanizeName(stem){return stem.replace(/[-_]+/g,' ').replace(/\b\w/g,c=>c.toUpperCase());}
function slugify(s){return String(s||'item').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'item';}
function uniqueLabel(existing,prefix,stem){const set=new Set(existing),base=`${prefix}:${slugify(stem)}`;let x=base,i=2;while(set.has(x))x=`${base}-${i++}`;return x;}
function defaultArticleTemplate(){return `\\documentclass{article}\n\n\\usepackage{amsmath}\n\\usepackage{amssymb}\n\\usepackage{amsthm}\n\\usepackage{graphicx}\n\\usepackage{hyperref}\n\n\\newtheorem{theorem}{Theorem}\n\\newtheorem{lemma}[theorem]{Lemma}\n\\theoremstyle{definition}\n\\newtheorem{definition}[theorem]{Definition}\n\\newtheorem{example}[theorem]{Example}\n\\theoremstyle{remark}\n\\newtheorem{remark}[theorem]{Remark}\n\n\\title{Untitled Paper}\n\\author{Author Name}\n\\date{\\today}\n\n\\begin{document}\n\n\\maketitle\n\n\\begin{abstract}\nWrite the abstract here.\n\\end{abstract}\n\n\\section{Introduction}\n\\label{sec:introduction}\n\nStart writing here.\n\n\\end{document}\n`;}
function deactivate(){}
module.exports={activate,deactivate};
