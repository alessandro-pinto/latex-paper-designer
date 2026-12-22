'use strict';

function serializeInline(nodes) {
  return (nodes || []).map(n => {
    switch (n.type) {
      case 'text': return escapeText(n.text || '');
      case 'mark': {
        const cmd = n.mark === 'emph' ? 'emph' : n.mark;
        return `\\${cmd}{${serializeInline(n.children)}}`;
      }
      case 'math': return n.delimiter === 'dollar' ? `$${n.latex || ''}$` : `\\(${n.latex || ''}\\)`;
      case 'reference': return `\\${n.command || 'ref'}{${n.target || ''}}`;
      case 'citation': return `\\${n.command || 'cite'}{${n.target || ''}}`;
      case 'label': return `\\label{${n.value || ''}}`;
      case 'hard_break': return '\\\\';
      case 'raw': return n.latex || '';
      default: return '';
    }
  }).join('');
}

function escapeText(s) {
  // Text nodes represent literal prose. Preserve whitespace, but escape characters
  // that would otherwise acquire LaTeX meaning. Existing macros live in raw nodes.
  return String(s)
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([%&#_$])/g, '\\$1')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\^/g, '\\^{}')
    .replace(/~/g, '\\~{}');
}

function serializeBlocks(blocks, indent = '') {
  const chunks = [];
  for (const b of blocks || []) {
    switch (b.type) {
      case 'section': {
        let s = `\\${b.command || commandForLevel(b.level)}{${serializeInline(b.title)}}`;
        if (b.label) s += `\n\\label{${b.label}}`;
        chunks.push(s);
        break;
      }
      case 'paragraph': chunks.push(serializeInline(b.inlines)); break;
      case 'include': chunks.push(`\\${b.command || 'input'}{${b.target || ''}}`); break;
      case 'math': {
        let s;
        if (b.env) s = `\\begin{${b.env}}\n${b.latex || ''}${b.label && !b.labelInBody ? `\n\\label{${b.label}}` : ''}\n\\end{${b.env}}`;
        else if (b.delimiter === 'dollar') s = `$$\n${b.latex || ''}\n$$`;
        else s = `\\[\n${b.latex || ''}\n\\]`;
        chunks.push(s);
        break;
      }
      case 'algorithm': {
        // Algorithm environments are deliberately atomic for now.  Preserve
        // their original LaTeX exactly so package-specific commands survive.
        chunks.push(b.latex || '');
        break;
      }
      case 'table': {
        // Tables are rendered from a source-preserving atomic node. Keep the
        // original environment exactly so booktabs, multicolumn, custom column
        // types, and package-specific table commands round-trip safely.
        chunks.push(b.latex || '');
        break;
      }
      case 'figure': {
        const placement = b.placement ? `[${b.placement}]` : '';
        const opts = b.options ? `[${b.options}]` : '';
        let s = `\\begin{${b.env || 'figure'}}${placement}\n\\centering\n\\includegraphics${opts}{${b.path || ''}}`;
        if (b.caption && b.caption.length) s += `\n\\caption{${serializeInline(b.caption)}}`;
        if (b.label) s += `\n\\label{${b.label}}`;
        s += `\n\\end{${b.env || 'figure'}}`;
        chunks.push(s);
        break;
      }
      case 'environment': {
        let s = `\\begin{${b.env}}${b.optional ? `[${b.optional}]` : ''}`;
        if (b.label) s += `\n\\label{${b.label}}`;
        const inner = serializeBlocks(b.blocks || []);
        if (inner) s += `\n${inner}`;
        s += `\n\\end{${b.env}}`;
        chunks.push(s);
        break;
      }
      case 'list': {
        const env = b.ordered ? 'enumerate' : 'itemize';
        let s = `\\begin{${env}}${b.optional ? `[${b.optional}]` : ''}`;
        for (const item of b.items || []) {
          const inner = serializeBlocks(item.blocks || []);
          s += `\n\\item ${inner}`;
        }
        s += `\n\\end{${env}}`;
        chunks.push(s);
        break;
      }
      case 'raw': chunks.push(b.latex || ''); break;
      default: break;
    }
  }
  return chunks.filter(s => s !== '').join('\n\n');
}

function serializeFile(file) {
  const body = serializeBlocks(file.blocks || []);
  if (file.fragment) return body + (body && !body.endsWith('\n') ? '\n' : '');
  const pre = file.preamble || '';
  const trailer = file.trailer || '\\end{document}\n';
  const spacer = body ? `\n\n${body}\n\n` : '\n\n';
  return `${pre}${spacer}${trailer.startsWith('\\end') ? trailer : '\\end{document}\n'}`;
}

function commandForLevel(level) {
  return ({1:'section',2:'subsection',3:'subsubsection',4:'paragraph',5:'subparagraph'})[level] || 'section';
}

function replaceMetadataCommand(preamble, name, value) {
  const text = String(preamble || '');
  const re = new RegExp('\\\\' + name + '\\s*\\{', 'm');
  const m = re.exec(text);
  if (!m) {
    const insertion = `\\${name}{${value}}\n`;
    const idx = text.search(/\\begin\s*\{document\}/);
    return idx >= 0 ? text.slice(0, idx) + insertion + text.slice(idx) : text + '\n' + insertion;
  }
  const brace = text.indexOf('{', m.index);
  let depth = 1, i = brace + 1, escaped = false;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) break; }
  }
  if (i >= text.length) return text;
  return text.slice(0, brace + 1) + value + text.slice(i);
}

module.exports = { serializeInline, serializeBlocks, serializeFile, replaceMetadataCommand, escapeText };
