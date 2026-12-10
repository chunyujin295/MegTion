import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import Image from '@tiptap/extension-image';
import { Markdown } from '@tiptap/markdown';

const root = document.getElementById('app');
const api = window.magtion;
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
  controls.append(
    element('div', 'field-caption', '颜色'), swatches,
    range('整体字号', initial.textScale, 80, 160, 5, textScale => changed({ textScale })),
    range('背景不透明度', initial.opacity, 30, 100, 1, opacity => changed({ opacity })),
    toggle('磨砂背景', initial.frosted, frosted => changed({ frosted }), '背景不透明度低于 100% 时生效'),
    toggle('拟物风格', initial.paper, paper => changed({ paper }))
  );
  return controls;
}

function noteUi(model) {
  let note = model.note;
  let visual = model.wallpaper;
  let sourceMode = false;
  let editedSource = false;
  let lastSent = note.body;
  let saveTimer;
  const frame = element('main', 'note-frame');
  const card = element('article', 'note');
  const paper = element('div', 'note-surface');
  const wallpaper = element('div', 'blurry-wallpaper');
  const tint = element('div', 'note-tint');
  const grain = element('div', 'note-grain');
  paper.ariaHidden = 'true';
  paper.append(wallpaper, tint, grain);
  const top = element('header', 'note-bar');
  const grip = button('移动便签', () => {}, { glyph: 'grip-vertical', className: 'icon note-grip', only: true });
  const title = element('input', 'note-title');
  title.value = note.title;
  title.maxLength = 120;
  title.placeholder = '未命名便签';
  title.setAttribute('aria-label', '便签标题');
  title.addEventListener('input', () => {
    note.title = title.value;
    action('title', title.value);
  });
  const fold = button('折叠便签', () => { flush(); action('fold'); }, { glyph: 'minus', className: 'icon', only: true });
  const more = button('便签外观', () => { flush(); action('appearance'); }, { glyph: 'ellipsis', className: 'icon', only: true });
  top.append(grip, title, fold, more);
  const body = element('div', 'note-body');
  const tools = element('div', 'editor-tools');
  const scroller = element('div', 'body-scroll');
  const content = element('div', 'editor-root');
  const source = element('textarea', 'source-editor');
  source.setAttribute('aria-label', 'Markdown 源码');
  source.spellcheck = false;
  source.hidden = true;
  scroller.append(content, source);
  body.append(tools, scroller);
  card.append(paper, top, body);
  for (const edge of ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']) {
    const handle = element('div', 'resize-edge');
    handle.dataset.edge = edge;
    handle.ariaHidden = 'true';
    setDrag(handle, edge);
    card.append(handle);
  }
  setDrag(grip, 'move');
  frame.append(card);
  root.append(frame);

  const extensions = [
    StarterKit.configure({ link: { openOnClick: false }, heading: { levels: [1, 2, 3, 4, 5, 6] } }),
    Markdown, TableKit.configure({ table: { resizable: false } }), TaskList,
    TaskItem.configure({ nested: true, HTMLAttributes: { 'data-type': 'taskItem' } }),
    Image.configure({ allowBase64: true })
  ];
  const editor = new Editor({
    element: content, extensions, content: note.body, contentType: 'markdown',
    editorProps: {
      attributes: { 'aria-label': '便签正文', role: 'textbox', 'aria-multiline': 'true', spellcheck: 'false' },
      handlePaste: (_, event) => {
        const text = event.clipboardData?.getData('text/plain') ?? '';
        if (event.clipboardData?.getData('text/html') || editor.isActive('codeBlock') ||
            !/^(?: {0,3}(?:#{1,6} |[-*+] \[|> |\x60{3}|~{3}|\|))|\*\*[^*\n]+\*\*/m.test(text)) return false;
        return editor.commands.insertContent(text, { contentType: 'markdown' });
      }
    },
    onUpdate: () => scheduleSave(),
    onSelectionUpdate: () => { tools.classList.toggle('in-table', editor.isActive('table')); }
  });
  title.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !note.folded) editor.commands.focus('end');
  });

  function command(name, glyph, run) {
    const control = button(name, () => run(editor.chain().focus()), { glyph, className: 'icon edit-action', only: true });
    control.addEventListener('mousedown', event => event.preventDefault());
    tools.append(control);
    return control;
  }
  command('二级标题', 'heading-2', chain => chain.toggleHeading({ level: 2 }).run());
  const bold = button('粗体', () => editor.chain().focus().toggleBold().run(), { className: 'icon edit-action bold-button', only: true });
  bold.textContent = 'B';
  bold.addEventListener('mousedown', event => event.preventDefault());
  tools.append(bold);
  command('列表', 'list', chain => chain.toggleBulletList().run());
  command('任务清单', 'list-todo', chain => chain.toggleTaskList().run());
  command('代码块', 'square-code', chain => chain.toggleCodeBlock().run());
  command('插入表格', 'table-2', chain => chain.insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run());
  const editTable = button('表格操作', event => {
    event.currentTarget.nextElementSibling.hidden = !event.currentTarget.nextElementSibling.hidden;
  }, { glyph: 'chevron-down', className: 'icon table-trigger edit-action', only: true });
  editTable.addEventListener('mousedown', event => event.preventDefault());
  const tableActions = element('div', 'table-actions');
  tableActions.hidden = true;
  for (const [label, callback] of [
    ['增加一行', () => editor.chain().focus().addRowAfter().run()],
    ['增加一列', () => editor.chain().focus().addColumnAfter().run()],
    ['删除表格', () => editor.chain().focus().deleteTable().run()]
  ]) {
    const option = button(label, () => { tableActions.hidden = true; callback(); });
    option.addEventListener('mousedown', event => event.preventDefault());
    tableActions.append(option);
  }
  tools.append(editTable, tableActions);
  const sourceToggle = button('Markdown 源码', toggleSource, { glyph: 'code-xml', className: 'icon source-toggle', only: true });
  sourceToggle.setAttribute('aria-pressed', 'false');
  tools.append(sourceToggle);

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
    sourceToggle.setAttribute('aria-pressed', String(sourceMode));
    body.classList.toggle('source-mode', sourceMode);
    source.hidden = !sourceMode;
    content.hidden = sourceMode;
    if (sourceMode) {
      source.value = lastSent;
      editedSource = false;
      source.focus();
    } else {
      if (editedSource) editor.commands.setContent(lastSent, { contentType: 'markdown', emitUpdate: false });
      editor.commands.focus('end');
    }
  }

  function style() {
    const current = note.appearance;
    const channels = current.color.match(/[\da-f]{2}/gi).map(channel => parseInt(channel, 16));
    const alpha = current.opacity / 100;
    const brightness = (channels[0] * .21 + channels[1] * .72 + channels[2] * .07) * alpha + (1 - alpha) * 42;
    card.style.setProperty('--note-tint', 'rgb(' + channels.join(' ') + ' / ' + alpha + ')');
    card.style.setProperty('--note-ink', brightness < 116 ? '#fffdf4' : '#243029');
    card.style.setProperty('--text-scale', String(current.textScale / 100));
    card.classList.toggle('paper', current.paper);
    card.classList.toggle('frosted', current.frosted && current.opacity < 100);
    card.classList.toggle('folded', note.folded);
    body.hidden = note.folded;
    const label = note.folded ? '展开便签' : '折叠便签';
    if (fold.title !== label) fold.replaceChildren(icon(note.folded ? 'chevron-down' : 'minus'));
    fold.setAttribute('aria-label', label);
    fold.setAttribute('aria-expanded', String(!note.folded));
    fold.title = label;
    if (visual && current.frosted && current.opacity < 100) {
      wallpaper.style.backgroundImage = 'url("' + visual.url + '")';
      wallpaper.style.backgroundSize = visual.width + 'px ' + visual.height + 'px';
      wallpaper.style.backgroundPosition = visual.x - 7 + 'px ' + (visual.y - 13) + 'px';
    } else wallpaper.style.backgroundImage = '';
  }

  api.watch(update => {
    if (update.note) note = { ...note, folded: update.note.folded };
    if (update.appearance) note.appearance = update.appearance;
    if ('wallpaper' in update) visual = update.wallpaper;
    if (update.focusTitle) { title.focus(); title.select(); }
    style();
  });
  style();
}

function setDrag(handle, edge) {
  let pointer;
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || pointer !== undefined) return;
    pointer = event.pointerId;
    handle.setPointerCapture(pointer);
    api.drag('start', { edge });
    event.preventDefault();
  });
  for (const eventName of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    handle.addEventListener(eventName, event => {
      if (event.pointerId !== pointer) return;
      pointer = undefined;
      api.drag('end');
    });
  }
}

function inspectorUi(model) {
  const frame = element('main', 'inspector');
  frame.append(windowHeader('便签外观', true));
  const options = element('div', 'inspector-content');
  options.append(appearanceControls(model.note.appearance, patch => action('style', patch)));
  const footer = element('div', 'inspector-actions');
  footer.append(
    button('导出 Markdown…', () => action('export'), { glyph: 'file-down' }),
    button('从桌面隐藏', () => action('hide'), { glyph: 'eye-off' }),
    button('移到回收站', () => action('trash'), { glyph: 'trash-2' })
  );
  options.append(footer);
  frame.append(options);
  root.append(frame);
}

function windowHeader(label, small = false) {
  const titlebar = element('header', 'window-header' + (small ? ' small-header' : ''));
  if (!small) titlebar.append(element('span', 'mark'));
  titlebar.append(element('strong', '', label));
  titlebar.append(button('关闭', () => action('close'), { glyph: 'x', className: 'icon window-close', only: true }));
  return titlebar;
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
    search.append(filter);
    header.append(search, button('导入', () => action('import'), { glyph: 'file-up' }),
      button('新建', () => action('new'), { glyph: 'plus', className: 'primary' }));
    const list = element('ul', 'note-list');
    const footer = element('div', 'library-actions');
    const allowed = () => model.library.filter(note => note.archived === inTrash &&
      (note.title + '\n' + note.preview).toLocaleLowerCase().includes(term.toLocaleLowerCase()));
    function refreshList() {
      const matches = allowed();
      if (!matches.some(note => note.id === selected)) selected = matches[0]?.id;
      list.replaceChildren();
      for (const note of matches) {
        const row = element('li');
        const item = button(note.title, () => { selected = note.id; markRows(); }, { only: true, className: 'library-row' });
        item.dataset.id = note.id;
        const chip = element('span', 'list-color');
        chip.style.backgroundColor = note.color;
        const copy = element('span', 'list-copy');
        const snippet = note.preview.split(/\r?\n/).find(line => line.trim())?.trim()
          .replace(/^[#>\s]+|^[-*+] \[[ xX]\]\s+|\*\*/g, '') ?? '';
        copy.append(element('strong', '', note.title),
          element('span', 'list-preview', snippet.slice(0, 150) || '空白便签'));
        const state = inTrash ? '' : note.hidden ? '已隐藏' : note.folded ? '已折叠' : '桌面便签';
        item.append(chip, copy, element('span', 'list-state', state));
        item.addEventListener('dblclick', () => { if (!inTrash) action('locate', { id: note.id }); });
        row.append(item);
        list.append(row);
      }
      if (!matches.length) list.append(element('li', 'empty', term ? '没有匹配的便签' : inTrash ? '回收站为空' : '还没有便签'));
      markRows();
    }
    function markRows() {
      for (const row of list.querySelectorAll('.library-row'))
        row.setAttribute('aria-pressed', String(row.dataset.id === selected));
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
    workspace.append(tabs, header, list, footer);
    refreshList();
    return workspace;
  }

  function renderSettings() {
    const box = element('div', 'settings-view');
    box.append(element('h2', '', '通用'));
    if (model.startupAvailable) box.append(toggle('随 Windows 启动', model.startup, checked => action('startup', checked)));
    box.append(toggle('拖动时吸附到网格', model.preferences.snap, checked => {
      model.preferences.snap = checked; action('preferences', { snap: checked });
    }));
    if (model.activeHotkey) box.append(element('p', 'supporting', '快捷新建  Ctrl + Alt + N'));
    box.append(element('h2', '', '新便签默认外观'));
    box.append(appearanceControls(model.preferences.appearance, patch => {
      Object.assign(model.preferences.appearance, patch);
      action('preferences', { appearance: patch });
    }));
    box.append(element('h2', '', '本地数据'), element('p', 'data-path', model.dataDir));
    const actions = element('div', 'data-actions');
    actions.append(
      button('打开数据目录', () => action('open-data')),
      button('导入旧版数据…', async () => {
        const result = await action('import-old');
        if (result?.message) status.textContent = result.message;
      })
    );
    box.append(actions);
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
    if (update.view) view = update.view;
    if (update.view || view === 'library') {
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
  document.body.dataset.kind = model.kind;
  if (model.kind === 'note') noteUi(model);
  else if (model.kind === 'appearance') inspectorUi(model);
  else panelUi(model);
  await api.send('ready');
}

initialize().catch(error => {
  console.error(error);
  root.replaceChildren(element('div', 'error', 'MagTion 界面加载失败。'));
  api.send('ready').catch(() => {});
});
