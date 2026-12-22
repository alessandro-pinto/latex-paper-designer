'use strict';

// Small, explicit compatibility layer for common LaTeX math commands that
// are not provided by the bundled MathJax configuration. Keep these as
// preview-only aliases: Paper Designer never rewrites the user's LaTeX.
const PAPER_DESIGNER_MATHJAX_MACROS = Object.freeze({
  bm: ['\\boldsymbol{#1}', 1],
  emph: ['\\textit{#1}', 1],
  textsc: ['\\text{#1}', 1],
  llbracket: '\\mathopen{⟦}',
  rrbracket: '\\mathclose{⟧}'
});

module.exports = { PAPER_DESIGNER_MATHJAX_MACROS };
