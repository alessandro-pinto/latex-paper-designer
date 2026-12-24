'use strict';

const path = require('path');

const { headingCommands, isQuote } = require('./media/latex');
const SECTION_COMMANDS = new Map(headingCommands.map((command, level) => [command, level]));
const THEOREM_ENVS = new Set(['theorem','lemma','proposition','corollary','definition','example','remark','proof','assumption','axiom','conjecture','claim']);
const DEFAULT_THEOREM_DEFINITIONS = [...THEOREM_ENVS].map(env => ({ env, displayName: env.replace(/(^|[_-])\w/g, x => x.replace(/[_-]/, ' ').toUpperCase()), numbered: env !== 'proof', sharedCounter: '', within: '', source: 'builtin' }));
const MATH_ENVS = new Set(['equation','equation*','align','align*','gather','gather*','multline','multline*','flalign','flalign*','alignat','alignat*']);
const LIST_ENVS = new Set(['itemize','enumerate']);
const ALGORITHM_ENVS = new Set(['algorithm','algorithm*','algorithmic','algorithmic*','algorithmicx']);
const TABLE_ENVS = new Set(['table','table*','tabular','tabular*','tabularx','longtable']);
const TABULAR_ENVS = new Set(['tabular','tabular*','tabularx','longtable']);
const MULTILINE_MATH_ENVS = new Set(['align','align*','alignat','alignat*','flalign','flalign*','gather','gather*']);

function makeText(value) { return value ? [{ type: 'text', text: value }] : []; }

function readGroup(text, start, open = '{', close = '}') {
  if (text[start] !== open) return null;
  let depth = 1;
  let i = start + 1;
  let escaped = false;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    // A brace group can protect a closing bracket in an optional argument.
    if (open === '[' && ch === '{') {
      const nested = readGroup(text, i);
      if (!nested) return null;
      i = nested.end - 1;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return { value: text.slice(start + 1, i), start, end: i + 1 };
    }
  }
  return null;
}

function skipSpace(text, i) { while (i < text.length && /\s/.test(text[i])) i++; return i; }

function readCommand(text, pos) {
  if (text[pos] !== '\\') return null;
  let i = pos + 1;
  if (i >= text.length) return { name: '', start: pos, end: i };
  if (!/[A-Za-z@]/.test(text[i])) return { name: text[i], start: pos, end: i + 1 };
  while (i < text.length && /[A-Za-z@]/.test(text[i])) i++;
  if (text[i] === '*') i++;
  return { name: text.slice(pos + 1, i), start: pos, end: i };
}

function readCommandArgument(text, commandEnd) {
  let i = skipSpace(text, commandEnd);
  let optional = null;
  if (text[i] === '[') { optional = readGroup(text, i, '[', ']'); if (optional) i = skipSpace(text, optional.end); }
  const arg = readGroup(text, i);
  return { optional, arg, end: arg ? arg.end : commandEnd };
}

function extractEnvironment(text, pos) {
  const cmd = readCommand(text, pos);
  if (!cmd || cmd.name !== 'begin') return null;
  const { arg, end } = readCommandArgument(text, cmd.end);
  if (!arg) return null;
  const env = arg.value.trim();
  let bodyStart = end;
  let optional = null;
  let cursor = skipSpace(text, end);
  if (!isQuote(env) && text[cursor] === '[') { optional = readGroup(text, cursor, '[', ']'); if (optional) bodyStart = optional.end; }
  const re = new RegExp('\\\\(begin|end)\\s*\\{' + escapeRegex(env) + '\\}', 'g');
  re.lastIndex = bodyStart;
  let depth = 1;
  let m;
  while ((m = re.exec(text))) {
    if (m[1] === 'begin') depth++;
    else depth--;
    if (depth === 0) {
      return { env, optional: optional?.value || '', start: pos, beginEnd: bodyStart, bodyStart, bodyEnd: m.index, end: re.lastIndex, body: text.slice(bodyStart, m.index), raw: text.slice(pos, re.lastIndex) };
    }
  }
  return null;
}

function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function splitDocument(text) {
  const begin = /\\begin\s*\{document\}/m.exec(text);
  if (!begin) return { fragment: true, preamble: '', body: text, trailer: '' };
  const bodyStart = begin.index + begin[0].length;
  const endRe = /\\end\s*\{document\}/g;
  endRe.lastIndex = bodyStart;
  let last = null, m;
  while ((m = endRe.exec(text))) last = m;
  const bodyEnd = last ? last.index : text.length;
  return {
    fragment: false,
    preamble: text.slice(0, bodyStart),
    body: text.slice(bodyStart, bodyEnd),
    trailer: last ? text.slice(last.index) : '\\end{document}\n'
  };
}

function commandValue(text, name) {
  const re = new RegExp('\\\\' + escapeRegex(name) + '\\s*\\{', 'g');
  const m = re.exec(text);
  if (!m) return '';
  const brace = text.indexOf('{', m.index);
  const g = readGroup(text, brace);
  return g ? g.value : '';
}

function extractTheoremDefinitions(text) {
  const defs = new Map();
  const src = String(text || '');
  let i = 0;
  while (i < src.length) {
    const at = src.indexOf('\\newtheorem', i);
    if (at < 0) break;
    const cmd = readCommand(src, at);
    if (!cmd || (cmd.name !== 'newtheorem' && cmd.name !== 'newtheorem*')) { i = at + 1; continue; }
    let p = skipSpace(src, cmd.end);
    const envGroup = readGroup(src, p);
    if (!envGroup) { i = cmd.end; continue; }
    const env = envGroup.value.trim();
    p = skipSpace(src, envGroup.end);
    let sharedCounter = '';
    if (src[p] === '[') {
      const shared = readGroup(src, p, '[', ']');
      if (shared) { sharedCounter = shared.value.trim(); p = skipSpace(src, shared.end); }
    }
    const titleGroup = readGroup(src, p);
    if (!titleGroup || !env) { i = envGroup.end; continue; }
    p = skipSpace(src, titleGroup.end);
    let within = '';
    if (src[p] === '[') {
      const w = readGroup(src, p, '[', ']');
      if (w) { within = w.value.trim(); p = w.end; }
    }
    defs.set(env, {
      env,
      displayName: titleGroup.value.trim() || env,
      numbered: cmd.name !== 'newtheorem*',
      sharedCounter,
      within,
      source: src.slice(at, p)
    });
    i = Math.max(p, at + 1);
  }
  return [...defs.values()];
}

function extractMathMacros(text) {
  const macros = new Map();
  const src = String(text || '');
  const commands = ['newcommand', 'renewcommand', 'providecommand'];
  let i = 0;
  while (i < src.length) {
    const at = src.indexOf('\\', i);
    if (at < 0) break;
    const cmd = readCommand(src, at);
    if (!cmd || !commands.includes(cmd.name.replace(/\*$/, ''))) { i = at + 1; continue; }
    let p = skipSpace(src, cmd.end);
    let macroName = '';
    if (src[p] === '{') {
      const g = readGroup(src, p);
      if (!g) { i = cmd.end; continue; }
      const m = /^\\([A-Za-z@]+)$/.exec(g.value.trim());
      if (!m) { i = g.end; continue; }
      macroName = m[1]; p = skipSpace(src, g.end);
    } else if (src[p] === '\\') {
      const mc = readCommand(src, p);
      if (!mc || !/^[A-Za-z@]+$/.test(mc.name)) { i = cmd.end; continue; }
      macroName = mc.name.replace(/\*$/, ''); p = skipSpace(src, mc.end);
    } else { i = cmd.end; continue; }
    let arity = 0;
    if (src[p] === '[') {
      const n = readGroup(src, p, '[', ']');
      if (!n || !/^\d+$/.test(n.value.trim())) { i = p + 1; continue; }
      arity = Number(n.value.trim()); p = skipSpace(src, n.end);
    }
    // Optional default arguments need full TeX argument semantics; leave those
    // to raw rendering rather than approximating them incorrectly.
    if (src[p] === '[') { const d = readGroup(src, p, '[', ']'); i = d ? d.end : p + 1; continue; }
    const body = readGroup(src, p);
    if (!body || arity < 0 || arity > 9) { i = p + 1; continue; }
    macros.set(macroName, { name: macroName, arity, body: body.value, command: cmd.name.replace(/\*$/, ''), source: src.slice(at, body.end) });
    i = body.end;
  }
  return [...macros.values()];
}

// Ignore comments only while scanning definitions. Escaped percent signs
// are literal, and a TeX comment consumes the following line break.
function definitionSource(text) {
  return String(text || '').replace(/\\endinput(?![A-Za-z@])[\s\S]*|\\.|%[^\n]*(?:\n[ \t]*)?/g,
    token => token.startsWith('%') || token.startsWith('\\endinput') ? '' : token);
}

function extractLatexDefinitions(text) {
  const source = definitionSource(text);
  return { theoremDefinitions: extractTheoremDefinitions(source), mathMacros: extractMathMacros(source) };
}

function parseLatexFile(text, options = {}) {
  const parts = options.fragment ? { fragment: true, preamble: '', body: text, trailer: '' } : splitDocument(text);
  const documentClass = commandValue(parts.preamble, 'documentclass');
  const metadata = {
    title: commandValue(parts.preamble, 'title'),
    author: commandValue(parts.preamble, 'author'),
    date: commandValue(parts.preamble, 'date')
  };
  const definitions = extractLatexDefinitions(text);
  const theoremEnvs = new Set(THEOREM_ENVS);
  for (const env of options.theoremEnvs || []) theoremEnvs.add(typeof env === 'string' ? env : env?.env);
  for (const def of definitions.theoremDefinitions) theoremEnvs.add(def.env);
  theoremEnvs.delete(undefined); theoremEnvs.delete('');
  const blocks = parseBlocks(parts.body, { theoremEnvs });
  return { ...parts, documentClass, metadata, blocks, ...definitions };
}

function parseBlocks(text, options = {}) {
  const blocks = [];
  let i = 0;
  while (i < text.length) {
    const wsStart = i;
    while (i < text.length && /[ \t\r\n]/.test(text[i])) i++;
    if (i >= text.length) break;

    // Standalone comment line is preserved exactly.
    if (text[i] === '%') {
      const e = text.indexOf('\n', i);
      const end = e < 0 ? text.length : e + 1;
      blocks.push({ type: 'raw', latex: text.slice(i, end), display: 'comment' });
      i = end;
      continue;
    }

    if (text.startsWith('\\[', i)) {
      const end = findUnescaped(text, '\\]', i + 2);
      const bodyEnd = end < 0 ? text.length : end;
      blocks.push({ type: 'math', display: true, delimiter: 'bracket', latex: text.slice(i + 2, bodyEnd).trim() });
      i = end < 0 ? text.length : end + 2;
      continue;
    }
    if (text.startsWith('$$', i)) {
      const end = findUnescaped(text, '$$', i + 2);
      blocks.push({ type: 'math', display: true, delimiter: 'dollar', latex: text.slice(i + 2, end < 0 ? text.length : end).trim() });
      i = end < 0 ? text.length : end + 2;
      continue;
    }

    const cmd = readCommand(text, i);
    if (cmd && SECTION_COMMANDS.has(cmd.name.replace(/\*$/, ''))) {
      const baseName = cmd.name.replace(/\*$/, '');
      const { arg, end, optional } = readCommandArgument(text, cmd.end);
      if (arg) {
        let j = skipSpace(text, end);
        let label = '';
        const lc = readCommand(text, j);
        if (lc && lc.name === 'label') {
          const la = readCommandArgument(text, lc.end).arg;
          if (la) { label = la.value.trim(); j = la.end; }
        }
        blocks.push({ type: 'section', level: SECTION_COMMANDS.get(baseName), command: cmd.name, shortTitle: optional?.value ?? null, title: parseInline(arg.value), label });
        i = j;
        continue;
      }
    }

    if (cmd && (cmd.name === 'input' || cmd.name === 'include')) {
      const { arg, end } = readCommandArgument(text, cmd.end);
      if (arg) {
        blocks.push({ type: 'include', command: cmd.name, target: arg.value.trim() });
        i = end;
        continue;
      }
    }

    if (cmd && cmd.name === 'begin') {
      const env = extractEnvironment(text, i);
      if (env) {
        blocks.push(parseEnvironment(env, options));
        i = env.end;
        continue;
      }
    }

    const end = findParagraphEnd(text, i);
    const raw = text.slice(i, end).trim();
    if (raw) blocks.push({ type: 'paragraph', inlines: parseInline(raw) });
    i = Math.max(end, i + 1);
  }
  return blocks;
}

function parseEnvironment(env, options = {}) {
  const name = env.env;
  if (LIST_ENVS.has(name)) {
    return { type: 'list', ordered: name === 'enumerate', env: name, optional: env.optional || '', items: splitListItems(env.body).map(item => ({ blocks: parseBlocks(item, options) })) };
  }
  if (MATH_ENVS.has(name)) {
    if (MULTILINE_MATH_ENVS.has(name)) {
      return { type: 'math', display: true, env: name, latex: env.body.trim(), label: firstLabel(env.body), labelInBody: true };
    }
    const { body, label } = takeLabel(env.body);
    return { type: 'math', display: true, env: name, latex: body.trim(), label, labelInBody: false };
  }
  if (name === 'figure' || name === 'figure*') return parseFigure(env);
  if (TABLE_ENVS.has(name)) return parseTable(env);
  if (ALGORITHM_ENVS.has(name)) return parseAlgorithm(env);
  const theoremEnvs = options.theoremEnvs || THEOREM_ENVS;
  if (theoremEnvs.has(name) || name === 'abstract' || isQuote(name)) {
    // Only a leading label belongs unambiguously to this environment. Leave
    // later labels in place so a nested equation keeps its own reference.
    const { body, label } = /^\s*\\label\s*\{/.test(env.body)
      ? takeLabel(env.body)
      : { body: env.body, label: '' };
    return { type: 'environment', env: name, optional: env.optional || '', label, blocks: parseBlocks(body, options), theoremLike: theoremEnvs.has(name) };
  }
  return { type: 'raw', latex: env.raw, display: 'environment', env: name };
}

function takeLabel(body) {
  const re = /\\label\s*\{/g;
  const m = re.exec(body);
  if (!m) return { body, label: '' };
  const brace = body.indexOf('{', m.index);
  const g = readGroup(body, brace);
  if (!g) return { body, label: '' };
  return { body: body.slice(0, m.index) + body.slice(g.end), label: g.value.trim() };
}

function firstLabel(body) {
  const re = /\\label\s*\{/g;
  const m = re.exec(body || '');
  if (!m) return '';
  const brace = body.indexOf('{', m.index);
  const g = readGroup(body, brace);
  return g ? g.value.trim() : '';
}

function parseAlgorithm(env) {
  const raw = env.raw;
  const caption = commandArgumentValue(env.body, 'caption');
  const label = commandArgumentValue(env.body, 'label');
  let algorithmBody = env.body;
  const nested = findNestedEnvironment(env.body, ['algorithmic', 'algorithmic*', 'algorithmicx']);
  if (nested) algorithmBody = nested.body;
  return {
    type: 'algorithm',
    env: env.env,
    optional: env.optional || '',
    caption: caption || '',
    label: label || '',
    latex: raw,
    displayText: algorithmDisplayText(algorithmBody)
  };
}

function commandArgumentValue(text, name) {
  const re = new RegExp('\\\\' + escapeRegex(name) + '\\s*\\{', 'm');
  const m = re.exec(text || '');
  if (!m) return '';
  const brace = text.indexOf('{', m.index);
  const g = readGroup(text, brace);
  return g ? g.value.trim() : '';
}

function findNestedEnvironment(text, names) {
  let i = 0;
  while (i < text.length) {
    const idx = text.indexOf('\\begin', i);
    if (idx < 0) return null;
    const e = extractEnvironment(text, idx);
    if (!e) { i = idx + 6; continue; }
    if (names.includes(e.env)) return e;
    i = e.end;
  }
  return null;
}

function algorithmDisplayText(body) {
  let s = String(body || '').replace(/\r/g, '');
  // Remove float-level metadata that should be shown in the card heading instead.
  s = s.replace(/\\(?:caption|label)\s*\{[^{}]*\}/g, '');
  // Common algorithmic / algorithmicx commands.  This is display-only; the
  // original LaTeX is retained byte-for-byte in the `latex` field.
  const simple = [
    ['Statex', ''], ['State', ''], ['Require', 'Require: '], ['Ensure', 'Ensure: '],
    ['Return', 'return '], ['Else', 'else\n'], ['EndIf', 'end if\n'], ['EndFor', 'end for\n'],
    ['EndWhile', 'end while\n'], ['EndProcedure', 'end procedure\n'], ['EndFunction', 'end function\n']
  ];
  for (const [cmd, repl] of simple) s = s.replace(new RegExp('\\\\' + cmd + '\\b[ \t]*', 'gi'), repl);
  const braced = [
    ['If', x => `if ${x} then`], ['ElsIf', x => `else if ${x} then`],
    ['For', x => `for ${x}`], ['ForAll', x => `for all ${x}`], ['While', x => `while ${x}`],
    ['KwData', x => `Data: ${x}`], ['KwResult', x => `Result: ${x}`], ['KwIn', x => `Input: ${x}`], ['KwOut', x => `Output: ${x}`]
  ];
  for (const [cmd, fn] of braced) {
    const re = new RegExp('\\\\' + cmd + '\\s*\\{([^{}]*)\\}', 'gi');
    s = s.replace(re, (_m, x) => fn(x));
  }
  s = s.replace(/\\(?:begin|end)\s*\{(?:algorithmic\*?|algorithmicx)\}(?:\[[^\]]*\])?/g, '');
  s = s.replace(/^[ \t]+/gm, '').replace(/[ \t]+$/gm, '');
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

function parseTable(env) {
  const raw = env.raw;
  const caption = commandArgumentValue(env.body, 'caption');
  const label = commandArgumentValue(env.body, 'label');
  let tabular = TABULAR_ENVS.has(env.env) ? env : findNestedEnvironment(env.body, [...TABULAR_ENVS]);
  let columnSpec = '';
  let tabularEnv = tabular?.env || '';
  if (tabular) {
    let i = skipSpace(tabular.body, 0);
    // tabularx and tabular* have a leading width argument. tabular* may also
    // place an optional vertical-position argument between width and columns.
    let g = readGroup(tabular.body, i);
    if (g && (tabular.env === 'tabularx' || tabular.env === 'tabular*')) {
      i = skipSpace(tabular.body, g.end);
      if (tabular.body[i] === '[') { const opt = readGroup(tabular.body, i, '[', ']'); if (opt) i = skipSpace(tabular.body, opt.end); }
      g = readGroup(tabular.body, i);
    }
    if (g) columnSpec = g.value.trim();
  }
  return {
    type: 'table', env: env.env, placement: env.optional || '', caption, label,
    latex: raw, tabularEnv, columnSpec
  };
}

function parseFigure(env) {
  // The visual figure supports one image, caption and label. Preserve the
  // entire source when rebuilding those fields would discard anything else.
  const raw = { type: 'raw', latex: env.raw, display: 'environment', env: env.env };
  const fields = new Map();
  let i = skipSpace(env.body, 0);
  while (i < env.body.length) {
    const cmd = readCommand(env.body, i);
    if (!cmd || fields.has(cmd.name)) return raw;
    if (cmd.name === 'centering') {
      fields.set(cmd.name, true);
      i = skipSpace(env.body, cmd.end);
      continue;
    }
    if (!['includegraphics', 'caption', 'label'].includes(cmd.name)) return raw;
    const field = readCommandArgument(env.body, cmd.end);
    if (!field.arg || (field.optional && cmd.name !== 'includegraphics')) return raw;
    fields.set(cmd.name, field);
    i = skipSpace(env.body, field.end);
  }
  const image = fields.get('includegraphics');
  if (!image) return raw;
  return {
    type: 'figure', env: env.env, placement: env.optional || 't',
    path: image.arg.value.trim(), options: image.optional?.value || 'width=0.8\\linewidth',
    caption: parseInline(fields.get('caption')?.arg.value || ''),
    label: fields.get('label')?.arg.value.trim() || ''
  };
}

function splitListItems(body) {
  const starts = [];
  let i = 0, brace = 0, math = null;
  const envStack = [];
  while (i < body.length) {
    if (math) {
      if (math === '$' && body[i] === '$' && body[i - 1] !== '\\') { math = null; i++; continue; }
      if (math === '$$' && body.startsWith('$$', i)) { math = null; i += 2; continue; }
      if (math === '\\)' && body.startsWith('\\)', i)) { math = null; i += 2; continue; }
      if (math === '\\]' && body.startsWith('\\]', i)) { math = null; i += 2; continue; }
      i++; continue;
    }
    if (body.startsWith('$$', i)) { math = '$$'; i += 2; continue; }
    if (body.startsWith('\\(', i)) { math = '\\)'; i += 2; continue; }
    if (body.startsWith('\\[', i)) { math = '\\]'; i += 2; continue; }
    if (body[i] === '$' && body[i - 1] !== '\\') { math = '$'; i++; continue; }
    if (body[i] === '{' && body[i - 1] !== '\\') { brace++; i++; continue; }
    if (body[i] === '}' && body[i - 1] !== '\\') { brace = Math.max(0, brace - 1); i++; continue; }
    if (body.startsWith('\\begin', i)) {
      const c = readCommand(body, i); const a = readCommandArgument(body, c.end).arg;
      if (a) { envStack.push(a.value.trim()); i = a.end; continue; }
    }
    if (body.startsWith('\\end', i)) {
      const c = readCommand(body, i); const a = readCommandArgument(body, c.end).arg;
      if (a) { envStack.pop(); i = a.end; continue; }
    }
    if (brace === 0 && envStack.length === 0 && body.startsWith('\\item', i)) {
      const after = i + 5;
      if (!/[A-Za-z@]/.test(body[after] || '')) starts.push({ start: i, content: skipItemOptional(body, after) });
    }
    i++;
  }
  if (!starts.length) return [body.trim()].filter(Boolean);
  return starts.map((s, idx) => body.slice(s.content, idx + 1 < starts.length ? starts[idx + 1].start : body.length).trim()).filter(Boolean);
}

function skipItemOptional(body, i) {
  i = skipSpace(body, i);
  if (body[i] === '[') { const g = readGroup(body, i, '[', ']'); if (g) i = g.end; }
  return skipSpace(body, i);
}

function findParagraphEnd(text, start) {
  let i = start, brace = 0, math = null;
  while (i < text.length) {
    if (math) {
      if (math === '$' && text[i] === '$' && text[i - 1] !== '\\') { math = null; i++; continue; }
      if (math === '$$' && text.startsWith('$$', i)) { math = null; i += 2; continue; }
      if (math === '\\)' && text.startsWith('\\)', i)) { math = null; i += 2; continue; }
      i++; continue;
    }
    if (text.startsWith('$$', i)) { math = '$$'; i += 2; continue; }
    if (text.startsWith('\\(', i)) { math = '\\)'; i += 2; continue; }
    if (text[i] === '\\' && /[\\{}$%]/.test(text[i + 1] || '')) { i += 2; continue; }
    if (text[i] === '%') {
      const newline = text.indexOf('\n', i);
      if (newline < 0) return text.length;
      i = newline;
    }
    if (text[i] === '$') { math = '$'; i++; continue; }
    if (text[i] === '{') { brace++; i++; continue; }
    if (text[i] === '}') { brace = Math.max(0, brace - 1); i++; continue; }
    if (brace === 0 && text[i] === '\n') {
      let j = i + 1;
      while (j < text.length && /[ \t\r]/.test(text[j])) j++;
      if (text[j] === '\n' || isBlockStart(text, skipSpace(text, j))) return i;
    }
    i++;
  }
  return text.length;
}

function isBlockStart(text, i) {
  if (text.startsWith('\\[', i) || text.startsWith('$$', i)) return true;
  const c = readCommand(text, i);
  if (!c) return false;
  const base = c.name.replace(/\*$/, '');
  return SECTION_COMMANDS.has(base) || c.name === 'begin' || c.name === 'input' || c.name === 'include';
}

function findUnescaped(text, needle, start) {
  let i = start;
  while ((i = text.indexOf(needle, i)) >= 0) {
    let slashes = 0, j = i - 1;
    while (j >= 0 && text[j--] === '\\') slashes++;
    if (slashes % 2 === 0) return i;
    i += needle.length;
  }
  return -1;
}

function parseInline(text) {
  const out = [];
  let buf = '';
  const flush = () => { if (buf) { out.push({ type: 'text', text: buf }); buf = ''; } };
  let i = 0;
  while (i < text.length) {
    if (text[i] === '~' && text[i - 1] !== '\\') { flush(); out.push({ type: 'raw', latex: '~' }); i++; continue; }
    if (text[i] === '%') {
      flush();
      const e = text.indexOf('\n', i);
      const end = e < 0 ? text.length : e;
      out.push({ type: 'raw', latex: text.slice(i, end) });
      i = end; continue;
    }
    if (text.startsWith('\\(', i)) {
      const e = findUnescaped(text, '\\)', i + 2); if (e >= 0) { flush(); out.push({ type: 'math', latex: text.slice(i + 2, e), delimiter: 'paren' }); i = e + 2; continue; }
    }
    if (text[i] === '$' && text[i - 1] !== '\\' && text[i + 1] !== '$') {
      const e = findUnescaped(text, '$', i + 1); if (e >= 0) { flush(); out.push({ type: 'math', latex: text.slice(i + 1, e), delimiter: 'dollar' }); i = e + 1; continue; }
    }
    if (text[i] === '\\') {
      if (text.startsWith('\\\\', i)) { flush(); out.push({ type: 'hard_break' }); i += 2; continue; }
      const c = readCommand(text, i);
      if (!c) { buf += text[i++]; continue; }
      const name = c.name.replace(/\*$/, '');
      if (c.name === 'todo') {
        const { optional, arg } = readCommandArgument(text, c.end);
        if (arg) {
          flush();
          out.push({ type: 'todo', options: optional?.value ?? null, body: arg.value });
          i = arg.end;
          continue;
        }
      }
      if (['emph','textit','textbf','texttt','underline','textsc'].includes(name)) {
        const a = readCommandArgument(text, c.end).arg;
        if (a) { flush(); out.push({ type: 'mark', mark: name === 'textit' ? 'emph' : name, children: parseInline(a.value) }); i = a.end; continue; }
      }
      if (['ref','eqref','autoref','cref','Cref','pageref','cite','citep','citet','parencite','textcite','autocite','footcite','smartcite'].includes(name)) {
        const a = readCommandArgument(text, c.end).arg;
        if (a) { const isCitation = ['cite','citep','citet','parencite','textcite','autocite','footcite','smartcite'].includes(name); flush(); out.push({ type: isCitation ? 'citation' : 'reference', command: name, target: a.value.trim() }); i = a.end; continue; }
      }
      if (name === 'label') {
        const a = readCommandArgument(text, c.end).arg;
        if (a) { flush(); out.push({ type: 'label', value: a.value.trim() }); i = a.end; continue; }
      }
      if (c.name.length === 1 && '%_$&#{}~^'.includes(c.name)) { buf += c.name; i = c.end; continue; }
      // Preserve an unknown macro, including immediately attached []/{} arguments, as one atomic raw node.
      let end = c.end, cursor = c.end;
      for (let n = 0; n < 3; n++) {
        cursor = skipSpace(text, cursor);
        const open = text[cursor];
        if (open !== '{' && open !== '[') break;
        const g = readGroup(text, cursor, open, open === '{' ? '}' : ']');
        if (!g) break;
        end = g.end; cursor = g.end;
      }
      flush(); out.push({ type: 'raw', latex: text.slice(i, end) }); i = end; continue;
    }
    buf += text[i++];
  }
  flush();
  return mergeText(out);
}

function mergeText(nodes) {
  const out = [];
  for (const n of nodes) {
    if (n.type === 'text' && out.length && out[out.length - 1].type === 'text') out[out.length - 1].text += n.text;
    else out.push(n);
  }
  return out;
}

function plainInline(nodes) {
  let s = '';
  for (const n of nodes || []) {
    if (n.type === 'text') s += n.text;
    else if (n.type === 'mark') s += plainInline(n.children);
    else if (n.type === 'math') s += n.latex;
    else if (n.type === 'reference' || n.type === 'citation') s += n.target;
    else if (n.type === 'raw') s += n.latex;
    else if (n.type === 'hard_break') s += '\n';
  }
  return s;
}

function collectLabels(blocks, out = []) {
  for (const b of blocks || []) {
    if (b.label) out.push({ label: b.label, type: b.type, title: b.type === 'section' ? plainInline(b.title) : b.env || b.type });
    if (b.type === 'environment') collectLabels(b.blocks, out);
    if (b.type === 'list') for (const item of b.items) collectLabels(item.blocks, out);
    if (b.type === 'paragraph') for (const n of b.inlines || []) if (n.type === 'label') out.push({ label: n.value, type: 'label', title: n.value });
  }
  return out;
}

function extractGraphicPaths(preamble) {
  const dirs = [];
  const re = /\\graphicspath\s*\{([^}]*(?:\}[^}]*)*)\}/g;
  let m;
  while ((m = re.exec(preamble || ''))) {
    const body = m[1] || '';
    const inner = /\{([^}]*)\}/g; let x;
    while ((x = inner.exec(body))) if (x[1].trim()) dirs.push(x[1].trim());
  }
  return dirs;
}

module.exports = {
  parseLatexFile, parseBlocks, parseInline, plainInline, collectLabels, extractGraphicPaths,
  readGroup, readCommand, readCommandArgument, splitDocument, SECTION_COMMANDS, THEOREM_ENVS, DEFAULT_THEOREM_DEFINITIONS,
  extractTheoremDefinitions, extractMathMacros, extractLatexDefinitions, definitionSource
};
