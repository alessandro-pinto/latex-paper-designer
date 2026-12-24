'use strict';

// Shared by the source parser, serializer and webview clipboard.
const headingCommands = ['chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];
const commandForLevel = level => headingCommands[level] ?? 'section';
const isQuote = env => env === 'quote' || env === 'quotation';

function escapeText(s) {
  // Text nodes represent literal prose. Preserve whitespace, but escape characters
  // that would otherwise acquire LaTeX meaning. Existing macros live in raw nodes.
  return String(s).replace(/[\\%&#_${}^~]/g, ch => {
    if (ch === '\\') return '\\textbackslash{}';
    return '\\' + ch + (ch === '^' || ch === '~' ? '{}' : '');
  });
}

function todoLatex({ body, options }) {
  return `\\todo${options == null ? '' : '[' + options + ']'}{${body}}`;
}

// Only undo the escapes that we generate for plain-text notes. Imported
// notes containing custom TeX stay editable as their original source.
function todoText(body) {
  const text = body.replace(/\\(textbackslash\{\}|[~^]\{\}|[%&#_$\{\}])/g,
    (_, token) => token === 'textbackslash{}' ? '\\' : token[0]);
  return escapeText(text) === body ? text : body;
}

if (typeof module !== 'undefined') module.exports = { headingCommands, commandForLevel, isQuote, escapeText, todoLatex, todoText };
