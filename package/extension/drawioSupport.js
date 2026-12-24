'use strict';

const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const execFile = require('util').promisify(require('child_process').execFile);
const { walkBlocks } = require('./projectModel');

// Draw.io reads the graph from "content". The SVG is also a standalone image
// so the designer can show it immediately, even while Desktop is exporting.
function starterDrawioSvg() {
  const model = '<mxfile host="app.diagrams.net" type="device"><diagram id="paper" name="Page-1">' +
    '<mxGraphModel grid="1" gridSize="10" page="1" pageWidth="850" pageHeight="1100"><root>' +
    '<mxCell id="0"/><mxCell id="1" parent="0"/>' +
    '<mxCell id="2" value="Diagram" style="rounded=1;fillColor=#eff6ff;strokeColor=#41638a;fontColor=#173450;fontSize=18;" vertex="1" parent="1">' +
    '<mxGeometry x="80" y="80" width="200" height="70" as="geometry"/></mxCell>' +
    '</root></mxGraphModel></diagram></mxfile>';
  const content = model.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="201" height="71" viewBox="0 0 201 71" content="${content}">
<rect x=".5" y=".5" width="200" height="70" rx="10" fill="#eff6ff" stroke="#41638a"/>
<text x="100.5" y="42" text-anchor="middle" font-family="Arial,sans-serif" font-size="18" fill="#173450">Diagram</text>
</svg>\n`;
}

function diagramPaths(root, relative) {
  if (!/^figures\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.drawio\.pdf$/.test(relative)) return null;
  const pdf = path.join(root, relative);
  return { relative, pdf, source: pdf.slice(0, -3) + 'svg' };
}

function projectDiagrams(project) {
  const diagrams = new Map();
  for (const file of project.files.values()) {
    walkBlocks(file.blocks, block => {
      if (block.type !== 'figure') return;
      const pair = diagramPaths(project.rootDir, block.path);
      if (pair) diagrams.set(pair.source, pair);
    });
  }
  return diagrams;
}

async function stat(file) {
  try { return await fsp.lstat(file); }
  catch (err) { if (err.code !== 'ENOENT') throw err; return null; }
}

// Do not let a link in a paper redirect generated files outside the project.
async function checkDirectory(dir) {
  const info = await stat(dir);
  if (info && !info.isDirectory()) throw new Error('Draw.io requires a regular figures directory.');
}

async function sourceStat(pair) {
  await checkDirectory(path.dirname(pair.source));
  const info = await stat(pair.source);
  if (info && !info.isFile()) throw new Error('Draw.io requires a regular .drawio.svg file.');
  return info;
}

async function writeDiagram(pair, data) {
  const dir = path.dirname(pair.source);
  await fsp.mkdir(dir, { recursive: true });
  await checkDirectory(dir);
  if (await stat(pair.pdf)) return null;
  try {
    await fsp.writeFile(pair.source, data, { flag: 'wx' });
    return pair;
  } catch (err) {
    if (err.code === 'EEXIST') return null;
    throw err;
  }
}

async function promptForDiagram(root, showInputBox) {
  await checkDirectory(path.join(root, 'figures'));
  const paths = value => {
    const stem = value.trim().replace(/\.(?:drawio(?:\.(?:svg|pdf))?|svg|pdf)$/i, '');
    return diagramPaths(root, `figures/${stem}.drawio.pdf`);
  };
  const validateInput = async value => {
    if (!value.trim()) return 'Enter a diagram name.';
    const pair = paths(value);
    if (!pair) return 'Start with a letter or number and use only letters, numbers, dots, hyphens and underscores.';
    const filename = path.basename(pair.source);
    if (filename.length > 255) return 'Choose a shorter diagram name.';
    if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(filename)) return 'This filename is reserved on Windows.';
    if (await stat(pair.source) || await stat(pair.pdf)) return 'That diagram name is already in use. Choose another name.';
    return undefined;
  };

  let value = '';
  for (;;) {
    value = await showInputBox({
      title: 'New Draw.io diagram',
      prompt: 'Enter a filename in figures/. The .drawio.svg and .drawio.pdf extensions are added automatically.',
      placeHolder: 'system-architecture',
      value,
      validateInput,
    });
    if (!value?.trim()) return null;
    const pair = paths(value);
    if (pair && await writeDiagram(pair, starterDrawioSvg())) return pair;
    // Reopen the prompt if another editor claimed the name after validation.
  }
}

// Imported copies keep the original automatic collision numbering.
async function createDiagram(root, name = 'diagram', data = starterDrawioSvg()) {
  const stem = name.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^[._-]+|[._-]+$/g, '') || 'diagram';
  for (let i = 1; ; i++) {
    const pair = diagramPaths(root, `figures/${stem}${i === 1 ? '' : '-' + i}.drawio.pdf`);
    if (await writeDiagram(pair, data)) return pair;
  }
}

function desktopCommand(configured) {
  if (configured?.trim()) return configured.trim();
  const candidates = process.platform === 'darwin'
    ? ['/Applications/draw.io.app/Contents/MacOS/draw.io']
    : process.platform === 'win32'
      ? [process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]
        .filter(Boolean).map(base => path.join(base, 'draw.io', 'draw.io.exe'))
      : [];
  return candidates.find(file => fs.existsSync(file)) || 'drawio';
}

async function exportPdf(pair, command, source) {
  // Keep the last working PDF until the exporter produces a complete replacement.
  const temp = await fsp.mkdtemp(path.join(path.dirname(pair.pdf), '.drawio-'));
  const output = path.join(temp, 'figure.pdf');
  try {
    try {
      await execFile(command, ['--export', '--format', 'pdf', '--crop', '--output', output, pair.source],
        { timeout: 45000, windowsHide: true });
    } catch (err) {
      if (err.code === 'ENOENT') throw new Error('Install Draw.io Desktop or set latexPaperDesigner.drawioPath to its executable.');
      throw new Error(err.killed ? 'Draw.io Desktop export timed out.' : String(err.stderr || err.message).trim().slice(0, 500));
    }
    const latest = await sourceStat(pair);
    if (!latest) throw new Error('The editable diagram disappeared during export.');
    // Publishing an obsolete PDF would give it a newer timestamp than the
    // next SVG and could make a later build skip a necessary conversion.
    if (latest.mtimeMs !== source.mtimeMs || latest.size !== source.size || latest.ino !== source.ino)
      return latest;
    const pdf = await fsp.readFile(output).catch(() => null);
    if (!pdf || pdf.toString('ascii', 0, 5) !== '%PDF-' || !pdf.subarray(-1024).includes('%%EOF'))
      throw new Error('Draw.io Desktop did not produce a complete PDF. Check that the SVG contains an editable diagram.');
    await fsp.rename(output, pair.pdf);
  } finally {
    await fsp.rm(temp, { recursive: true, force: true });
  }
}

// A save may arrive during export. Serialize by destination across all panels
// and make Build PDF wait for the most recent version, including rapid saves.
const running = new Map();
async function ensureDiagramPdf(pair, command, force = false) {
  const active = running.get(pair.pdf);
  if (active) {
    await active;
    return ensureDiagramPdf(pair, command);
  }
  const task = (async () => {
    let source = await sourceStat(pair);
    const pdf = await stat(pair.pdf);
    if (pdf && !pdf.isFile()) throw new Error('Draw.io requires a regular PDF output file.');
    if (!source) {
      if (pdf) return; // PDF-only papers can be shared with collaborators.
      throw new Error(`Missing ${pair.relative} and its editable .drawio.svg source.`);
    }
    if (!force && pdf?.size && pdf.mtimeMs >= source.mtimeMs) return;
    while (source) source = await exportPdf(pair, command, source);
  })();
  running.set(pair.pdf, task);
  try { await task; } finally { running.delete(pair.pdf); }
}

module.exports = { starterDrawioSvg, diagramPaths, projectDiagrams, sourceStat, promptForDiagram, createDiagram, desktopCommand, ensureDiagramPdf };
