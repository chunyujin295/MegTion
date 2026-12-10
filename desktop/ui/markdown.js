import { Extension, InputRule, wrappingInputRule } from '@tiptap/core';
import { TaskItem } from '@tiptap/extension-list';
import { createTable } from '@tiptap/extension-table';
import { Fragment } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

const taskMarker = /^(?:[-+*][ \t]+)?\[([ xX]?)\][ \t\n]$/;

export const MarkdownTaskItem = TaskItem.extend({
  addInputRules() {
    return [
      new InputRule({
        find: taskMarker,
        handler: ({ state, range, match }) => {
          const { tr, schema } = state;
          const { bulletList, listItem, paragraph, taskItem, taskList } = schema.nodes;
          const start = tr.doc.resolve(range.from);
          const itemDepth = start.depth - 1;
          const listDepth = itemDepth - 1;
          if (listDepth < 1 || start.parent.type !== paragraph || start.index(itemDepth) !== 0) return null;

          const item = start.node(itemDepth);
          const list = start.node(listDepth);
          const checked = match[1].toLowerCase() === 'x';
          if (item.type === taskItem) {
            tr.delete(range.from, range.to).setNodeMarkup(start.before(itemDepth), undefined, { ...item.attrs, checked });
            return;
          }
          if (item.type !== listItem || list.type !== bulletList) return null;

          // Keep the surrounding bullets when only this item becomes a checkbox.
          const itemIndex = start.index(listDepth);
          const before = list.content.cutByIndex(0, itemIndex);
          const after = list.content.cutByIndex(itemIndex + 1, list.childCount);
          const text = start.parent.copy(start.parent.content.cut(range.to - range.from));
          const task = taskList.create(null, taskItem.create({ checked }, item.content.replaceChild(0, text)));
          const replacement = [task];
          if (before.size) replacement.unshift(list.copy(before));
          if (after.size) replacement.push(list.copy(after));
          const position = start.before(listDepth);
          tr.replaceWith(position, position + list.nodeSize, replacement);
          tr.setSelection(TextSelection.create(tr.doc, position + (before.size ? before.size + 2 : 0) + 3));
        }
      }),
      wrappingInputRule({
        find: taskMarker,
        type: this.type,
        getAttributes: match => ({ checked: match[1].toLowerCase() === 'x' })
      })
    ];
  }
});

export const MarkdownTableInput = Extension.create({
  name: 'markdownTableInput',

  addKeyboardShortcuts() {
    return {
      'Mod-Enter': ({ editor }) => editor.commands.addRowAfter(),
      Enter: ({ editor }) => {
        const { schema, selection } = editor.state;
        const cursor = selection.$cursor;
        if (!cursor || cursor.depth !== 1 || cursor.parent.type !== schema.nodes.paragraph ||
            cursor.parentOffset !== cursor.parent.content.size) return false;

        const line = cursor.parent.textContent;
        const start = cursor.before();
        const end = cursor.after();
        let from = start;
        let table;
        let cellOffset = 1;
        if (/^[ \t]*(?:\|[ \t]*){3,}$/.test(line)) {
          const columns = line.match(/\|/g).length - 1;
          table = createTable(schema, 3, columns, true);
        } else {
          if (!/^[\s|:-]+$/.test(line) || !line.includes('-')) return false;
          const header = editor.state.doc.resolve(start).nodeBefore;
          if (!header || header.type !== schema.nodes.paragraph || !header.textContent.includes('|')) return false;

          const source = editor.markdown.serialize({ type: 'doc', content: [header.toJSON()] }).trimEnd();
          const [parsed] = editor.markdown.parse(`${source}\n${line}`).content ?? [];
          if (parsed?.type !== 'table') return false;

          const head = schema.nodeFromJSON(parsed);
          const cells = head.firstChild.content.content.map(cell => schema.nodes.tableCell.createAndFill({ align: cell.attrs.align }));
          const firstRow = schema.nodes.tableRow.create(null, cells);
          table = head.copy(head.content.append(Fragment.from(firstRow)));
          from -= header.nodeSize;
          cellOffset += head.firstChild.nodeSize;
        }

        const tr = editor.state.tr.replaceWith(from, end, table);
        tr.setSelection(TextSelection.near(tr.doc.resolve(from + cellOffset), 1)).scrollIntoView();
        editor.view.dispatch(tr);
        return true;
      }
    };
  }
});

export function pasteMarkdown(editor, event) {
  const clipboard = event.clipboardData;
  const text = clipboard?.getData('text/plain');
  if (!text || clipboard.getData('text/html') || editor.isActive('codeBlock')) return false;

  const doc = editor.markdown.parse(text);
  const formatted = doc.content?.some(block => block.type !== 'paragraph' ||
    block.content?.some(inline => inline.type !== 'text' || inline.marks?.length));
  return formatted ? editor.commands.insertContent(doc) : false;
}

export function trailingParagraphDecorations({ doc, selection, schema }) {
  const last = doc.lastChild;
  if (last?.type !== schema.nodes.paragraph || last.content.size) return null;
  const end = doc.content.size;
  const start = end - last.nodeSize;
  const className = selection.$head.pos === start + 1 ? 'empty-trailing-paragraph has-caret' : 'empty-trailing-paragraph';
  return DecorationSet.create(doc, [Decoration.node(start, end, { class: className })]);
}
