'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { parseBlocks } = require('../package/extension/parser');
const { serializeBlocks } = require('../package/extension/serializer');
const {
  createDiagram, promptForDiagram, diagramPaths, projectDiagrams, ensureDiagramPdf, desktopCommand,
} = require('../package/extension/drawioSupport');

async function paper(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'paper drawio '));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('cancelling the filename prompt leaves no files or figures directory', async t => {
  const root = await paper(t);
  const result = await promptForDiagram(root, async ({ validateInput }) => {
    for (const invalid of ['', '   ', '../secret', 'sub/path', 'a\\b', 'a b', '.drawio.svg', 'con', 'x'.repeat(245)])
      assert.ok(await validateInput(invalid), invalid);
    assert.equal(await validateInput('system-architecture'), undefined);
    assert.deepEqual(await fs.readdir(root), []);
    return undefined;
  });
  assert.equal(result, null);
  assert.deepEqual(await fs.readdir(root), []);
});

test('custom diagram names determine the SVG and PDF without duplicate extensions', async t => {
  const root = await paper(t);
  for (const [value, stem] of [['plan-A_2', 'plan-A_2'], [' flow.drawio.svg ', 'flow'], ['v1.2.drawio.pdf', 'v1.2']]) {
    const pair = await promptForDiagram(root, async ({ validateInput }) => {
      assert.equal(await validateInput(value), undefined);
      return value;
    });
    assert.deepEqual(pair, diagramPaths(root, `figures/${stem}.drawio.pdf`));
    assert.match(await fs.readFile(pair.source, 'utf8'), /&lt;mxGraphModel /);
  }
  assert.deepEqual((await fs.readdir(path.join(root, 'figures'))).sort(),
    ['flow.drawio.svg', 'plan-A_2.drawio.svg', 'v1.2.drawio.svg']);
});

test('both filenames are checked and a concurrent creation prompts again', async t => {
  const root = await paper(t);
  const dir = path.join(root, 'figures');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, 'old.drawio.pdf'), 'original PDF');
  let prompts = 0;
  const result = await promptForDiagram(root, async ({ validateInput }) => {
    assert.match(await validateInput('old'), /already in use/);
    if (++prompts === 1) {
      assert.equal(await validateInput('new'), undefined);
      await fs.writeFile(path.join(dir, 'new.drawio.svg'), 'another diagram');
      return 'new';
    }
    assert.equal(prompts, 2);
    assert.match(await validateInput('new.drawio.svg'), /already in use/);
    return 'my-diagram';
  });
  assert.equal(result.relative, 'figures/my-diagram.drawio.pdf');
  assert.equal(await fs.readFile(path.join(dir, 'new.drawio.svg'), 'utf8'), 'another diagram');
  assert.equal(await fs.readFile(path.join(dir, 'old.drawio.pdf'), 'utf8'), 'original PDF');
  assert.deepEqual((await fs.readdir(dir)).sort(), ['my-diagram.drawio.svg', 'new.drawio.svg', 'old.drawio.pdf']);
});

test('automatic naming reserves both filenames for imported copies', async t => {
  const root = await paper(t);
  const first = await createDiagram(root);
  assert.equal(first.relative, 'figures/diagram.drawio.pdf');
  const svg = await fs.readFile(first.source, 'utf8');
  assert.match(svg, /content="&lt;mxfile .*&lt;mxGraphModel /);
  await fs.writeFile(path.join(root, 'figures/diagram-2.drawio.pdf'), 'existing PDF');
  const next = await Promise.all([createDiagram(root), createDiagram(root)]);
  assert.deepEqual(next.map(pair => pair.relative).sort(), ['figures/diagram-3.drawio.pdf', 'figures/diagram-4.drawio.pdf']);
  assert.equal(await fs.readFile(first.source, 'utf8'), svg);
  assert.equal(await fs.readFile(path.join(root, 'figures/diagram-2.drawio.pdf'), 'utf8'), 'existing PDF');
  assert.equal(desktopCommand(' /Applications/My App '), '/Applications/My App');
});

test('only referenced PDF pairs are tracked, including in included files and nested blocks', async t => {
  const root = await paper(t);
  const pair = await createDiagram(root);
  const figure = String.raw`\begin{figure}[t]
\centering
\includegraphics[width=0.8\linewidth]{figures/diagram.drawio.pdf}
\caption{Example}
\label{fig:example}
\end{figure}`;
  const blocks = parseBlocks(figure);
  assert.equal(serializeBlocks(blocks).trim(), figure);
  const project = { rootDir: root, files: new Map([
    ['main.tex', { blocks: parseBlocks(figure.replace('diagram.drawio.pdf', 'photo.pdf')) }],
    ['part.tex', { blocks: [{ type: 'environment', blocks }, ...blocks] }],
  ]) };
  assert.deepEqual([...projectDiagrams(project).values()], [pair]);
  for (const name of ['figures/../x.drawio.pdf', 'other/x.drawio.pdf', 'figures/x.svg', pair.pdf])
    assert.equal(diagramPaths(root, name), null);
  await fs.writeFile(pair.pdf, 'shared PDF');
  await fs.unlink(pair.source);
  await ensureDiagramPdf(pair, 'missing-command');
  await fs.unlink(pair.pdf);
  await assert.rejects(ensureDiagramPdf(pair, 'missing-command'), /Missing figures/);
});

test('a linked figures directory cannot redirect new files outside a project', { skip: process.platform === 'win32' }, async t => {
  const root = await paper(t);
  const elsewhere = await paper(t);
  await fs.symlink(elsewhere, path.join(root, 'figures'));
  await assert.rejects(createDiagram(root), /regular figures directory/);
  assert.deepEqual(await fs.readdir(elsewhere), []);
});

// A controlled CLI lets the test change the SVG while an export is in flight.
test('build waits for rapid saves, skips current PDFs and retains good output on failure',
  { skip: process.platform === 'win32' }, async t => {
    const root = await paper(t);
    const pair = await createDiagram(root);
    const command = path.join(root, 'test exporter');
    const log = pair.source + '.log';
    await fs.writeFile(command, `#!/usr/bin/env node
const fs = require('node:fs');
const [exp,fmt,type,crop,out,pdf,svg] = process.argv.slice(2);
if ([exp,fmt,type,crop,out].join(' ') !== '--export --format pdf --crop --output') process.exit(2);
const version = fs.readFileSync(svg, 'utf8');
fs.appendFileSync(svg + '.log', version + '\\n');
if (version === 'invalid') fs.writeFileSync(pdf, '%PDF-truncated');
else setTimeout(() => fs.writeFileSync(pdf, '%PDF-' + version + '\\n%%EOF'), 100);
`, { mode: 0o755 });
    await fs.writeFile(pair.source, 'first');
    const first = ensureDiagramPdf(pair, command);
    for (let i = 0; i < 200 && !await fs.stat(log).catch(() => false); i++) await delay(10);
    await fs.writeFile(pair.source, 'second');
    await Promise.all([first, ensureDiagramPdf(pair, command, true), ensureDiagramPdf(pair, command)]);
    const good = await fs.readFile(pair.pdf, 'utf8');
    assert.equal(good, '%PDF-second\n%%EOF');
    await ensureDiagramPdf(pair, command);
    assert.equal(await fs.readFile(log, 'utf8'), 'first\nsecond\n');
    await fs.writeFile(pair.source, 'invalid');
    await fs.utimes(pair.pdf, 1, 1);
    await assert.rejects(ensureDiagramPdf(pair, command), /complete PDF/);
    await assert.rejects(ensureDiagramPdf(pair, command + ' missing'), /drawioPath/);
    assert.equal(await fs.readFile(pair.pdf, 'utf8'), good);
    assert.equal((await fs.readdir(path.dirname(pair.pdf))).some(name => name.startsWith('.drawio-')), false);
  });
