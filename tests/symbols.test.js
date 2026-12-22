'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { buildProject } = require('../package/extension/projectModel');
const { serializeFile } = require('../package/extension/serializer');
const { createPaperSymbols } = require('../package/extension/media/symbols');
const { webviewHtml } = require('./webview');

const example = path.join(__dirname, '../examples/symbols/main.tex');
function samplePaper() {
  return buildProject(example, async file => ({ text: fs.readFileSync(file, 'utf8') }), fs.existsSync);
}

test('project styles and their inputs supply definitions without becoming paper content', async () => {
  const project = await samplePaper();
  assert.deepEqual(project.warnings, []);
  assert.equal(project.files.size, 1);
  assert.deepEqual(project.definitionFiles.map(f => f.relative), ['preamble.sty', 'symbol.tex']);
  assert.deepEqual(project.mathMacros.map(m => m.name),
    ['ie', 'eg', 'etc', 'now', 'dom', 'range', 'vx', 'vy', 'vu']);
  const saved = serializeFile(project.rootFile);
  assert.ok(saved.includes('\\usepackage{preamble}'));
  assert.ok(saved.includes('\\dom{f}'));
  assert.ok(saved.includes('\\vx_i(k+1)'));
  assert.ok(!saved.includes('\\def\\') && !saved.includes('\\newcommand'));
});

test('nested imports respect comments, package options, declaration order and cycles', async () => {
  const root = path.resolve('sample');
  const files = {
    'main.tex': [
      '% \\usepackage{ignored}', '\\input{preamble.tex}', '\\renewcommand{\\x}{last}',
      '\\begin{document}', 'Test.', '\\end{document}',
    ].join('\n'),
    'preamble.tex': '\\usepackage[option]{amsmath,styles/local}\n\\providecommand{\\y}{fallback}',
    'styles/local.sty': '\\RequirePackage{nested}\n\\newcommand{\\x}{first}\n\\endinput\n\\newcommand{\\other}{unused}',
    'styles/nested.sty': '\\usepackage{styles/local}\n\\newcommand{\\y}{a% comment\n b}\n% \\newcommand{\\hidden}{bad}',
    'ignored.sty': '\\newcommand{\\bad}{bad}',
  };
  const project = await buildProject(path.join(root, 'main.tex'),
    async file => ({ text: files[path.relative(root, file).split(path.sep).join('/')] }),
    file => Object.hasOwn(files, path.relative(root, file).split(path.sep).join('/')));
  assert.deepEqual(project.mathMacros.map(m => [m.name, m.body]), [['y', 'ab'], ['x', 'last']]);
  assert.equal(project.warnings.length, 1);
  assert.match(project.warnings[0], /cycle/);
});

test('prose shortcuts retain editable source, and math includes only relevant definitions', async () => {
  const { mathMacros } = await samplePaper();
  const symbols = createPaperSymbols([...mathMacros,
    { name: 'state', arity: 1, body: '\\vx_{#1}' },
  ]);
  for (const [command, text] of [['\\ie', 'i.e.'], ['\\eg', 'e.g.'], ['\\etc{}', 'etc']]) {
    const [, attrs, content] = symbols.rawInlineDom(command);
    assert.equal(attrs['data-latex'], command);
    assert.deepEqual(content, ['em', {}, text]);
  }
  assert.deepEqual(symbols.rawInlineDom('\\now{}')[2], ['span', { class: 'latex-smallcaps' }, 'now']);
  assert.equal(symbols.rawInlineDom('\\unknown{a}')[2], '\\unknown{a}');
  assert.equal(symbols.mathSource('a+b'), 'a+b');
  assert.equal(symbols.mathSource('\\state{i}'),
    '\\def\\state#1{\\vx_{#1}}\n\\def\\vx{\\bm{x}}\n\\state{i}');
});

test('the bundled MathJax renders the example and bold Greek symbols to SVG', async () => {
  // Use only the DOM adapter from the test dependency. The TeX engine, SVG
  // renderer and configuration come from the extension itself.
  const { liteAdaptor } = require('mathjax-full/js/adaptors/liteAdaptor');
  const html = webviewHtml({});
  const config = html.match(/<script [^>]+>(window\.PaperDesignerSpellWordsUrl=[\s\S]*?)<\/script>/)[1];
  const ctx = vm.createContext({
    document: { documentElement: { querySelectorAll: () => [] }, readyState: 'complete',
      currentScript: { src: '' }, getElementById: () => null, getElementsByTagName: () => [] },
    navigator: { platform: 'linux', userAgent: '' }, location: { href: '' }, console, setTimeout, clearTimeout,
  });
  ctx.window = ctx;
  vm.runInContext(config + ';MathJax.startup = { typeset: false, ready() {} };', ctx);
  const bundle = require.resolve('../package/extension/media/mathjax/tex-svg-full.js');
  vm.runInContext(fs.readFileSync(bundle, 'utf8'), ctx);
  const { _, config: options } = ctx.MathJax;
  const adaptor = liteAdaptor();
  _.handlers.html_ts.RegisterHTMLHandler(adaptor);
  const document = _.mathjax.mathjax.document('', {
    InputJax: new _.input.tex_ts.TeX(options.tex),
    OutputJax: new _.output.svg_ts.SVG(options.svg),
  });
  const project = await samplePaper();
  const symbols = createPaperSymbols(project.mathMacros);
  function render(source, env) {
    const expanded = symbols.mathSource(source);
    const tex = env ? '\\begin{' + env + '}\n' + expanded + '\n\\end{' + env + '}' : expanded;
    const svg = adaptor.outerHTML(document.convert(tex, { display: Boolean(env) }));
    assert.match(svg, /<svg/);
    assert.doesNotMatch(svg, /merror|data-mjx-error|(?:fill|stroke)="red"/);
    return svg;
  }
  const eq = project.rootFile.blocks.find(b => b.type === 'math');
  const svg = render(eq.latex, eq.env);
  for (const code of ['1D499', '1D49A', '1D496']) assert.ok(svg.includes('data-c="' + code + '"'));
  assert.match(render('\\bm{\\alpha}'), /data-c="1D736"/);
  render('\\dom{z} + \\range{x}');
  render('\\ie\\eg\\etc\\now');
});
