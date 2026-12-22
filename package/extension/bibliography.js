'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { serializeFile } = require('./serializer');

function stripOuter(value) {
  let s = String(value || '').trim();
  if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('"') && s.endsWith('"'))) s = s.slice(1, -1);
  return s.replace(/\s+/g, ' ').trim();
}

function readBalanced(text, start, open = '{', close = '}') {
  if (text[start] !== open) return null;
  let depth = 0, escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return { value: text.slice(start + 1, i), end: i + 1 };
    }
  }
  return null;
}

function splitTopLevelFields(body) {
  const fields = [];
  let start = 0, brace = 0, quote = false, escaped = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (ch === '"' && brace === 0) { quote = !quote; continue; }
    if (quote) continue;
    if (ch === '{') brace++;
    else if (ch === '}') brace = Math.max(0, brace - 1);
    else if (ch === ',' && brace === 0) { fields.push(body.slice(start, i)); start = i + 1; }
  }
  fields.push(body.slice(start));
  return fields;
}

function parseBibTeX(text, source = '') {
  const src = String(text || '');
  const entries = [];
  const re = /@([A-Za-z]+)\s*\{\s*([^,\s]+)\s*,/g;
  let m;
  while ((m = re.exec(src))) {
    const type = m[1].toLowerCase();
    if (type === 'comment' || type === 'preamble' || type === 'string') continue;
    const open = src.indexOf('{', m.index);
    const whole = readBalanced(src, open);
    if (!whole) continue;
    const comma = whole.value.indexOf(',');
    if (comma < 0) { re.lastIndex = whole.end; continue; }
    const key = whole.value.slice(0, comma).trim();
    const fieldBody = whole.value.slice(comma + 1);
    const fields = {};
    for (const raw of splitTopLevelFields(fieldBody)) {
      const eq = raw.indexOf('=');
      if (eq < 0) continue;
      const name = raw.slice(0, eq).trim().toLowerCase();
      const value = stripOuter(raw.slice(eq + 1));
      if (name) fields[name] = value;
    }
    entries.push({
      key,
      type,
      title: fields.title || '',
      author: fields.author || fields.editor || '',
      year: fields.year || fields.date || '',
      venue: fields.journal || fields.booktitle || fields.publisher || '',
      source,
      fields
    });
    re.lastIndex = whole.end;
  }
  return entries;
}

function declaredBibTargets(project) {
  const targets = [];
  for (const file of project.files.values()) {
    const text = serializeFile(file);
    let m;
    const bib = /\\bibliography\s*\{([^}]*)\}/g;
    while ((m = bib.exec(text))) {
      for (const part of m[1].split(',')) if (part.trim()) targets.push({ owner: file.path, target: part.trim() });
    }
    const add = /\\addbibresource(?:\s*\[[^\]]*\])?\s*\{([^}]*)\}/g;
    while ((m = add.exec(text))) if (m[1].trim()) targets.push({ owner: file.path, target: m[1].trim() });
  }
  return targets;
}

function candidateBibPaths(project, owner, target) {
  let t = String(target || '').trim();
  if (!t) return [];
  if (!path.extname(t)) t += '.bib';
  if (path.isAbsolute(t)) return [path.normalize(t)];
  return [...new Set([
    path.resolve(project.rootDir, t),
    path.resolve(path.dirname(owner || project.rootPath), t)
  ].map(path.normalize))];
}

async function loadBibliography(project, additionalFiles = []) {
  const files = new Set();
  for (const d of declaredBibTargets(project)) {
    for (const p of candidateBibPaths(project, d.owner, d.target)) {
      try { await fsp.access(p); files.add(p); break; } catch (_) {}
    }
  }
  // A conventional references.bib is useful even before the user has added \bibliography.
  for (const conventional of ['references.bib', 'bibliography.bib', 'refs.bib']) {
    const p = path.join(project.rootDir, conventional);
    try { await fsp.access(p); files.add(p); } catch (_) {}
  }
  for (const file of additionalFiles) files.add(path.resolve(file));
  const entries = [];
  for (const file of files) {
    try {
      const text = await fsp.readFile(file, 'utf8');
      entries.push(...parseBibTeX(text, path.relative(project.rootDir, file).split(path.sep).join('/')));
    } catch (_) {}
  }
  const byKey = new Map();
  for (const e of entries) if (!byKey.has(e.key)) byKey.set(e.key, e);
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

module.exports = { parseBibTeX, declaredBibTargets, candidateBibPaths, loadBibliography };
