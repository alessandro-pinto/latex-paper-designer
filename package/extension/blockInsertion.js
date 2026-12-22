'use strict';

function isEmptyParagraph(block) {
  return Boolean(block && block.type === 'paragraph' && (!Array.isArray(block.inlines) || block.inlines.length === 0));
}

function isParagraph(block) {
  return Boolean(block && block.type === 'paragraph' && Array.isArray(block.inlines));
}

function insertBlockAtAnchor(blocks, block, anchor = {}) {
  if (!Array.isArray(blocks)) throw new TypeError('blocks must be an array');
  if (!block || typeof block !== 'object') throw new TypeError('block is required');

  const requested = Number(anchor.insertIndex);
  const index = Number.isInteger(requested) ? Math.max(0, Math.min(blocks.length, requested)) : blocks.length;
  const current = blocks[index];

  if (isParagraph(current) && isParagraph(anchor.splitBefore) && isParagraph(anchor.splitAfter)) {
    blocks.splice(index, 1, anchor.splitBefore, block, anchor.splitAfter);
    return { block, index: index + 1, mode: 'split' };
  }

  if (anchor.replaceEmpty && isEmptyParagraph(current)) {
    blocks.splice(index, 1, block);
    return { block, index, mode: 'replace-empty' };
  }

  blocks.splice(index, 0, block);
  return { block, index, mode: 'insert' };
}

module.exports = { insertBlockAtAnchor, isEmptyParagraph };
