'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBlocks, collectLabels } = require('../package/extension/parser');
const { serializeBlocks } = require('../package/extension/serializer');
const { replaceEditorBlocks } = require('../package/extension/projectModel');
const { assertSerializedSourcePreserved } = require('../package/extension/sourceSafety');

test('editing an equation in a theorem keeps the label on the equation', () => {
  for (const theoremLabel of ['', '\\label{thm:main}']) {
    const blocks = parseBlocks([
      '\\begin{theorem}', theoremLabel, 'Consider the identity.',
      '\\begin{equation}', 'x=y', '\\label{eq:identity}', '\\end{equation}',
      '\\end{theorem}',
    ].join('\n'));
    const equation = blocks[0].blocks.find(block => block.type === 'math');
    equation.latex = 'x=y+1';
    const saved = serializeBlocks(blocks);
    assert.ok(saved.includes('x=y+1\n\\label{eq:identity}\n\\end{equation}'));
    const reopened = parseBlocks(saved);
    assert.equal(reopened[0].label, theoremLabel ? 'thm:main' : '');
    assert.equal(collectLabels(reopened).find(item => item.label === 'eq:identity').type, 'math');
  }
});

test('figures outside the visual model survive edits elsewhere verbatim', () => {
  for (const body of [
    '\\includegraphics{a}\n\\includegraphics{b}',
    '\\input{drawing.tex}',
    '\\includegraphics{a}\n\\caption[Short]{Long}',
    '\\includegraphics{a}\n% Keep this note',
  ]) {
    const figure = ['\\begin{figure*}[tb]', body, '\\label{fig:pair}', '\\end{figure*}'].join('\n');
    const blocks = parseBlocks(figure + '\n\n\\[a=b\\]');
    assert.equal(blocks[0].type, 'raw');
    blocks[1].latex = 'a=b+c';
    const saved = serializeBlocks(blocks);
    assertSerializedSourcePreserved(blocks, saved);
    assert.ok(saved.includes(figure));
  }
});

test('ordinary single-image figures still have editable fields', () => {
  const source = [
    '\\begin{figure}[ht]', '\\centering', '\\includegraphics[width=.5\\linewidth]{plot}',
    '\\caption{The \\emph{first} result}', '\\label{fig:plot}', '\\end{figure}',
  ].join('\n');
  const blocks = parseBlocks(source);
  assert.equal(blocks[0].type, 'figure');
  assert.equal(blocks[0].path, 'plot');
  assert.equal(serializeBlocks(blocks), source);
});

test('duplicate or foreign IDs cannot silently redirect an object command', () => {
  const file = { relative: 'main.tex', blocks: [] };
  for (const uid of ['other.tex::1', 'main.tex::0', undefined]) {
    const blocks = [{ type: 'environment', uid: 'main.tex::0', blocks: [{ type: 'math', uid }] }];
    assert.throws(() => replaceEditorBlocks(file, blocks), /Invalid or duplicate block ID/);
    assert.deepEqual(file.blocks, []);
  }
});
