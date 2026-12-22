'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { openWebview } = require('./webview');
const { parseBlocks } = require('../package/extension/parser');
const { assignUids } = require('../package/extension/projectModel');
const { starterDrawioSvg } = require('../package/extension/drawioSupport');

const preview = text => 'data:image/svg+xml;base64,' +
  Buffer.from(starterDrawioSvg().replaceAll('Diagram', text)).toString('base64');

test('insert, reopen, edit captions and refresh a diagram without rebuilding the paper', async t => {
  const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const filler = 'An ordinary paragraph in a long paper.\n\n'.repeat(45);
  const figure = String.raw`\begin{figure}[t]
\centering
\includegraphics[width=0.8\linewidth]{figures/diagram.drawio.pdf}
\caption{My diagram}
\label{fig:diagram}
\end{figure}`;
  const blocks = parseBlocks([filler, figure, figure.replace('diagram.drawio.pdf','photo.png'), filler].join('\n\n'));
  assignUids(blocks, 'part.tex');
  const [diagram, photo] = blocks.filter(b => b.type === 'figure');
  Object.assign(diagram, { previewUri: preview('Before'), drawio: true });
  photo.previewUri = preview('Photo');
  await openWebview(page, {
    editingFileBlocks: blocks, editingFileRelative: 'part.tex', rootRelative: 'main.tex',
    files: [{ relative: 'main.tex' }, { relative: 'part.tex' }],
  });
  const messages = type => page.evaluate(type => window.messages.filter(m => m.type === type), type);
  const image = page.locator('img[data-drawio]');
  await image.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await image.dblclick();
  assert.deepEqual(await messages('openDrawio'), [{ type: 'openDrawio', uid: diagram.uid }]);
  await page.locator('.pm-figure img').last().dblclick();
  const caption = page.locator('.pm-figure figcaption').first();
  await caption.dblclick();
  assert.equal((await messages('openDrawio')).length, 1);
  await page.keyboard.press('End');
  await page.keyboard.type(' updated');
  const snapshot = () => page.evaluate(() => [
    document.querySelector('.center').scrollTop,
    window.getSelection().anchorOffset,
    window.getSelection().anchorNode?.textContent,
  ]);
  const before = await snapshot();
  assert.ok(before[0] > 500);
  const after = preview('After');
  await page.evaluate(message => window.postMessage(message), {
    type: 'drawioPreview', path: diagram.path, previewUri: after,
  });
  await page.waitForFunction(src => document.querySelector('img[data-drawio]').src === src, after);
  await page.waitForFunction(() => window.messages.some(m => m.type === 'replaceFileBlocks'));
  assert.deepEqual(await snapshot(), before);
  const [save] = await messages('replaceFileBlocks');
  const saved = save.blocks.find(b => b.uid === diagram.uid);
  assert.equal(saved.path, diagram.path);
  assert.equal(saved.caption[0].text, 'My diagram updated');
  assert.equal(saved.previewUri, undefined);
  assert.equal(save.generation, 1 + 'updated'.length);
  assert.equal(await page.locator('.pm-figure img').last().getAttribute('src'), photo.previewUri);
  await page.locator('button[title="Object"]').click();
  await page.getByText('Edit in Draw.io', { exact: true }).click();
  assert.equal((await messages('openDrawio')).length, 2);
  await page.locator('button[title="Insert ▾"]').click();
  await page.locator('button[title="Draw.io diagram"]').click();
  const [insert] = await messages('createDrawio');
  assert.equal(insert.fileRelative, 'part.tex');
  assert.equal(insert.afterUid, diagram.uid);
  assert.equal(insert.insertIndex, blocks.indexOf(diagram) + 1);
  assert.deepEqual(errors, []);
});
