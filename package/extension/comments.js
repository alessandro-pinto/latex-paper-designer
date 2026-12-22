'use strict';

const path = require('path');
const crypto = require('crypto');

function commentsPath(rootDir) { return path.join(rootDir, '.paper-designer', 'comments.json'); }

async function loadComments(rootDir, readFile) {
  try {
    const raw = await readFile(commentsPath(rootDir));
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.threads) ? parsed.threads : [];
  } catch (_) { return []; }
}

async function saveComments(rootDir, threads, writeFile, mkdir) {
  const dir = path.dirname(commentsPath(rootDir));
  await mkdir(dir);
  const payload = { version: 1, threads: threads || [] };
  await writeFile(commentsPath(rootDir), JSON.stringify(payload, null, 2) + '\n');
}

function newThread(anchor, text) {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
    fileRelative: anchor.fileRelative,
    blockUid: anchor.blockUid,
    blockType: anchor.blockType || 'paragraph',
    start: Number(anchor.start || 0), end: Number(anchor.end || 0), quote: anchor.quote || '',
    resolved: false,
    messages: [{ id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-m`, text: String(text || ''), createdAt: now }]
  };
}

module.exports = { commentsPath, loadComments, saveComments, newThread };
