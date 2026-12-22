'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { openWebview } = require('./webview');
const { parseBlocks } = require('../package/extension/parser');
const { assignUids, findBlock, replaceEditorBlocks } = require('../package/extension/projectModel');
const { serializeBlocks } = require('../package/extension/serializer');

let browser;
test.before(async () => {
  browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true });
});
test.after(() => browser?.close());

async function paper(t, viewport = { width: 1300, height: 900 }) {
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(5000);
  const filler = 'The result follows from the previous argument.\n\n'.repeat(65);
  const blocks = parseBlocks([
    filler, 'Here is the inline math $a+b$ in text.',
    '\\begin{equation}\nx=y\\label{eq:test}\n\\end{equation}', filler,
  ].join('\n\n'));
  assignUids(blocks, 'main.tex');
  await openWebview(page, {
    editingFileBlocks: blocks, editingFileRelative: 'main.tex', rootRelative: 'main.tex',
    files: [{ relative: 'main.tex' }, { relative: 'other.tex' }],
    mathMacros: [{ name: 'myvar', body: 'z' }], editorWidth: 1040,
  });
  await page.locator('.pm-math').evaluate(node => node.scrollIntoView({ block: 'center' }));
  await page.waitForSelector('.pm-math svg');
  await page.waitForSelector('.pm-inline-math svg');
  return page;
}

function viewport(page) {
  return page.locator('.center').evaluate(element => [element.scrollTop, element.scrollLeft]);
}

const source = '.equation-code-shell textarea';
for (const selector of ['.pm-inline-math', '.pm-math']) {
  test(selector + ' keeps the viewport on cancel, reopen, close and apply', async t => {
    const page = await paper(t);
    const equation = page.locator(selector);
    const initial = await equation.getAttribute('data-latex');
    await equation.locator('svg').click();
    const editor = page.locator(source);
    await editor.waitFor();
    const before = await viewport(page);
    assert.ok(before[0] > 1000 && before[1] > 0);
    await page.keyboard.press('Escape');
    assert.deepEqual(await viewport(page), before);

    // Reopening from the document makes the ProseMirror contenteditable
    // the return focus target, rather than the focusable MathJax SVG.
    for (const title of ['Cancel equation', 'Close equation editor', 'Apply equation']) {
      await page.keyboard.press('ControlOrMeta+e');
      assert.equal(await editor.inputValue(), initial);
      await editor.fill('x+y+\\myvar');
      await page.locator('button[title="' + title + '"]').click();
      await page.waitForSelector('.ProseMirror:focus');
      assert.deepEqual(await viewport(page), before, title);
    }
    await page.waitForFunction(() => window.messages.some(m => m.type === 'replaceFileBlocks'));
    const writes = await page.evaluate(() => window.messages.filter(m => m.type === 'replaceFileBlocks'));
    assert.equal(writes.length, 1);
    const saved = serializeBlocks(writes[0].blocks);
    assert.ok(saved.includes(selector === '.pm-math'
      ? 'x+y+\\myvar\n\\label{eq:test}' : '$x+y+\\myvar$'));
    assert.equal(await equation.locator('svg').count(), 1);
    assert.deepEqual(await viewport(page), before);
  });
}

for (const size of [{ width: 1300, height: 900 }, { width: 640, height: 620 }]) {
  test('a tall preview keeps the source stationary at width ' + size.width, async t => {
    const page = await paper(t, size);
    await page.locator('.pm-math svg').click();
    const editor = page.locator(source);
    await editor.waitFor();
    const before = await editor.boundingBox();
    await editor.fill('\\begin{matrix}' + 'a & b\\\\'.repeat(15) + 'c & d\\end{matrix}');
    await page.waitForFunction(() => {
      const preview = document.querySelector('.equation-preview');
      return preview.querySelector('svg') && preview.scrollHeight > preview.clientHeight;
    });
    assert.deepEqual(await editor.boundingBox(), before);
    await editor.fill('}'.repeat(10));
    await page.waitForSelector('.equation-diagnostics.error');
    assert.deepEqual(await editor.boundingBox(), before);
  });
}

test('applying and immediately changing files sends the edit first', async t => {
  const page = await paper(t);
  await page.locator('.pm-math svg').click();
  await page.locator(source).fill('x=y+1');
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.locator('.file-row[title="other.tex"]').click();
  const messages = await page.evaluate(() => window.messages.slice(-2));
  assert.deepEqual(messages.map(m => m.type), ['replaceFileBlocks', 'loadFile']);
  assert.equal(messages[0].fileRelative, 'main.tex');
  assert.equal(messages[0].blocks.find(block => block.type === 'math').latex, 'x=y+1');
});

test('splitting a paragraph leaves the host and the Object panel on the same equation', async t => {
  const page = await paper(t);
  const equation = page.locator('.pm-math');
  const uid = await equation.getAttribute('data-uid');
  const originalCount = await page.locator('.ProseMirror > *').count();
  await page.locator('.ProseMirror p').first().click({ position: { x: 50, y: 12 } });
  await page.keyboard.press('Enter');
  await page.keyboard.type('Inserted text');
  await page.keyboard.press('ControlOrMeta+s');
  await page.waitForFunction(() => window.messages.some(m => m.type === 'replaceFileBlocks'));
  const { blocks } = await page.evaluate(() => window.messages.find(m => m.type === 'replaceFileBlocks'));
  const file = { relative: 'main.tex' };
  replaceEditorBlocks(file, blocks);
  const project = { files: new Map([[file.relative, file]]) };
  assert.equal(blocks.length, originalCount + 1);
  assert.equal(await equation.getAttribute('data-uid'), uid);
  assert.equal(findBlock(project, uid).block.label, 'eq:test');
  assert.deepEqual(await page.locator('.ProseMirror > *').evaluateAll(
    elements => elements.map(node => node.dataset.uid)), blocks.map(block => block.uid));
  await equation.locator('svg').click();
  await page.keyboard.press('Escape');
  await page.locator('button[title="Object"]').click();
  const label = page.locator('.properties input').first();
  assert.equal(await label.inputValue(), 'eq:test');
  await label.fill('eq:changed');
  await label.press('Tab');
  const change = await page.evaluate(() => window.messages.find(m => m.type === 'updateString'));
  assert.equal(change.uid, uid);
});

test('a failed save can be retried without another edit', async t => {
  const page = await paper(t);
  await page.evaluate(() => { window.failNextSave = true; });
  await page.locator('.pm-math svg').click();
  await page.locator(source).fill('x=y+2');
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.locator('#status').click();
  await page.getByText('Simulated save failure').waitFor();
  await page.locator('button[title="OK"]').click();
  await page.locator('#status').click();
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'Saved');
  const edits = await page.evaluate(() => window.messages.filter(m => m.type === 'replaceFileBlocks'));
  assert.equal(edits.length, 2);
  assert.deepEqual(edits[1], edits[0]);
});
