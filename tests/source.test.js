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

test('chapters, short titles and quote paragraphs round-trip without raw environments', () => {
  const source = String.raw`\chapter[Intro]{Introduction to $x$}
\label{ch:start}

\begin{quote}
[First] Some \emph{quoted} words.

Two paragraphs, with $x+y$.
\end{quote}

\chapter*{Notes}

\begin{quotation}
Another quote.
\end{quotation}`;
  const blocks = parseBlocks(source);
  assert.deepEqual(blocks.map(b => b.type), ['section', 'environment', 'section', 'environment']);
  assert.equal(blocks[0].level, 0);
  assert.equal(blocks[0].label, 'ch:start');
  assert.equal(blocks[1].theoremLike, false);
  assert.equal(blocks[1].blocks.length, 2);
  assert.equal(blocks[1].blocks[0].inlines[1].mark, 'emph');
  assert.equal(serializeBlocks(blocks), source);
  assert.equal(parseBlocks('Prose\n\\chapter{Next}')[1].level, 0);
});

test('TODO options, nested LaTeX, adjacent notes and escaped plain text survive serialization', () => {
  const { escapeText, todoText } = require('../package/extension/media/latex');
  const text = 'Check 5% & $4 #1 under_score {here} ~ ^ \\';
  const source = String.raw`Start\todo[inline]{${escapeText(text)}}\todo[color=red,inline]{Check \emph{this} $x$}end.

\todo{No options}`;
  const blocks = parseBlocks(source);
  const note = blocks[0].inlines[1];
  assert.equal(note.type, 'todo');
  assert.equal(todoText(note.body), text);
  assert.equal(blocks[0].inlines[2].options, 'color=red,inline');
  assert.equal(serializeBlocks(blocks), source);
  assert.equal(serializeBlocks(parseBlocks('\\todo[inline]')), '\\todo[inline]');
  const caption = '\\todo[inline,caption={case ]}]{Check}';
  assert.equal(parseBlocks(caption)[0].inlines[0].type, 'todo');
  assert.equal(serializeBlocks(parseBlocks(caption)), caption);
});

test('first TODO enables todonotes once and respects local preamble definitions', async () => {
  const { buildProject, todoFiles, todoPreamble } = require('../package/extension/projectModel');
  const path = require('node:path');
  for (const declarations of ['', '\\RequirePackage[disable]{todonotes}', '\\newcommand{\\todo}[2][]{#2}']) {
    const files = new Map([
      [path.resolve('main.tex'), '\\documentclass{book}\n% \\usepackage{todonotes}\n\\usepackage{mydefs}\n\\begin{document}\n\\chapter{First}\n\\input{part}\n\\end{document}'],
      [path.resolve('mydefs.sty'), declarations],
      [path.resolve('part.tex'), '\\section{Proof}\nText.'],
    ]);
    const project = await buildProject(path.resolve('main.tex'), async p => ({text:files.get(p)}), p => files.has(p));
    const file = project.files.get(path.resolve('part.tex'));
    const blocks = parseBlocks(String.raw`\section{Proof}
\begin{quote}
\emph{Test \todo[inline]{Verify}}
\end{quote}
\begin{itemize}
\item Second \todo[inline]{Check}
\end{itemize}`);
    const preamble = todoPreamble(project, file.blocks, blocks);
    if (declarations) assert.equal(preamble, null);
    else assert.ok(preamble.endsWith('\\usepackage{todonotes}\n\\begin{document}'));
    assert.equal(todoPreamble(project, blocks, blocks), null);
    file.blocks = blocks;
    const [main, part] = todoFiles(project);
    assert.equal(main.entries[1].target, 'part.tex');
    assert.deepEqual(part.entries.slice(1).map(e => e.body), ['Verify','Check']);
  }
});
