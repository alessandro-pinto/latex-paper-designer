'use strict';

// These block types intentionally retain their original LaTeX source rather
// than being reconstructed from a normalized AST. Losing one of these nodes
// during an editor synchronization is therefore a potential data-loss event.
const SOURCE_PRESERVING_TYPES = new Set(['table', 'algorithm', 'raw']);

function walkAllBlocks(blocks, visit) {
  for (const block of blocks || []) {
    if (!block || typeof block !== 'object') continue;
    visit(block);
    if (block.type === 'environment') walkAllBlocks(block.blocks, visit);
    if (block.type === 'list') {
      for (const item of block.items || []) walkAllBlocks(item?.blocks, visit);
    }
  }
}

function collectSourcePreserving(blocks) {
  const out = [];
  walkAllBlocks(blocks, block => {
    if (!SOURCE_PRESERVING_TYPES.has(block.type)) return;
    out.push({
      type: block.type,
      uid: String(block.uid || ''),
      latex: String(block.latex || '')
    });
  });
  return out;
}

function assertSourcePreservingBlocksRetained(beforeBlocks, afterBlocks) {
  const before = collectSourcePreserving(beforeBlocks);
  const after = collectSourcePreserving(afterBlocks);

  // Project block UIDs currently contain a position-derived suffix. Inserting
  // or removing an unrelated block can therefore renumber a protected object
  // even though its source is unchanged. Match in two passes, with exact source
  // identity FIRST:
  //   1. Same type + verbatim source: proves the protected source still exists,
  //      regardless of position-derived UID renumbering.
  //   2. Same type + UID: permits intentional in-place source edits for any
  //      remaining protected object.
  //
  // The order matters. If consecutive position-derived UIDs all shift by one,
  // a UID-first pass can incorrectly consume a neighbouring object and then
  // report the first object as missing even though every source is still there.
  // Each after-block can satisfy at most one before-block so duplicate objects
  // are checked with the correct multiplicity.
  const usedAfter = new Set();
  const matchedBefore = new Set();

  for (let i = 0; i < before.length; i++) {
    const oldBlock = before[i];
    const j = after.findIndex((candidate, index) =>
      !usedAfter.has(index) &&
      candidate.type === oldBlock.type &&
      candidate.latex === oldBlock.latex
    );
    if (j >= 0) {
      matchedBefore.add(i);
      usedAfter.add(j);
    }
  }

  for (let i = 0; i < before.length; i++) {
    if (matchedBefore.has(i)) continue;
    const oldBlock = before[i];
    if (!oldBlock.uid) continue;
    const j = after.findIndex((candidate, index) =>
      !usedAfter.has(index) &&
      candidate.type === oldBlock.type &&
      candidate.uid === oldBlock.uid
    );
    if (j >= 0) {
      matchedBefore.add(i);
      usedAfter.add(j);
    }
  }

  const missing = before.filter((_, index) => !matchedBefore.has(index));

  if (missing.length) {
    const summary = missing.map(x => `${x.type}${x.uid ? ` (${x.uid})` : ''}`).join(', ');
    const err = new Error(`Safety check blocked an editor synchronization because source-preserving object(s) disappeared: ${summary}. The LaTeX file was NOT changed.`);
    err.code = 'PAPER_DESIGNER_SOURCE_LOSS';
    err.missing = missing;
    throw err;
  }
}

function countOccurrences(text, needle) {
  if (!needle) return 0;
  let count = 0, at = 0;
  while ((at = text.indexOf(needle, at)) >= 0) { count++; at += needle.length; }
  return count;
}

function assertSerializedSourcePreserved(blocks, serializedText) {
  const protectedBlocks = collectSourcePreserving(blocks).filter(x => x.latex);
  const required = new Map();
  for (const block of protectedBlocks) {
    const key = `${block.type}\u0000${block.latex}`;
    required.set(key, { type: block.type, latex: block.latex, count: (required.get(key)?.count || 0) + 1 });
  }

  const missing = [];
  for (const item of required.values()) {
    const actual = countOccurrences(String(serializedText || ''), item.latex);
    if (actual < item.count) missing.push({ ...item, actual });
  }
  if (missing.length) {
    const summary = missing.map(x => `${x.type} source (${x.actual}/${x.count} copies serialized)`).join(', ');
    const err = new Error(`Safety check refused to write ${summary}. The LaTeX file was NOT changed.`);
    err.code = 'PAPER_DESIGNER_SERIALIZATION_LOSS';
    err.missing = missing;
    throw err;
  }
}

module.exports = {
  SOURCE_PRESERVING_TYPES,
  collectSourcePreserving,
  assertSourcePreservingBlocksRetained,
  assertSerializedSourcePreserved
};
