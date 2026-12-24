'use strict';

// Other files supply a small index. Use the live ProseMirror document for
// the current file so navigation works even before the next autosave.
function todoTree(model, doc) {
  const files = new Map((model.todoFiles || []).map(file => [file.relative, file.entries]));
  const active = model.editingFileRelative;
  const targets = new Map((files.get(active) || []).filter(e => e.type === 'include').map(e => [e.uid, e.target]));
  const live = [];
  doc.descendants((node, pos) => {
    const { uid, level, body } = node.attrs;
    if (node.type.name === 'heading') {
      const title = node.textBetween(0, node.content.size, '', leaf => leaf.attrs.latex || leaf.attrs.target || '');
      live.push({ type: 'section', uid, level, title, pos });
    } else if (node.type.name === 'todo') live.push({ type: 'todo', body, pos });
    else if (node.type.name === 'include') live.push({ type: 'include', target: targets.get(uid), pos });
  });
  files.set(active, live);

  const root = { level: -1, children: [], count: 0 };
  const stack = [root], scopes = [], notes = new Map(), visited = new Set();
  let row = 0;
  function enter(pos) { scopes.push({ pos, group: stack.at(-1) }); }
  function visit(file) {
    if (!files.has(file) || visited.has(file)) return;
    visited.add(file);
    let index = 0;
    if (file === active) enter(0);
    for (const entry of files.get(file)) {
      if (entry.type === 'include') {
        visit(entry.target);
        if (file === active) enter(entry.pos + 1);
      } else if (entry.type === 'section') {
        while (stack.length > 1 && stack.at(-1).level >= entry.level) stack.pop();
        const group = { ...entry, row: row++, file, count: 0, children: [] };
        stack.at(-1).children.push(group);
        stack.push(group);
        if (file === active) enter(entry.pos);
      } else {
        const note = { ...entry, row: row++, file, index: index++ };
        stack.at(-1).children.push(note);
        for (const group of stack) group.count++;
        if (file === active) notes.set(entry.pos, note);
      }
    }
  }
  visit(model.rootRelative);
  if (!visited.has(active)) visit(active);
  function at(selection) {
    const pos = selection.from;
    if (notes.has(pos)) return notes.get(pos);
    if (selection.empty && notes.has(pos - 1)) return notes.get(pos - 1);
    for (let i = scopes.length - 1; i >= 0; i--) {
      if (scopes[i].pos <= pos) return scopes[i].group;
    }
    return root;
  }
  // Typing in normal prose shifts positions without changing the visible
  // rows. Keep those DOM nodes, their focus and their expanded state intact.
  const outline = JSON.stringify(live, (key, value) => key === 'pos' ? undefined : value);
  return { root, at, outline };
}

function createTodoSidebar(container, { model, add, jump, collapsed }) {
  const toolbar = document.createElement('div');
  toolbar.className = 'todo-tools';
  const insert = document.createElement('button');
  insert.type = 'button';
  insert.className = 'tool-button primary';
  insert.textContent = '+ TODO';
  insert.title = 'Add a TODO at the cursor';
  insert.onclick = add;
  const total = document.createElement('span');
  toolbar.append(insert, total);
  const list = document.createElement('div');
  list.className = 'todo-tree';
  container.append(toolbar, list);

  let doc, tree, current;
  const rows = new Map();
  function render(parent, entries) {
    for (const entry of entries) {
      if (entry.type === 'todo') {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'todo-row';
        row.textContent = todoText(entry.body) || 'Empty TODO';
        row.title = 'Jump to TODO in ' + entry.file;
        row.onclick = () => jump(entry);
        rows.set(entry.row, row);
        parent.appendChild(row);
      } else {
        const group = document.createElement('details');
        group.open = !collapsed.has(entry.uid);
        const header = document.createElement('summary');
        const name = document.createElement('span');
        name.textContent = entry.title || commandForLevel(entry.level);
        const count = document.createElement('span');
        count.className = 'todo-count';
        count.textContent = String(entry.count);
        header.append(name, count);
        header.title = entry.file;
        group.appendChild(header);
        group.ontoggle = () => {
          if (!group.isConnected) return;
          if (group.open) collapsed.delete(entry.uid);
          else collapsed.add(entry.uid);
        };
        rows.set(entry.row, header);
        const children = document.createElement('div');
        children.className = 'todo-children';
        render(children, entry.children);
        group.appendChild(children);
        parent.appendChild(group);
      }
    }
  }
  return state => {
    if (doc !== state.doc) {
      doc = state.doc;
      const updated = todoTree(model, doc);
      if (tree?.outline !== updated.outline) {
        const count = updated.root.count;
        total.textContent = count + (count === 1 ? ' TODO' : ' TODOs');
        rows.clear();
        list.replaceChildren();
        if (count) render(list, updated.root.children);
        else list.textContent = 'Right-click in the paper and choose Add TODO.';
        current = null;
      }
      tree = updated;
    }
    const next = rows.get(tree.at(state.selection).row);
    if (next === current) return;
    current?.removeAttribute('aria-current');
    current = next;
    if (!current) return;
    current.setAttribute('aria-current', 'location');
    // Follow the cursor without moving keyboard focus or scrolling the paper.
    for (let el = current.parentElement; el && el !== list; el = el.parentElement) {
      if (el.tagName === 'DETAILS') el.open = true;
    }
    const row = current;
    requestAnimationFrame(() => {
      if (current !== row || !row.isConnected) return;
      const pane = row.closest('.right');
      const bounds = row.getBoundingClientRect();
      const top = pane.querySelector('.sidebar-tabs').getBoundingClientRect().bottom;
      const bottom = pane.getBoundingClientRect().bottom;
      if (bounds.top < top) pane.scrollTop -= top - bounds.top + 5;
      else if (bounds.bottom > bottom) pane.scrollTop += bounds.bottom - bottom + 5;
    });
  };
}
