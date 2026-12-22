'use strict';

// Preview data is separate from the LaTeX stored on the ProseMirror nodes.
function createPaperSymbols(macros = []) {
  const byName = new Map();
  for (const macro of macros) {
    const arity = Number(macro.arity || 0);
    if (!/^[A-Za-z@]+$/.test(macro.name) || typeof macro.body !== 'string' ||
        !Number.isInteger(arity) || arity < 0 || arity > 9) continue;
    byName.set(macro.name, { body: macro.body, arity });
  }

  function mathSource(latex) {
    // Only inject definitions used by this formula, including dependencies.
    // A set also bounds the walk if two definitions refer to one another.
    if (!byName.size) return latex;
    const used = new Set();
    function collect(text) {
      for (const match of text.matchAll(/\\([A-Za-z@]+|.)/g)) {
        if (byName.has(match[1])) used.add(match[1]);
      }
    }
    collect(latex);
    const definitions = [];
    for (const name of used) {
      const { body, arity } = byName.get(name);
      collect(body);
      const args = '#1#2#3#4#5#6#7#8#9'.slice(0, arity * 2);
      definitions.push('\\def\\' + name + args + '{' + body + '}');
    }
    return [...definitions, latex].join('\n');
  }

  function rawInlineDom(latex) {
    const attrs = { contenteditable: 'false', 'data-pd-node': 'raw-inline', 'data-latex': latex };
    const command = /^\\([A-Za-z@]+)(?:\{\})?$/.exec(latex);
    const macro = command && byName.get(command[1]);
    // Recognize only simple, argument-free text shortcuts. Keep everything
    // else as editable raw LaTeX. ProseMirror escapes the text for the DOM.
    if (macro && !macro.arity) {
      const match = /^\\(emph|textit|textsc|textbf|text)\s*\{([^\\{}$#%&_^~]+)\}$/.exec(macro.body.trim());
      if (match) {
        const tag = { emph: 'em', textit: 'em', textbf: 'strong', textsc: 'span', text: 'span' }[match[1]];
        const style = match[1] === 'textsc' ? { class: 'latex-smallcaps' } : {};
        return ['span', { ...attrs, class: 'pm-text-macro', title: latex }, [tag, style, match[2]]];
      }
    }
    return ['span', { ...attrs, class: 'pm-raw-inline' }, latex];
  }

  return { mathSource, rawInlineDom };
}

if (typeof module !== 'undefined') module.exports = { createPaperSymbols };
