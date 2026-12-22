'use strict';

const path = require('path');
const os = require('os');
const crypto = require('crypto');
const fsp = require('fs').promises;
const { collectSourcePreserving } = require('./sourceSafety');

const MAX_REPORTS = 30;

function sha256(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function redactText(value, { rootDir = '', extensionDir = '' } = {}) {
  let text = String(value ?? '');
  const replacements = [
    [extensionDir, '<extension>'],
    [rootDir, '<project>'],
    [os.homedir(), '~']
  ].filter(([from]) => from);
  for (const [from, to] of replacements.sort((a, b) => b[0].length - a[0].length)) {
    text = text.split(from).join(to);
    text = text.split(from.replace(/\\/g, '/')).join(to);
  }
  return text;
}

function summarizeProtected(blocks) {
  return collectSourcePreserving(blocks || []).map(block => ({
    type: block.type,
    uid: block.uid || '',
    bytes: Buffer.byteLength(block.latex || '', 'utf8'),
    sha256: sha256(block.latex || '').slice(0, 16),
    preview: String(block.latex || '').replace(/\s+/g, ' ').trim().slice(0, 220)
  }));
}

function summarizeMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const allowed = ['type', 'fileRelative', 'generation', 'uid', 'field', 'kind', 'level', 'afterUid', 'id', 'resolved'];
  const out = {};
  for (const key of allowed) if (Object.prototype.hasOwnProperty.call(msg, key)) out[key] = msg[key];
  if (Array.isArray(msg.blocks)) out.blockCount = msg.blocks.length;
  if (Array.isArray(msg.inlines)) out.inlineCount = msg.inlines.length;
  if (typeof msg.value === 'string') out.valueLength = msg.value.length;
  if (typeof msg.text === 'string') out.textLength = msg.text.length;
  if (typeof msg.base64 === 'string') out.base64BytesApprox = Math.floor(msg.base64.length * 0.75);
  return out;
}

function errorDetails(error, redaction) {
  if (!error) return null;
  const details = {
    name: error.name || 'Error',
    code: error.code || '',
    message: redactText(error.message || String(error), redaction),
    stack: redactText(error.stack || '', redaction)
  };
  if (Array.isArray(error.missing)) {
    details.missing = error.missing.map(item => ({
      type: item.type || '', uid: item.uid || '', count: item.count, actual: item.actual,
      bytes: Buffer.byteLength(String(item.latex || ''), 'utf8'),
      sha256: sha256(item.latex || '').slice(0, 16),
      latex: String(item.latex || '')
    }));
  }
  return details;
}

function sourceSummary(text) {
  if (text == null) return null;
  const value = String(text);
  return { bytes: Buffer.byteLength(value, 'utf8'), chars: value.length, lines: value ? value.split(/\r?\n/).length : 0, sha256: sha256(value) };
}

function markdownFor(report) {
  const lines = [];
  lines.push(`# LaTeX Paper Designer diagnostic ${report.incidentId}`, '');
  lines.push('This report was generated locally after an editor error or blocked save. Nothing was transmitted automatically.', '');
  lines.push(`- **Time:** ${report.timestamp}`);
  lines.push(`- **Extension:** ${report.extensionVersion}`);
  lines.push(`- **Phase:** ${report.phase}`);
  lines.push(`- **File:** ${report.fileRelative || '(unknown)'}`);
  lines.push(`- **Root:** ${report.rootRelative || '(unknown)'}`);
  lines.push(`- **VS Code:** ${report.environment.vscode}`);
  lines.push(`- **Platform:** ${report.environment.platform} ${report.environment.arch}`);
  lines.push(`- **Node:** ${report.environment.node}`, '');
  lines.push('## Error', '');
  if (report.error?.code) lines.push(`- **Code:** ${report.error.code}`, '');
  lines.push('```text');
  lines.push(report.error?.stack || report.error?.message || '(no stack available)');
  lines.push('```', '');
  if (report.error?.missing?.length) {
    lines.push('## Missing / rejected source-preserving objects', '');
    for (const item of report.error.missing) {
      lines.push(`### ${item.type}${item.uid ? ` — ${item.uid}` : ''}`);
      lines.push(`bytes=${item.bytes}; sha256=${item.sha256}${item.count != null ? `; expected=${item.count}; actual=${item.actual}` : ''}`, '');
      if (item.latex) lines.push('```latex', item.latex, '```', '');
    }
  }
  lines.push('## Source state', '', '```json', JSON.stringify({ current: report.currentSource, proposed: report.proposedSource }, null, 2), '```', '');
  lines.push('## Protected-object inventory before', '', '```json', JSON.stringify(report.protectedBefore || [], null, 2), '```', '');
  lines.push('## Protected-object inventory after', '', '```json', JSON.stringify(report.protectedAfter || [], null, 2), '```', '');
  lines.push('## Triggering editor message', '', '```json', JSON.stringify(report.message || null, null, 2), '```', '');
  lines.push('## Recent editor events', '', '```json', JSON.stringify(report.recentEvents || [], null, 2), '```', '');
  return lines.join('\n');
}

async function writeDiagnosticReport(options) {
  const timestamp = new Date().toISOString();
  const incidentId = `PD-${timestamp.replace(/[-:.TZ]/g, '').slice(0, 14)}-${crypto.randomBytes(3).toString('hex')}`;
  const rootDir = options.rootDir || process.cwd();
  const diagnosticsDir = path.join(rootDir, '.paper-designer', 'diagnostics');
  await fsp.mkdir(diagnosticsDir, { recursive: true });
  const redaction = { rootDir, extensionDir: options.extensionDir || '' };
  const report = {
    incidentId,
    timestamp,
    extensionVersion: options.extensionVersion || 'unknown',
    phase: options.phase || 'unknown',
    fileRelative: options.fileRelative || '',
    rootRelative: options.rootRelative || '',
    environment: {
      vscode: options.vscodeVersion || 'unknown',
      platform: process.platform,
      arch: process.arch,
      node: process.version
    },
    error: errorDetails(options.error, redaction),
    currentSource: sourceSummary(options.currentText),
    proposedSource: sourceSummary(options.proposedText),
    protectedBefore: summarizeProtected(options.beforeBlocks),
    protectedAfter: summarizeProtected(options.afterBlocks),
    message: summarizeMessage(options.message),
    recentEvents: (options.recentEvents || []).slice(-80).map(e => ({ ...e, detail: redactText(e.detail || '', redaction) }))
  };
  const safePhase = String(report.phase || 'error').replace(/[^A-Za-z0-9._-]+/g, '-');
  const reportPath = path.join(diagnosticsDir, `${incidentId}--${safePhase}.md`);
  await fsp.writeFile(reportPath, markdownFor(report), 'utf8');
  const files = (await fsp.readdir(diagnosticsDir).catch(() => []))
    .filter(name => /^PD-.*\.md$/i.test(name)).sort().reverse();
  for (const stale of files.slice(MAX_REPORTS)) await fsp.unlink(path.join(diagnosticsDir, stale)).catch(() => {});
  return { ...report, path: reportPath, relative: path.relative(rootDir, reportPath).replace(/\\/g, '/') };
}

module.exports = { MAX_REPORTS, sha256, redactText, summarizeProtected, summarizeMessage, writeDiagnosticReport, markdownFor };
