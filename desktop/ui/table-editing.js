import { closeHistory } from '@tiptap/pm/history';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { addColumn, addRow, findTable, removeColumn, removeRow, TableMap } from '@tiptap/pm/tables';
import { Transform } from '@tiptap/pm/transform';

export function tableAtContext(editor, event) {
  const { doc, selection } = editor.state;
  const target = event.target;
  const element = target.closest('table') ?? target.closest('.tableWrapper')?.querySelector('table');
  let cellPos;
  let table;
  if (element) {
    const nearest = target.closest('td, th');
    const cell = nearest?.closest('table') === element ? nearest : element.querySelector('td, th');
    if (!cell) return null;
    cellPos = editor.view.posAtDOM(cell, 0);
    table = findTable(doc.resolve(cellPos));
  } else if (event.button !== 2) {
    if (selection instanceof NodeSelection && selection.node.type.spec.tableRole === 'table') {
      table = { node: selection.node, pos: selection.from };
      cellPos = selection.from + 3;
    } else {
      cellPos = selection.$head.pos;
      table = findTable(selection.$head);
    }
  }
  if (!table) return null;
  const { width, height } = TableMap.get(table.node);
  return { pos: table.pos, cellPos, columns: width, rows: height };
}

export function editTableCell(editor, table, command) {
  return editor.chain().command(({ tr }) => {
    tr.setSelection(TextSelection.near(tr.doc.resolve(table.cellPos), 1));
    return true;
  })[command]().run();
}

export function removeTable(editor, table) {
  return editor.chain().setNodeSelection(table.pos).deleteSelection().command(({ tr }) => {
    closeHistory(tr);
    return true;
  }).run();
}

export function resizeTable(editor, { pos }, rows, columns) {
  if (!Number.isSafeInteger(rows) || rows < 1 || !Number.isSafeInteger(columns) || columns < 1) return false;
  const tr = editor.state.tr;
  const tableStart = pos + 1;
  const original = tr.doc.nodeAt(pos);
  if (original?.type.spec.tableRole !== 'table') return false;
  const initial = TableMap.get(original);

  function adjust(axis, size, grow, shrink) {
    let table = tr.doc.nodeAt(pos);
    let map = TableMap.get(table);
    while (map[axis] !== size) {
      const change = new Transform(tr.doc);
      const rect = { table, map, tableStart };
      if (map[axis] < size) grow(change, rect, map[axis]);
      else shrink(change, rect, map[axis] - 1);
      for (const step of change.steps) tr.step(step);
      table = tr.doc.nodeAt(pos);
      const previous = map[axis];
      map = TableMap.get(table);
      if (map[axis] === previous) return false;
    }
    return true;
  }

  // Shrink before growing so intermediate shapes cannot exceed both end states.
  if (!adjust('width', Math.min(initial.width, columns), addColumn, removeColumn) ||
      !adjust('height', rows, addRow, removeRow) || !adjust('width', columns, addColumn, removeColumn)) return false;
  tr.setSelection(NodeSelection.create(tr.doc, pos)).scrollIntoView();
  editor.view.dispatch(tr.docChanged ? closeHistory(tr) : tr);
  return true;
}
