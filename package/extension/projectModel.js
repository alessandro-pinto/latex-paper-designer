'use strict';

const path = require('path');
const {
  parseLatexFile, collectLabels, plainInline, extractGraphicPaths, DEFAULT_THEOREM_DEFINITIONS,
  splitDocument, extractLatexDefinitions, definitionSource, readCommand, readCommandArgument, readGroup
} = require('./parser');

function slash(p) { return p.split(path.sep).join('/'); }
function projectRelative(rootDir, p) { return slash(path.relative(rootDir, p)) || path.basename(p); }

function candidateIncludePaths(rootDir, ownerPath, target) {
  const t = String(target || '').trim();
  if (!t || /[\\#{}]/.test(t)) return [];
  const p = path.extname(t) ? t : `${t}.tex`;
  if (path.isAbsolute(p)) return [path.normalize(p)];
  return [...new Set([path.resolve(rootDir, p), path.resolve(path.dirname(ownerPath), p)].map(path.normalize))];
}

async function resolveInclude(rootDir, ownerPath, target, exists) {
  for (const p of candidateIncludePaths(rootDir, ownerPath, target)) if (await exists(p)) return p;
  return null;
}

// A package can be a system dependency (e.g. amsmath) or a project .sty.
// Only read local files. Missing system packages are normal for the preview.
async function resolvePackage(rootDir, ownerPath, target, exists) {
  if (!target || /[\\#{}]/.test(target) || path.isAbsolute(target)) return null;
  const name = target.endsWith('.sty') ? target : target + '.sty';
  for (const base of new Set([rootDir, path.dirname(ownerPath)])) {
    const candidate = path.resolve(base, name);
    const relative = path.relative(rootDir, candidate);
    if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
    if (await exists(candidate)) return candidate;
  }
  return null;
}

function* definitionImports(source) {
  for (let i = 0; i < source.length;) {
    // An \input inside a macro body is not a preamble import.
    if (source[i] === '{') {
      i = readGroup(source, i)?.end || i + 1;
      continue;
    }
    if (source[i] !== '\\') { i++; continue; }
    const at = i;
    const cmd = readCommand(source, at);
    i = cmd.end;
    const isPackage = cmd.name === 'usepackage' || cmd.name === 'RequirePackage';
    if (!isPackage && cmd.name !== 'input' && cmd.name !== 'include') continue;
    const { arg, end } = readCommandArgument(source, i);
    if (!arg) continue;
    const names = isPackage ? arg.value.split(',') : [arg.value];
    const targets = names.map(name => name.trim()).filter(Boolean);
    yield { start: at, end, command: cmd.name, targets, isPackage };
    i = end;
  }
}

function assignUids(blocks, fileRel, prefix = []) {
  blocks.forEach((b, idx) => {
    const p = [...prefix, idx];
    b.uid = `${fileRel}::${p.join('.')}`;
    b.fileRelative = fileRel;
    if (b.type === 'environment') assignUids(b.blocks || [], fileRel, [...p, 'e']);
    if (b.type === 'list') {
      (b.items || []).forEach((item, itemIdx) => {
        item.uid = `${fileRel}::${p.join('.')}::item${itemIdx}`;
        assignUids(item.blocks || [], fileRel, [...p, `i${itemIdx}`]);
      });
    }
  });
}

// An ordinary autosave doesn't rebuild the editor. Reassigning positional
// IDs here would make later inspector actions target a different block.
function replaceEditorBlocks(file, blocks) {
  const ids = new Set();
  walkBlocks(blocks, block => {
    const id = block.uid;
    if (typeof id !== 'string' || !id.startsWith(file.relative + '::') || ids.has(id)) {
      throw new Error(`Invalid or duplicate block ID in ${file.relative}.`);
    }
    ids.add(id);
    block.fileRelative = file.relative;
    if (block.type === 'list') {
      (block.items || []).forEach((item, i) => { item.uid = `${id}::item${i}`; });
    }
  });
  file.blocks = blocks;
}

function blockText(block) {
  if (!block) return '';
  if (block.type === 'paragraph') return plainInline(block.inlines);
  if (block.type === 'section') return plainInline(block.title);
  if (block.type === 'figure') return plainInline(block.caption);
  if (block.type === 'math') return block.latex || '';
  if (block.type === 'table') return [block.caption || '', block.latex || ''].filter(Boolean).join(' ');
  if (block.type === 'raw') return block.latex || '';
  if (block.type === 'environment') return (block.blocks || []).map(blockText).join('\n');
  if (block.type === 'list') return (block.items || []).flatMap(x => x.blocks || []).map(blockText).join('\n');
  return '';
}

function walkBlocks(blocks, fn, parent = null) {
  for (let i = 0; i < (blocks || []).length; i++) {
    const b = blocks[i];
    if (fn(b, { array: blocks, index: i, parent }) === false) return false;
    if (b.type === 'environment' && walkBlocks(b.blocks, fn, b) === false) return false;
    if (b.type === 'list') {
      for (const item of b.items || []) if (walkBlocks(item.blocks, fn, b) === false) return false;
    }
  }
  return true;
}

// Keep document order across includes without sending an entire second copy
// of every paper and its image previews to the sidebar.
function todoEntries(blocks, files) {
  const entries = [];
  function inline(nodes) {
    if (!Array.isArray(nodes)) return;
    for (const n of nodes) {
      if (n.type === 'todo') entries.push({ type: 'todo', body: n.body });
      if (n.type === 'mark') inline(n.children);
    }
  }
  walkBlocks(blocks, b => {
    if (b.type === 'section') {
      entries.push({ type: 'section', level: b.level, uid: b.uid, title: plainInline(b.title) });
    } else if (b.type === 'include' && files?.has(b.resolvedPath)) {
      entries.push({ type: 'include', uid: b.uid, target: files.get(b.resolvedPath).relative });
    }
    inline(b.inlines || b.title || b.caption);
  });
  return entries;
}

function todoFiles(project) {
  return Array.from(project.files.values(), file => ({
    relative: file.relative, entries: todoEntries(file.blocks, project.files)
  }));
}

function todoPreamble(project, before, after) {
  const root = project.rootFile;
  if (root.fragment || project.todoDefined) return null;
  const hasTodo = blocks => todoEntries(blocks).some(entry => entry.type === 'todo');
  if (!hasTodo(after) || hasTodo(before)) return null;
  const updated = root.preamble.replace(/\\begin\s*\{document\}$/, '\\usepackage{todonotes}\n$&');
  return updated === root.preamble ? null : updated;
}

function findBlock(project, uid) {
  let found = null;
  for (const file of project.files.values()) {
    walkBlocks(file.blocks, (b, loc) => {
      if (b.uid === uid) { found = { block: b, file, ...loc }; return false; }
      return true;
    });
    if (found) break;
  }
  return found;
}

function newUid(fileRel, stem = 'new') {
  return `${fileRel}::${stem}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`;
}

async function buildProject(rootPath, readSource, exists) {
  const root = path.resolve(rootPath);
  const rootDir = path.dirname(root);
  const files = new Map();
  const warnings = [];
  const includeEdges = [];
  const definitionFiles = new Map();
  const definitionIncludeEdges = [];
  const theoremDefinitions = new Map(DEFAULT_THEOREM_DEFINITIONS.map(def => [def.env, { ...def }]));
  const mathMacros = new Map();
  const sourceCache = new Map();
  let todoDefined = false;

  async function getSource(abs) {
    abs = path.resolve(abs);
    if (!sourceCache.has(abs)) sourceCache.set(abs, await readSource(abs));
    return sourceCache.get(abs);
  }

  function absorbDefinitions(text) {
    const defs = extractLatexDefinitions(text);
    for (const def of defs.theoremDefinitions) theoremDefinitions.set(def.env, def);
    for (const macro of defs.mathMacros) {
      if (macro.command === 'providecommand' && mathMacros.has(macro.name)) continue;
      mathMacros.set(macro.name, macro);
    }
  }

  async function scanPreamble(owner, text, stack) {
    const source = definitionSource(text);
    if (/\\(?:(?:re)?newcommand\*?|providecommand|DeclareRobustCommand|def)\s*\{?\s*\\todo(?![A-Za-z@])/.test(source)) todoDefined = true;
    const relative = projectRelative(rootDir, owner);
    let start = 0;
    for (const imp of definitionImports(source)) {
      // Respect declaration order, including renewcommand after an import.
      absorbDefinitions(source.slice(start, imp.start));
      start = imp.end;
      if (imp.isPackage && imp.targets.some(name => /^(?:todonotes|todo)(?:\.sty)?$/.test(name))) todoDefined = true;
      for (const target of imp.targets) {
        const resolve = imp.isPackage ? resolvePackage : resolveInclude;
        const childPath = await resolve(rootDir, owner, target, exists);
        if (!childPath) {
          if (!imp.isPackage) warnings.push(relative + ': cannot resolve preamble \\' + imp.command + '{' + target + '}');
          continue;
        }
        definitionIncludeEdges.push({
          ownerPath: owner, ownerRelative: relative, childPath, target, command: imp.command,
        });
        if (stack.includes(childPath)) {
          warnings.push('Preamble include cycle: ' + [...stack, childPath].map(p => projectRelative(rootDir, p)).join(' → '));
          continue;
        }
        if (definitionFiles.has(childPath)) continue;
        const src = await getSource(childPath);
        definitionFiles.set(childPath, {
          path: childPath, relative: projectRelative(rootDir, childPath), name: path.basename(childPath),
          depth: stack.length, version: src.version || 0,
        });
        await scanPreamble(childPath, src.text, [...stack, childPath]);
      }
    }
    absorbDefinitions(source.slice(start));
  }

  const rootSource = await getSource(root);
  await scanPreamble(root, splitDocument(rootSource.text).preamble, [root]);

  async function load(abs, isRoot, depth, stack) {
    abs = path.resolve(abs);
    if (stack.includes(abs)) { warnings.push(`Include cycle: ${[...stack, abs].map(p => projectRelative(rootDir,p)).join(' → ')}`); return null; }
    if (files.has(abs)) return files.get(abs);
    const src = await getSource(abs);
    const parsed = parseLatexFile(src.text, { fragment: !isRoot, theoremEnvs: [...theoremDefinitions.keys()] });
    // The preamble has already been processed in import order.
    absorbDefinitions(parsed.body);
    const rel = projectRelative(rootDir, abs);
    const file = {
      path: abs, relative: rel, name: path.basename(abs), depth, version: src.version || 0,
      fragment: parsed.fragment, preamble: parsed.preamble, trailer: parsed.trailer, metadata: parsed.metadata,
      documentClass: parsed.documentClass, blocks: parsed.blocks
    };
    assignUids(file.blocks, rel);
    files.set(abs, file);
    const nextStack = [...stack, abs];
    for (const b of file.blocks) {
      if (b.type !== 'include') continue;
      const childPath = await resolveInclude(rootDir, abs, b.target, exists);
      b.resolvedPath = childPath || null;
      if (!childPath) { warnings.push(`${rel}: cannot resolve \\${b.command}{${b.target}}`); continue; }
      includeEdges.push({ ownerPath: abs, ownerRelative: rel, uid: b.uid, childPath, target: b.target, command: b.command });
      await load(childPath, false, depth + 1, nextStack);
    }
    return file;
  }

  const rootFile = await load(root, true, 0, []);
  const labels = [];
  for (const file of files.values()) {
    for (const l of collectLabels(file.blocks)) labels.push({ ...l, fileRelative: file.relative, filePath: file.path });
  }
  const graphicPaths = extractGraphicPaths(rootFile?.preamble || '');
  return {
    rootPath: root, rootDir, rootFile, files, labels, warnings, includeEdges, graphicPaths, todoDefined,
    theoremDefinitions: [...theoremDefinitions.values()], mathMacros: [...mathMacros.values()],
    definitionFiles: [...definitionFiles.values()], definitionIncludeEdges
  };
}

function flattenVisual(project) {
  const out = [];
  const visiting = new Set();
  function expand(file) {
    if (!file || visiting.has(file.path)) return;
    visiting.add(file.path);
    if (file !== project.rootFile) out.push({ type: 'fileBoundary', uid: `boundary:${file.relative}`, fileRelative: file.relative, fileName: file.name });
    for (const b of file.blocks) {
      if (b.type === 'include' && b.resolvedPath) {
        const child = project.files.get(path.resolve(b.resolvedPath));
        if (child) expand(child);
        else out.push({ ...b, includeProblem: true });
      } else out.push(b);
    }
    visiting.delete(file.path);
  }
  expand(project.rootFile);
  return out;
}

function reanchorComments(project, comments) {
  const all = [];
  for (const file of project.files.values()) walkBlocks(file.blocks, b => { all.push({ file, block: b, text: blockText(b) }); });
  for (const c of comments || []) {
    let hit = all.find(x => x.file.relative === c.fileRelative && x.block.uid === c.blockUid);
    if (!hit || (c.quote && !hit.text.includes(c.quote))) {
      const candidates = all.filter(x => x.file.relative === c.fileRelative && (!c.quote || x.text.includes(c.quote)));
      hit = candidates[0] || all.find(x => x.file.relative === c.fileRelative && x.block.type === c.blockType);
    }
    if (hit) {
      c.blockUid = hit.block.uid;
      c.blockType = hit.block.type;
      if (c.quote) {
        const at = hit.text.indexOf(c.quote);
        if (at >= 0) { c.start = at; c.end = at + c.quote.length; }
      }
    }
  }
  return comments;
}

module.exports = {
  buildProject, flattenVisual, todoFiles, todoPreamble, findBlock, walkBlocks, blockText, projectRelative,
  candidateIncludePaths, resolveInclude, assignUids, replaceEditorBlocks, newUid, reanchorComments
};
