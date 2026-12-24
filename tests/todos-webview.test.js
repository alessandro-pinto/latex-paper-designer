'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { openWebview } = require('./webview');
const { buildProject, flattenVisual, todoFiles } = require('../package/extension/projectModel');
const { serializeBlocks } = require('../package/extension/serializer');

let browser;
test.before(async () => { browser = await chromium.launch({channel:'chrome', chromiumSandbox:true}); });
test.after(() => browser?.close());

async function book(t) {
  const files = new Map([
    [path.resolve('book.tex'),String.raw`\documentclass{book}
\usepackage{todonotes}
\begin{document}
\chapter[First]{First chapter}
\label{ch:start}
\section{Details}
\begin{quote}
The first sentence.
\end{quote}
\input{part}
\chapter*{End}
Last words.\todo[inline]{Finish}
\end{document}`],
    [path.resolve('part.tex'),String.raw`\subsection{Example}
\begin{itemize}
\item A \todo[inline]{One} test.
\item A \todo[inline]{Two} test.
\end{itemize}`],
  ]);
  const project = await buildProject(path.resolve('book.tex'), async p=>({text:files.get(p)}), p=>files.has(p));
  function model(file) {
    return {
      rootRelative:'book.tex', editingFileRelative:file,
      editingFileBlocks:project.files.get(path.resolve(file)).blocks,
      todoFiles:todoFiles(project), files:[...project.files.values()].map(f=>({relative:f.relative})),
      blocks:flattenVisual(project).filter(b=>b.type==='section'),
    };
  }
  const page = await browser.newPage({viewport:{width:1440,height:1000}});
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  t.after(async()=>{await page.close(); assert.deepEqual(errors,[]);});
  page.setDefaultTimeout(4500);
  await openWebview(page,model('book.tex'));
  return {page,model};
}

test('chapter and quote render and stay structured after editing', async t => {
  const {page} = await book(t);
  const chapters = page.locator('h1.pm-chapter');
  assert.deepEqual(await chapters.allTextContents(), ['First chapter','End']);
  const indent = await page.locator('.outline-row').evaluateAll(rows=>rows.map(r=>parseInt(r.style.paddingLeft)));
  assert.deepEqual(indent,[8,22,36,8]);
  await chapters.first().click();
  await page.locator('button[title="Object"]').click();
  assert.equal(await page.locator('.property-select').first().inputValue(), '0');
  const quote = page.locator('blockquote.pm-quote p');
  await page.addStyleTag({content:'blockquote {background: #222;}'});
  assert.equal(await page.locator('.pm-quote').evaluate(n=>getComputedStyle(n).backgroundColor),'rgba(0, 0, 0, 0)');
  await quote.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Another sentence.');
  await page.keyboard.press('ControlOrMeta+s');
  const save = await page.evaluate(()=>window.messages.find(m=>m.type==='replaceFileBlocks'));
  const text = serializeBlocks(save.blocks);
  assert.ok(text.includes('\\chapter[First]{First chapter}\n\\label{ch:start}'));
  assert.ok(text.includes('\\chapter*{End}'));
  assert.ok(text.includes('\\begin{quote}\nThe first sentence. Another sentence.\n\\end{quote}'));
});

test('context insertion uses the clicked location and never replaces the selection', async t => {
  const {page} = await book(t);
  const quote = page.locator('blockquote p');
  await quote.click();
  await page.keyboard.press('ControlOrMeta+a');
  await quote.evaluate(p=>{
    const range = document.createRange();
    range.setStart(p.firstChild,4);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    p.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:rect.left,clientY:rect.top+5}));
    window.postMessage({type:'addTodo'});
  });
  const dialog = page.locator('.todo-dialog textarea');
  await dialog.fill('Check 5% & x_y');
  await page.keyboard.press('ControlOrMeta+Enter');
  const note = quote.locator('.pm-todo');
  assert.equal(await note.textContent(),'TODO Check 5% & x_y');
  assert.equal(await page.locator('.todo-row[aria-current]').textContent(),'Check 5% & x_y');
  await page.keyboard.type('very ');
  assert.equal(await quote.textContent(),'The TODO Check 5% & x_yvery first sentence.');
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+s');
  const save = await page.evaluate(()=>window.messages.find(m=>m.type==='replaceFileBlocks'));
  assert.ok(serializeBlocks(save.blocks).includes(String.raw`The \todo[inline]{Check 5\% \& x\_y}first sentence.`));
  await note.click();
  await dialog.fill('Verify');
  await page.getByTitle('Save TODO').click();
  assert.equal(await note.textContent(),'TODO Verify');
  await note.click();
  await page.getByText('Delete TODO',{exact:true}).click();
  assert.equal(await quote.textContent(),'The first sentence.');
  await page.keyboard.press('ControlOrMeta+z');
  assert.equal(await note.textContent(),'TODO Verify');
  assert.equal(await page.evaluate(()=>window.messages.some(m=>m.type.startsWith('comment'))),false);
});

test('TODO tree follows the cursor and navigates nested include files in order', async t => {
  const {page,model} = await book(t);
  await page.getByTitle('TODOs',{exact:true}).click();
  const rows = page.locator('.todo-row');
  assert.deepEqual(await rows.allTextContents(),['One','Two','Finish']);
  assert.equal(await page.locator('details details details .todo-row').count(),2);
  const first = page.locator('.todo-tree summary').first();
  await first.click();
  assert.ok(await rows.first().isHidden());
  await page.locator('blockquote p').click();
  await page.locator('summary[aria-current]').filter({hasText:'Details'}).waitFor();
  assert.equal(await page.locator('summary[aria-current] span').first().textContent(),'Details');
  assert.ok(await rows.first().isVisible());
  const header = await first.elementHandle();
  await page.keyboard.type('new ');
  assert.ok(await header.evaluate(el=>el.isConnected), 'typing in prose should keep the existing tree');
  await rows.last().click();
  await page.locator('.pm-todo.ProseMirror-selectednode').waitFor();
  assert.equal(await page.locator('.pm-todo.ProseMirror-selectednode').textContent(),'TODO Finish');
  await rows.nth(1).click();
  assert.equal(await page.evaluate(()=>window.messages.at(-1).fileRelative),'part.tex');
  await page.evaluate(child=>window.postMessage({type:'model',model:child}),model('part.tex'));
  const active = page.locator('.todo-row[aria-current]');
  await active.filter({hasText:'Two'}).waitFor();
  assert.equal(await active.textContent(),'Two');
  assert.equal(await page.locator('.pm-todo.ProseMirror-selectednode').textContent(),'TODO Two');
  await page.getByText('+ TODO',{exact:true}).click();
  await page.locator('.todo-dialog textarea').fill('Do not save this');
  await page.keyboard.press('Escape');
  assert.deepEqual(await rows.allTextContents(),['One','Two','Finish']);
});
