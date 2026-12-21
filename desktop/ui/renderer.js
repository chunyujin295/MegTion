import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { TaskList } from '@tiptap/extension-list';
import Image from '@tiptap/extension-image';
import { Markdown } from '@tiptap/markdown';
import { MarkdownTableInput, MarkdownTaskItem, pasteMarkdown, trailingParagraphDecorations } from './markdown.js';
import { editTableCell, removeTable, resizeTable, tableAtContext } from './table-editing.js';
import { emojiGroups } from './title-emojis.js';

const root = document.getElementById('app');
const api = window.magtion;
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
const themeOptions = [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']];
const newNoteCommand = { name: 'new', label: '新增便签', glyph: 'plus', key: 'n', shortcut: 'Ctrl+N' };
const noteCommands = [
  newNoteCommand,
  { name: 'export', label: '导出 Markdown…', glyph: 'file-down', key: 'e', shortcut: 'Ctrl+Shift+E', shift: true },
  { name: 'hide', label: '从桌面隐藏', glyph: 'eye-off', key: 'h', shortcut: 'Ctrl+Shift+H', shift: true },
  { name: 'trash', label: '删除便签', glyph: 'trash-2', key: 'delete', shortcut: 'Ctrl+Shift+Delete', shift: true }
];
let themeMode = 'system';

function applyTheme() {
  document.documentElement.dataset.theme = themeMode === 'system' ? (systemTheme.matches ? 'dark' : 'light') : themeMode;
}

function setTheme(value) {
  themeMode = themeOptions.some(([mode]) => mode === value) ? value : 'system';
  applyTheme();
}

systemTheme.addEventListener('change', applyTheme);
const palette = [
  ['杏黄', '#FFEDBB'], ['薄荷', '#CFECD9'], ['浅紫', '#E9DDF6'],
  ['珊瑚', '#FADBD6'], ['天空', '#D9E9F8'], ['雾灰', '#E5EBE7']
];
function element(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined) item.textContent = text;
  return item;
}

function icon(name) {
  const item = element('span', 'glyph');
  item.setAttribute('aria-hidden', 'true');
  item.style.setProperty('--glyph', 'url("icons/' + name + '.svg")');
  return item;
}

function button(label, action, { glyph, className = '', only = false } = {}) {
  const item = element('button', className);
  item.type = 'button';
  if (glyph) item.append(icon(glyph));
  if (!only) item.append(document.createTextNode(label));
  if (only) item.setAttribute('aria-label', label);
  item.title = label;
  item.addEventListener('click', action);
  return item;
}

function action(name, payload) {
  return api.send(name, payload).catch(error => {
    console.error(error);
    document.dispatchEvent(new CustomEvent('magtion-error', { detail: '操作没有完成，请重试。' }));
  });
}

function toggle(label, value, changed, hint) {
  const row = element('label', 'switch-row');
  const description = element('span', '', label);
  const input = element('input');
  input.type = 'checkbox';
  input.setAttribute('role', 'switch');
  input.checked = value;
  if (hint) row.title = hint;
  input.addEventListener('change', () => changed(input.checked));
  row.append(description, input);
  return row;
}

function range(label, value, min, max, step, changed) {
  const row = element('label', 'range-row');
  const output = element('output', '', value + '%');
  const slider = element('input');
  slider.type = 'range';
  slider.min = String(min);
  slider.max = String(max);
  slider.step = String(step);
  slider.value = String(value);
  slider.setAttribute('aria-label', label);
  slider.addEventListener('input', () => {
    output.value = slider.value + '%';
    changed(Number(slider.value));
  });
  row.append(element('span', '', label), output, slider);
  return row;
}

function appearanceControls(initial, changed) {
  const controls = element('div', 'appearance-controls');
  const swatches = element('div', 'swatches');
  let selected = initial.color.toUpperCase();
  const custom = element('input', 'custom-color');
  custom.type = 'color';
  custom.value = selected;
  custom.title = '自定义颜色';
  custom.setAttribute('aria-label', '自定义颜色');
  function select(color) {
    selected = color.toUpperCase();
    custom.value = selected;
    for (const swatch of swatches.querySelectorAll('button'))
      swatch.setAttribute('aria-pressed', String(swatch.dataset.color === selected));
    changed({ color: selected });
  }
  for (const [name, color] of palette) {
    const swatch = button(name, () => select(color), { className: 'swatch', only: true });
    swatch.style.setProperty('--swatch', color);
    swatch.dataset.color = color;
    swatch.setAttribute('aria-pressed', String(color === selected));
    swatches.append(swatch);
  }
  custom.addEventListener('input', () => select(custom.value));
  swatches.append(custom);
  const colors = element('div', 'color-setting');
  colors.append(element('div', 'field-caption', '颜色'), swatches);
  controls.append(
    colors,
    range('整体字号', initial.textScale, 80, 160, 5, textScale => changed({ textScale })),
    range('背景不透明度', initial.opacity, 0, 100, 1, opacity => changed({ opacity })),
    toggle('磨砂背景', initial.frosted, frosted => changed({ frosted }), '背景不透明度低于 100% 时生效')
  );
  return controls;
}

function titleEmojiPicker(title, beginEdit, endEdit) {
  const picker = element('div', 'emoji-picker');
  picker.id = 'title-emoji-picker';
  picker.popover = 'auto';
  picker.setAttribute('role', 'group');
  picker.setAttribute('aria-label', '标题表情');
  const trigger = button('表情', () => {}, { glyph: 'smile', className: 'icon', only: true });
  trigger.setAttribute('popovertarget', picker.id);

  const filters = element('div', 'emoji-filters');
  const search = element('input');
  search.type = 'search';
  search.placeholder = '搜索表情';
  search.setAttribute('aria-label', '搜索表情');
  const category = element('select');
  category.setAttribute('aria-label', '表情分类');
  category.append(element('option', '', '全部分类'));
  for (const [name] of emojiGroups) category.append(element('option', '', name));
  const grid = element('div', 'emoji-grid');
  filters.append(search, category);
  picker.append(filters, grid);
  let start, end, wasEditing;

  function render() {
    const query = search.value.trim();
    const visible = category.selectedIndex ? [emojiGroups[category.selectedIndex - 1]] : emojiGroups;
    const remaining = title.maxLength - title.value.length + end - start;
    grid.replaceChildren();
    for (const [, entries] of visible) {
      for (const [label, emoji] of entries) {
        if (query && !label.includes(query) && !emoji.includes(query)) continue;
        const option = button(label, () => {
          picker.hidePopover();
          if (!beginEdit()) return;
          title.setSelectionRange(start, end);
          if (!document.execCommand('insertText', false, emoji)) {
            title.setRangeText(emoji, start, end, 'end');
            title.dispatchEvent(new Event('input', { bubbles: true }));
          }
          if (!wasEditing) endEdit();
        }, { only: true });
        option.textContent = emoji;
        option.disabled = emoji.length > remaining;
        grid.append(option);
      }
    }
    if (!grid.childElementCount) grid.append(element('span', 'emoji-empty', '没有匹配的表情'));
    picker.scrollTop = 0;
  }

  search.addEventListener('input', render);
  category.addEventListener('change', render);
  picker.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open') return;
    const top = Math.max(6, Math.min(trigger.getBoundingClientRect().bottom + 5, window.innerHeight - 116));
    picker.style.setProperty('--picker-top', `${top}px`);
    wasEditing = !title.readOnly;
    start = wasEditing ? title.selectionStart : title.value.length;
    end = wasEditing ? title.selectionEnd : start;
    search.value = '';
    render();
  });
  window.addEventListener('blur', () => picker.hidePopover());
  return { trigger, picker };
}

function noteUi(model) {
  let note = model.note;
  let visual = model.wallpaper;
  let sourceMode = false;
  let preparingDataSwitch = false;
  let editedSource = false;
  let lastSent = note.body;
  let saveTimer;
  const card = element('article', 'note');
  const applyFont = font => card.style.setProperty('--note-font', font ? `"${CSS.escape(font)}", var(--ui-font)` : '');
  applyFont(model.noteFont);
  const surface = element('div', 'note-surface');
  const wallpaper = element('div', 'blurry-wallpaper');
  const tint = element('div', 'note-tint');
  const grain = element('div', 'note-grain');
  surface.ariaHidden = 'true';
  surface.append(wallpaper, tint, grain);
  const top = element('header', 'note-bar');
  const grip = button('移动便签', () => {}, { glyph: 'grip-vertical', className: 'icon note-grip', only: true });
  const title = element('input', 'note-title');
  title.value = note.title;
  title.maxLength = 120;
  title.readOnly = true;
  title.placeholder = '未命名便签';
  title.setAttribute('aria-label', '便签标题');
  title.setAttribute('aria-keyshortcuts', 'Enter F2');
  title.title = '双击编辑标题，拖动可移动便签';
  let titleBeforeEdit;

  function beginTitleEdit() {
    if (preparingDataSwitch) return false;
    if (title.readOnly) titleBeforeEdit = title.value;
    title.readOnly = false;
    title.focus({ preventScroll: true });
    return true;
  }

  function endTitleEdit() {
    title.readOnly = true;
    title.setSelectionRange(0, 0);
    title.scrollLeft = 0;
  }

  title.addEventListener('input', () => {
    note.title = title.value;
    action('title', title.value);
  });
  const fold = button('折叠便签', () => { flush(); action('fold'); }, { glyph: 'minus', className: 'icon', only: true });
  const more = button('便签外观', () => { flush(); action('appearance'); }, { glyph: 'ellipsis', className: 'icon', only: true });
  const { trigger: emojiButton, picker: emojiPicker } = titleEmojiPicker(title, beginTitleEdit, endTitleEdit);
  top.append(grip, title, emojiButton, fold, more);
  const body = element('div', 'note-body');
  const menu = element('div', 'editor-popup editor-menu');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', '正文编辑');
  menu.hidden = true;
  const tablePicker = element('div', 'editor-popup table-picker');
  tablePicker.setAttribute('role', 'group');
  tablePicker.setAttribute('aria-label', '表格尺寸与操作');
  tablePicker.hidden = true;
  const scroller = element('div', 'body-scroll');
  const content = element('div', 'editor-root');
  const source = element('textarea', 'source-editor');
  source.setAttribute('aria-label', 'Markdown 源码');
  source.spellcheck = false;
  source.hidden = true;
  scroller.append(content, source);
  body.append(scroller, menu, tablePicker);
  card.append(surface, top, body, emojiPicker);
  for (const edge of ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']) {
    const handle = element('div', 'resize-edge');
    handle.dataset.edge = edge;
    handle.ariaHidden = 'true';
    setDrag(handle, edge);
    card.append(handle);
  }
  setDrag(grip, 'move');
  let titleDragged = false;
  title.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !title.readOnly) return;
    titleDragged = false;
    title.focus({ preventScroll: true });
  });
  setDrag(title, 'move', {
    canStart: () => title.readOnly && !preparingDataSwitch,
    threshold: 4,
    onStart: () => { titleDragged = true; }
  });
  title.addEventListener('dblclick', event => {
    if (event.button !== 0 || titleDragged || !title.readOnly || !beginTitleEdit()) return;
    event.preventDefault();
    title.select();
  });
  document.addEventListener('focusin', event => {
    if (!title.readOnly && event.target !== title && event.target !== emojiButton && !emojiPicker.contains(event.target)) {
      endTitleEdit();
    }
  });
  window.addEventListener('blur', endTitleEdit);
  root.append(card);

  const extensions = [
    StarterKit.configure({ link: { openOnClick: false }, heading: { levels: [1, 2, 3, 4, 5, 6] } }),
    Markdown.configure({ markedOptions: { gfm: true } }),
    MarkdownTableInput, TableKit.configure({ table: { resizable: false, allowTableNodeSelection: true } }), TaskList,
    MarkdownTaskItem.configure({ nested: true, HTMLAttributes: { 'data-type': 'taskItem' } }),
    Image.configure({ allowBase64: true })
  ];
  const editor = new Editor({
    element: content, extensions, content: note.body, contentType: 'markdown',
    editorProps: {
      attributes: { 'aria-label': '便签正文', role: 'textbox', 'aria-multiline': 'true', spellcheck: 'false' },
      handlePaste: (_, event) => pasteMarkdown(editor, event),
      decorations: trailingParagraphDecorations
    },
    onUpdate: () => scheduleSave()
  });
  title.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey) return;
    if (title.readOnly && ['Enter', 'F2'].includes(event.key)) {
      event.preventDefault();
      if (!event.repeat && beginTitleEdit()) title.select();
    } else if (!title.readOnly && ['Enter', 'Escape'].includes(event.key)) {
      event.preventDefault();
      if (event.repeat) return;
      if (event.key === 'Escape' && title.value !== titleBeforeEdit) {
        title.value = titleBeforeEdit;
        title.dispatchEvent(new Event('input', { bubbles: true }));
      }
      endTitleEdit();
    }
  });

  function focusBody() {
    if (sourceMode) source.focus();
    else editor.view.focus();
  }

  function menuItem(label, callback, disabled = false) {
    const item = button(label, () => { menu.hidden = true; focusBody(); callback(); });
    item.setAttribute('role', 'menuitem');
    item.disabled = disabled;
    menu.append(item);
  }

  function placePopup(popup, { clientX, clientY }) {
    popup.style.left = `${Math.max(4, Math.min(clientX, window.innerWidth - popup.offsetWidth - 4))}px`;
    popup.style.top = `${Math.max(4, Math.min(clientY, window.innerHeight - popup.offsetHeight - 4))}px`;
  }

  function hideContextMenus() {
    menu.hidden = true;
    tablePicker.hidden = true;
  }

  async function paste() {
    const mode = sourceMode;
    const text = await action('paste');
    if (!text || sourceMode !== mode || note.folded) return;
    if (sourceMode) {
      source.setRangeText(text, source.selectionStart, source.selectionEnd, 'end');
      source.dispatchEvent(new Event('input'));
    } else editor.view.pasteText(text);
  }

  function openTablePicker(table, anchor) {
    const tools = element('div', 'table-picker-tools');
    function tableTool(label, callback, { glyph, caption, disabled = false } = {}) {
      const control = button(label, () => { hideContextMenus(); focusBody(); callback(); }, { glyph, only: true });
      if (caption) control.textContent = caption;
      control.disabled = disabled;
      tools.append(control);
    }
    tableTool('选中整张表格', () => editor.commands.setNodeSelection(table.pos), { glyph: 'square-dashed' });
    tableTool('在下方插入行', () => editTableCell(editor, table, 'addRowAfter'), { caption: '行+' });
    tableTool('删除当前行', () => editTableCell(editor, table, 'deleteRow'), { caption: '行−', disabled: table.rows === 1 });
    tableTool('在右侧插入列', () => editTableCell(editor, table, 'addColumnAfter'), { caption: '列+' });
    tableTool('删除当前列', () => editTableCell(editor, table, 'deleteColumn'), { caption: '列−', disabled: table.columns === 1 });
    tableTool('删除整张表格', () => removeTable(editor, table), { glyph: 'trash-2' });

    const grid = element('div', 'table-size-grid');
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', '表格尺寸网格');
    grid.hidden = true;
    const form = element('form', 'table-size-fields');
    function sizeField(label, value) {
      const input = element('input');
      input.type = 'number';
      input.min = '1';
      input.step = '1';
      input.required = true;
      input.value = String(value);
      input.setAttribute('aria-label', label);
      input.title = label;
      return input;
    }
    const columns = sizeField('列数', table.columns);
    const rows = sizeField('行数（含表头）', table.rows);
    const apply = element('button', 'apply-table-size');
    apply.append(icon('check'));
    apply.type = 'submit';
    apply.setAttribute('aria-label', '应用表格尺寸');
    apply.title = '应用表格尺寸';
    form.append(columns, element('span', 'size-times', '×'), rows, apply);

    function applySize(width, height) {
      if (height * width > Math.max(4096, table.rows * table.columns)) {
        columns.setCustomValidity('表格过大，请减少行数或列数。');
        columns.reportValidity();
        return;
      }
      if (resizeTable(editor, table, height, width)) {
        hideContextMenus();
        focusBody();
      }
    }

    form.addEventListener('submit', event => {
      event.preventDefault();
      applySize(columns.valueAsNumber, rows.valueAsNumber);
    });
    tablePicker.replaceChildren(tools, grid, form);
    tablePicker.hidden = false;
    // Leave room for the controls and reduce the visible grid on short notes.
    const gap = Number.parseFloat(getComputedStyle(tablePicker).rowGap);
    const room = Math.max(1, Math.floor(window.innerHeight - tablePicker.offsetHeight - gap - 10));
    const availableWidth = Math.max(1, window.innerWidth - 28);
    const gridColumns = Math.max(1, Math.min(6, Math.floor(availableWidth / 12)));
    const cellSize = Math.min(20, Math.floor(availableWidth / gridColumns), Math.max(12, Math.floor((room - 9) / 10)), room);
    const gridRows = Math.min(10, Math.floor((room + 1) / (cellSize + 1)));
    grid.style.setProperty('--cell-size', `${cellSize}px`);
    grid.style.setProperty('--grid-columns', String(gridColumns));
    const cells = [];

    function markSize(width, height) {
      for (const cell of cells) cell.button.classList.toggle('in-size', cell.column <= width && cell.row <= height);
    }

    for (let row = 1; row <= gridRows; row++) {
      for (let column = 1; column <= gridColumns; column++) {
        const label = `${column} 列 × ${row} 行`;
        const choice = button(label, () => applySize(column, row), { only: true });
        choice.tabIndex = -1;
        const preview = () => {
          columns.setCustomValidity('');
          columns.value = String(column);
          rows.value = String(row);
          markSize(column, row);
        };
        choice.addEventListener('pointerenter', preview);
        choice.addEventListener('focus', () => {
          for (const cell of cells) cell.button.tabIndex = -1;
          choice.tabIndex = 0;
          preview();
        });
        cells.push({ row, column, button: choice });
        grid.append(choice);
      }
    }

    cells[(Math.min(table.rows, gridRows) - 1) * gridColumns + Math.min(table.columns, gridColumns) - 1].button.tabIndex = 0;
    markSize(table.columns, table.rows);
    form.addEventListener('input', () => {
      columns.setCustomValidity('');
      markSize(columns.valueAsNumber, rows.valueAsNumber);
    });
    grid.addEventListener('keydown', event => {
      const direction = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[event.key];
      if (!direction) return;
      const cell = cells.find(cell => cell.button === event.target);
      if (!cell) return;
      event.preventDefault();
      const row = Math.max(1, Math.min(gridRows, cell.row + direction[0]));
      const column = Math.max(1, Math.min(gridColumns, cell.column + direction[1]));
      cells[(row - 1) * gridColumns + column - 1].button.focus();
    });
    grid.hidden = false;
    placePopup(tablePicker, anchor);
    columns.focus();
  }

  body.addEventListener('contextmenu', event => {
    event.preventDefault();
    if (menu.contains(event.target) || tablePicker.contains(event.target)) return;
    hideContextMenus();
    const table = sourceMode ? null : tableAtContext(editor, event);
    if (!sourceMode && event.button === 2) {
      const hit = editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
      const { from, to } = editor.state.selection;
      if (hit && (hit.pos < from || hit.pos > to)) editor.commands.setTextSelection(hit.pos);
    }

    if (table) {
      openTablePicker(table, event);
      return;
    }
    menu.replaceChildren();
    const empty = sourceMode ? source.selectionStart === source.selectionEnd : editor.state.selection.empty;
    menuItem('剪切', () => document.execCommand('cut'), empty);
    menuItem('复制', () => document.execCommand('copy'), empty);
    menuItem('粘贴', paste);
    menuItem(sourceMode ? '返回正文编辑' : 'Markdown 源码', toggleSource);

    menu.hidden = false;
    placePopup(menu, event);
    menu.querySelector('button:enabled')?.focus();
  });

  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      menu.hidden = true;
      focusBody();
      if (event.key === 'Escape') event.preventDefault();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(menu.querySelectorAll('button:enabled'));
    const current = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  });
  tablePicker.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    hideContextMenus();
    focusBody();
  });
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target) && !tablePicker.contains(event.target)) hideContextMenus();
  });
  window.addEventListener('blur', hideContextMenus);
  window.addEventListener('resize', hideContextMenus);

  content.addEventListener('click', event => {
    const link = event.target.closest('a[href]');
    if (!link) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) action('open-link', link.getAttribute('href'));
  });
  source.addEventListener('input', () => { editedSource = true; scheduleSave(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  window.addEventListener('beforeunload', flush);
  body.addEventListener('focusout', event => { if (!body.contains(event.relatedTarget)) flush(); });

  function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => flush(true), 56);
  }

  function flush(didChange = false) {
    if (!didChange && !saveTimer) return;
    clearTimeout(saveTimer);
    saveTimer = undefined;
    const text = sourceMode ? source.value : editor.getMarkdown();
    if (text === lastSent) return;
    lastSent = note.body = text;
    action('body', text);
  }

  function toggleSource() {
    flush();
    sourceMode = !sourceMode;
    source.hidden = !sourceMode;
    content.hidden = sourceMode;
    if (sourceMode) {
      source.value = lastSent;
      editedSource = false;
      source.focus();
    } else {
      if (editedSource) editor.commands.setContent(lastSent, { contentType: 'markdown', emitUpdate: false });
      editor.commands.focus('end');
      editor.view.focus();
    }
  }

  function style() {
    const current = note.appearance;
    const channels = current.color.match(/[\da-f]{2}/gi).map(channel => parseInt(channel, 16));
    const alpha = current.opacity / 100;
    const brightness = (channels[0] * .21 + channels[1] * .72 + channels[2] * .07) * alpha + (1 - alpha) * 42;
    card.style.setProperty('--note-tint', current.color);
    card.style.setProperty('--note-opacity', String(alpha));
    card.style.setProperty('--note-light-ink', brightness < 116 ? '#fffdf4' : '#243029');
    card.style.setProperty('--text-scale', String(current.textScale / 100));
    card.classList.toggle('low-opacity', current.opacity < 30);
    card.classList.toggle('translucent', current.opacity < 70);
    card.classList.toggle('frosted', current.frosted && current.opacity < 100);
    card.classList.toggle('folded', note.folded);
    emojiButton.hidden = note.folded;
    body.hidden = note.folded;
    if (note.folded) {
      hideContextMenus();
      emojiPicker.hidePopover();
    }
    const label = note.folded ? '展开便签' : '折叠便签';
    if (fold.title !== label) fold.replaceChildren(icon(note.folded ? 'chevron-down' : 'minus'));
    fold.setAttribute('aria-label', label);
    fold.setAttribute('aria-expanded', String(!note.folded));
    fold.title = label;
    if (visual && current.frosted && current.opacity < 100) {
      wallpaper.style.backgroundImage = 'url("' + visual.url + '")';
      wallpaper.style.backgroundSize = visual.width + 'px ' + visual.height + 'px';
      wallpaper.style.backgroundPosition = `${visual.x}px ${visual.y}px`;
    } else wallpaper.style.backgroundImage = '';
  }

  api.watch(update => {
    if (update.prepareDataSwitch) {
      flush();
      preparingDataSwitch = true;
      endTitleEdit();
      emojiPicker.hidePopover();
      emojiButton.disabled = true;
      source.readOnly = true;
      editor.setEditable(false, false);
      action('data-switch-ready', update.prepareDataSwitch);
      return;
    }
    if (update.resumeAfterDataSwitch) {
      preparingDataSwitch = false;
      emojiButton.disabled = false;
      source.readOnly = false;
      editor.setEditable(true, false);
    }
    if (update.trashRequested) {
      flush();
      action('trash', update.expectedBlank);
      return;
    }
    if (update.note) note = { ...note, folded: update.note.folded };
    if (update.appearance) note.appearance = update.appearance;
    if ('wallpaper' in update) visual = update.wallpaper;
    if ('noteFont' in update) applyFont(update.noteFont);
    style();
    if (update.focusTitle) title.focus({ preventScroll: true });
  });
  style();
  return command => {
    if (preparingDataSwitch) return;
    flush();
    if (command === 'trash') action('appearance', { confirmDelete: true });
    else action(command);
  };
}

function setDrag(handle, edge, { canStart = () => true, threshold = 0, onStart } = {}) {
  let pointer;
  let origin;
  let active = false;
  function start() {
    active = true;
    onStart?.();
    api.drag('start', { edge });
  }
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || pointer !== undefined || !canStart()) return;
    pointer = event.pointerId;
    handle.setPointerCapture(pointer);
    if (threshold) origin = { x: event.screenX, y: event.screenY };
    else start();
    event.preventDefault();
  });
  if (threshold) handle.addEventListener('pointermove', event => {
    if (event.pointerId !== pointer || active) return;
    if (Math.hypot(event.screenX - origin.x, event.screenY - origin.y) >= threshold) start();
  });
  for (const eventName of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    handle.addEventListener(eventName, event => {
      if (event.pointerId !== pointer) return;
      pointer = undefined;
      if (active) api.drag('end');
      active = false;
    });
  }
}

function inspectorUi(model) {
  const frame = element('main', 'inspector');
  frame.append(windowHeader('便签外观', true));
  const options = element('div', 'inspector-content');
  options.append(appearanceControls(model.note.appearance, patch => action('style', patch)));
  const footer = element('div', 'inspector-actions');
  const dialog = element('dialog', 'trash-confirmation');
  const title = element('h2', '', '删除便签');
  title.id = 'trash-confirmation-title';
  const message = element('p');
  message.id = 'trash-confirmation-message';
  message.setAttribute('aria-live', 'polite');
  dialog.setAttribute('aria-labelledby', title.id);
  dialog.setAttribute('aria-describedby', message.id);
  const choices = element('div', 'confirm-actions');
  let expectedBlank;
  let checking = false;
  const cancel = button('否', () => dialog.close());
  cancel.autofocus = true;
  const confirm = button('是', async () => {
    confirm.disabled = cancel.disabled = true;
    if (await action('trash-confirm', expectedBlank) !== true) {
      confirm.disabled = cancel.disabled = false;
      cancel.focus();
    }
  }, { className: 'danger' });
  dialog.addEventListener('cancel', event => {
    if (confirm.disabled) event.preventDefault();
  });
  choices.append(cancel, confirm);
  dialog.append(title, message, choices);

  function showConfirmation(blank) {
    expectedBlank = blank;
    message.textContent = blank ? '这是空白便签，将直接删除。是否同意？' : '是否将此便签移入回收站？';
    confirm.disabled = cancel.disabled = false;
    if (!dialog.open) dialog.showModal();
    cancel.focus();
  }

  async function runCommand(command) {
    if (command !== 'trash') return action(command);
    if (checking || dialog.open) return;
    checking = true;
    const blank = await action('trash-status');
    checking = false;
    if (typeof blank === 'boolean') showConfirmation(blank);
  }

  for (const { name, label, glyph, shortcut } of noteCommands) {
    const item = button(label, () => runCommand(name), { glyph });
    item.title = `${label}（${shortcut}）`;
    item.setAttribute('aria-keyshortcuts', shortcut.replace('Ctrl', 'Control'));
    const hint = element('kbd', '', shortcut);
    hint.ariaHidden = 'true';
    item.append(hint);
    footer.append(item);
  }
  options.append(footer);
  if (model.linux) footer.append(button('所有便签', () => action('library'), { glyph: 'list' }));
  frame.append(options, dialog);
  root.append(frame);
  api.watch(update => {
    if (typeof update.trashStatus === 'boolean' && dialog.open) showConfirmation(update.trashStatus);
  });
  if (model.confirmDelete) runCommand('trash');
  return runCommand;
}

function windowHeader(label, small = false) {
  const titlebar = element('header', 'window-header' + (small ? ' small-header' : ''));
  const mark = element('img', 'mark');
  mark.src = 'MagTion.ico';
  mark.alt = '';
  titlebar.append(mark);
  titlebar.append(element('strong', '', label));
  titlebar.append(button('关闭', () => action('close'), { glyph: 'x', className: 'icon window-close', only: true }));
  return titlebar;
}

function searchExcerpt(text, match) {
  const matchEnd = match.index + match[0].length;
  const lineStart = text.lastIndexOf('\n', match.index - 1) + 1;
  const nextLine = text.indexOf('\n', matchEnd);
  let start = Math.max(lineStart, match.index - 12);
  let end = Math.min(nextLine === -1 ? text.length : nextLine, matchEnd + 90);
  if (/[\uDC00-\uDFFF]/.test(text[start])) start++;
  if (/[\uDC00-\uDFFF]/.test(text[end])) end--;
  return { start, end };
}

function highlightMatches(target, text, pattern, hit) {
  const excerpt = hit ? searchExcerpt(text, hit) : { start: 0, end: text.length };
  const preview = text.slice(excerpt.start, excerpt.end);
  if (excerpt.start) target.append('…');
  let end = 0;
  if (hit) {
    for (const match of preview.matchAll(pattern)) {
      target.append(preview.slice(end, match.index), element('mark', '', match[0]));
      end = match.index + match[0].length;
    }
  }
  target.append(preview.slice(end));
  if (excerpt.end < text.length) target.append('…');
  return target;
}

function panelUi(initial) {
  let model = initial;
  let view = model.view ?? 'library';
  let inTrash = false;
  let term = '';
  let selected;
  const frame = element('main', 'window-panel');
  frame.append(windowHeader('MagTion'));
  const nav = element('nav', 'panel-nav');
  const goTo = value => { view = value; render(); };
  const listTab = button('所有便签', () => goTo('library'), { glyph: 'list' });
  const settingsTab = button('设置', () => goTo('settings'), { glyph: 'settings' });
  nav.append(listTab, settingsTab);
  if (model.linux) nav.append(button('退出 MagTion', () => action('quit'), { className: 'quit-app' }));
  const surface = element('div', 'panel-content');
  const status = element('div', 'panel-status');
  status.setAttribute('role', 'status');
  frame.append(nav, surface, status);
  root.append(frame);

  function renderList() {
    const workspace = element('div', 'library-layout');
    const tabs = element('div', 'library-tabs');
    const all = button('便签', () => { inTrash = false; selected = undefined; render(); });
    const trash = button('回收站', () => { inTrash = true; selected = undefined; render(); }, { glyph: 'trash-2' });
    all.setAttribute('aria-pressed', String(!inTrash));
    trash.setAttribute('aria-pressed', String(inTrash));
    tabs.append(all, trash);
    const header = element('div', 'library-tools');
    const search = element('label', 'search');
    search.append(icon('search'));
    const filter = element('input');
    filter.type = 'search';
    filter.value = term;
    filter.placeholder = '搜索标题或正文';
    filter.setAttribute('aria-label', '搜索标题或正文');
    filter.setAttribute('aria-controls', 'library-results');
    search.append(filter);
    header.append(search, button('导入', () => action('import'), { glyph: 'file-up' }),
      button('新建', () => action('new'), { glyph: 'plus', className: 'primary' }));
    const list = element('ul', 'note-list');
    list.id = 'library-results';
    const footer = element('div', 'library-actions');
    const selectionStatus = element('div', 'search-selection-status');
    selectionStatus.setAttribute('role', 'status');
    const rows = [];
    const openNote = id => { if (!inTrash && id) action('locate', { id }); };
    function refreshList() {
      const pattern = term ? new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu') : null;
      rows.length = 0;
      list.replaceChildren();
      for (const note of model.library) {
        if (note.archived !== inTrash) continue;
        const titleMatch = pattern && note.title.matchAll(pattern).next().value;
        const bodyMatch = pattern && note.preview.matchAll(pattern).next().value;
        if (pattern && !titleMatch && !bodyMatch) continue;
        const row = element('li');
        const item = button(note.title, () => { selected = note.id; markRows(); }, { only: true, className: 'library-row' });
        item.dataset.id = note.id;
        const chip = element('span', 'list-color');
        chip.style.backgroundColor = note.color;
        const copy = element('span', 'list-copy');
        const snippet = bodyMatch ? note.preview : note.preview.split(/\r?\n/)
          .find(line => line.trim())?.trim().replace(/^[#>\s]+|^[-*+] \[[ xX]\]\s+|\*\*/g, '').slice(0, 150);
        copy.append(highlightMatches(element('strong'), note.title, pattern, titleMatch),
          highlightMatches(element('span', 'list-preview'), snippet || '空白便签', pattern, bodyMatch));
        const state = inTrash ? '' : note.hidden ? '已隐藏' : note.folded ? '已折叠' : '桌面便签';
        item.append(chip, copy, element('span', 'list-state', state));
        item.addEventListener('dblclick', () => openNote(note.id));
        row.append(item);
        list.append(row);
        rows.push(item);
      }
      if (!rows.some(row => row.dataset.id === selected)) selected = rows[0]?.dataset.id;
      if (!rows.length) list.append(element('li', 'empty', term ? '没有匹配的便签' : inTrash ? '回收站为空' : '还没有便签'));
      markRows();
    }
    function markRows() {
      for (const row of rows) row.setAttribute('aria-pressed', String(row.dataset.id === selected));
      const selectionLabel = rows.find(row => row.dataset.id === selected)?.getAttribute('aria-label') ?? '';
      if (selectionStatus.textContent !== selectionLabel) selectionStatus.textContent = selectionLabel;
      const invoke = name => () => { if (selected) action(name, { id: selected }); };
      footer.replaceChildren(
        inTrash ? button('恢复便签', invoke('restore'), { glyph: 'archive-restore', className: 'primary' })
          : button('在桌面打开', invoke('locate'), { className: 'primary' }),
        button('导出 Markdown…', invoke('export'), { glyph: 'file-down' })
      );
      if (!inTrash) footer.append(button('移到回收站', invoke('trash'), { glyph: 'trash-2' }));
      for (const item of footer.children) item.disabled = !selected;
    }
    filter.addEventListener('input', () => { term = filter.value; refreshList(); });
    filter.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'Enter' && !inTrash && selected) {
        event.preventDefault();
        openNote(selected);
      }
      if (!rows.length || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      const current = rows.findIndex(row => row.dataset.id === selected);
      const next = Math.max(0, Math.min(rows.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)));
      selected = rows[next].dataset.id;
      markRows();
      rows[next].scrollIntoView({ block: 'nearest' });
    });
    list.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || inTrash) return;
      const row = event.target.closest('.library-row');
      if (!row) return;
      event.preventDefault();
      openNote(row.dataset.id);
    });
    workspace.append(tabs, header, list, footer, selectionStatus);
    refreshList();
    return workspace;
  }

  function renderSettings() {
    const box = element('div', 'settings-view');
    const general = element('section', 'settings-section');
    general.append(element('h2', '', '通用'));
    if (model.startupAvailable) {
      const startup = toggle(model.linux ? '开机自启动' : '随 Windows 启动', model.startup, checked => {
        model.startup = checked;
        action('startup', checked);
      }, model.linux ? '登录桌面时自动恢复便签并在托盘运行' : undefined);
      startup.querySelector('input').name = 'startup';
      general.append(startup);
    }
    general.append(toggle('拖动时吸附到网格', model.preferences.snap, checked => {
      model.preferences.snap = checked; action('preferences', { snap: checked });
    }));
    const themeLabel = element('label', 'theme-setting');
    const theme = element('select');
    for (const [mode, label] of themeOptions) {
      const option = element('option', '', label);
      option.value = mode;
      theme.append(option);
    }
    theme.value = model.preferences.theme ?? 'system';
    theme.addEventListener('change', () => {
      model.preferences.theme = theme.value;
      setTheme(theme.value);
      action('preferences', { theme: theme.value });
    });
    themeLabel.append(element('span', '', '主题'), theme);
    general.append(themeLabel);
    const fontLabel = element('label', 'font-setting');
    const font = element('select');
    const selectedFont = model.preferences.noteFont ?? '';
    const families = (model.fontFamilies ?? []).toSorted((a, b) => a.localeCompare(b));
    const systemFont = element('option', '', '跟随系统');
    systemFont.value = '';
    font.append(systemFont);
    if (selectedFont && !families.includes(selectedFont)) families.unshift(selectedFont);
    for (const family of families) {
      const option = element('option', '', family);
      option.value = family;
      font.append(option);
    }
    font.value = selectedFont;
    font.addEventListener('change', () => {
      model.preferences.noteFont = font.value;
      action('preferences', { noteFont: font.value });
    });
    fontLabel.append(element('span', '', '便签字体'), font);
    general.append(fontLabel);
    if (model.activeHotkey) {
      const shortcut = element('div', 'shortcut-setting');
      shortcut.append(element('span', '', '快捷新建'), element('kbd', '', 'Ctrl + Alt + N'));
      general.append(shortcut);
    }

    const defaults = element('section', 'settings-section');
    defaults.append(element('h2', '', '新便签默认外观'), appearanceControls(model.preferences.appearance, patch => {
      Object.assign(model.preferences.appearance, patch);
      action('preferences', { appearance: patch });
    }));

    const data = element('section', 'settings-section');
    const dataLayout = element('div', 'settings-data');
    const actions = element('div', 'data-actions');
    if (model.canChangeDataDir) {
      const change = button('更改数据目录…', () => action('change-data-dir'));
      change.disabled = model.dataSwitching;
      actions.append(change);
      if (!model.defaultDataDir) {
        const reset = button('使用默认目录', () => action('reset-data-dir'));
        reset.disabled = model.dataSwitching;
        actions.append(reset);
      }
    }
    actions.append(
      button('打开数据目录', () => action('open-data')),
      button('导入旧版数据…', async () => {
        const result = await action('import-old');
        if (result?.message) status.textContent = result.message;
      })
    );
    dataLayout.append(element('p', 'data-path', model.dataDir), actions);
    data.append(element('h2', '', '本地数据'), dataLayout);
    if (model.canChangeDataDir) data.append(element('p', 'supporting', '选择空目录会复制当前便签和回收站。选择已有便签的目录会直接打开。'));
    box.append(general, defaults, data);
    return box;
  }

  function render() {
    listTab.setAttribute('aria-pressed', String(view === 'library'));
    settingsTab.setAttribute('aria-pressed', String(view === 'settings'));
    surface.replaceChildren(view === 'settings' ? renderSettings() : renderList());
  }

  api.watch(update => {
    const hasSearchFocus = document.activeElement?.type === 'search';
    const caret = hasSearchFocus ? document.activeElement.selectionStart : null;
    model = { ...model, ...update };
    if ('startup' in update) {
      const startup = surface.querySelector('input[name="startup"]');
      if (startup) startup.checked = model.startup;
    }
    if (update.dataMessage !== undefined) status.textContent = update.dataMessage;
    if (update.view) view = update.view;
    if (update.view || 'dataDir' in update || view === 'library') {
      render();
      if (hasSearchFocus && view === 'library') {
        const search = surface.querySelector('input[type="search"]');
        search.focus();
        if (caret !== null) search.setSelectionRange(caret, caret);
      }
    }
  });
  document.addEventListener('magtion-error', event => { status.textContent = event.detail; });
  render();
}

async function initialize() {
  const model = await api.ready();
  setTheme(model.theme ?? model.preferences?.theme);
  api.watch(update => {
    const theme = update.theme ?? update.preferences?.theme;
    if (theme !== undefined) setTheme(theme);
  });
  document.body.dataset.kind = model.kind;
  let runCommand = action;
  if (model.kind === 'note') runCommand = noteUi(model);
  else if (model.kind === 'appearance') runCommand = inspectorUi(model);
  else panelUi(model);
  const commands = model.kind === 'panel' ? [newNoteCommand] : noteCommands;
  document.addEventListener('keydown', event => {
    if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing || event.keyCode === 229) return;
    const command = commands.find(({ key, shift }) => key === event.key.toLowerCase() && Boolean(shift) === event.shiftKey);
    if (!command) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat && !document.querySelector('.trash-confirmation[open]')) runCommand(command.name);
  }, true);
  await api.send('ready');
}

initialize().catch(error => {
  console.error(error);
  root.replaceChildren(element('div', 'error', 'MagTion 界面加载失败。'));
  api.send('ready').catch(() => {});
});
