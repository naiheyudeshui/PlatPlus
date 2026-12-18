import {createExpandableToolbar} from '../expandableToolbar.mjs';
import {createPlanCardList} from '../planCardList.mjs';
import {bindSearchBox} from '../search-box/index.mjs';
import {actionButton} from '../button/index.mjs';

export function libraryHeader(doc, {title, actions, entries, onFilter, onOpen}) {
  const element = doc.createElement('header');
  element.className = 'study-review-header wb-plan-header-bar wb-plan-sticky-header pp-library-header';
  const heading = doc.createElement('h3');
  heading.textContent = title;
  const tools = doc.createElement('div');
  tools.className = 'wb-plan-header-tools';
  const input = doc.createElement('input');
  input.className = 'study-mindmap-search';
  input.type = 'search';
  input.placeholder = '搜索' + title;
  input.setAttribute('aria-label', input.placeholder);
  const search = bindSearchBox({input, onInput: onFilter,
    getOptions: keyword => entries().filter(row => row.name.toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase()))
      .map(row => ({id: row.id, label: row.name, description: title})),
    onSelect: item => onOpen(item.id)});
  const group = doc.createElement('div');
  group.className = 'wb-unified-action-bar';
  group.append(...actions);
  tools.append(input, group);
  element.append(heading, tools);
  return {element, input, group, dispose: () => search.dispose()};
}

export function libraryCard(doc, {name, selected, buttons, onExpand}) {
  const card = doc.createElement('article');
  card.className = 'metric-card study-plan-card' + (selected ? ' is-selected' : '');
  const choose = doc.createElement('button');
  choose.type = 'button';
  choose.className = 'study-plan-select';
  choose.textContent = name;
  choose.setAttribute('aria-pressed', String(selected));
  card.append(choose);
  const trigger = actionButton(doc, {label: '设置：' + name, icon: 'settings'});
  trigger.dataset.helpAction = 'mindmap-settings';
  const content = doc.createElement('div');
  content.className = 'study-mindmap-card-actions';
  content.append(...buttons);
  const tool = createExpandableToolbar({document: doc, trigger, content, label: name + '操作', anchor: 'end'});
  tool.element.classList.add('study-mindmap-card-toolbar');
  trigger.addEventListener('click', () => onExpand?.(tool));
  card.append(tool.element);
  return {card, tool};
}

export function createLibrary(root, {title, storageKey, actions, onOpen, buttons, onError}) {
  const doc = root.ownerDocument;
  let rows = [], chosen = '', disclosures = [];
  const grid = doc.createElement('div');
  grid.className = 'study-plan-grid';
  const cards = createPlanCardList({container: grid, storageKey, getSelectedId: () => chosen,
    onSelect: id => { chosen = id; }, onActivate: onOpen, onError});
  const header = libraryHeader(doc, {title, actions, entries: () => rows, onFilter: render, onOpen});
  root.replaceChildren(header.element, grid);
  function clear() {
    cards.beforeRender();
    disclosures.splice(0).forEach(tool => tool.dispose());
    grid.replaceChildren();
  }
  function render() {
    clear();
    const query = header.input.value.trim().toLocaleLowerCase();
    for (const row of cards.ordered(rows.filter(row => row.name.toLocaleLowerCase().includes(query)))) {
      const {card, tool} = libraryCard(doc, {name: row.name, selected: chosen === row.id, buttons: buttons(row),
        onExpand: active => disclosures.forEach(other => { if (other !== active) other.setExpanded(false); })});
      disclosures.push(tool);
      grid.append(card);
      cards.bind(card, row.id);
    }
    if (!grid.childNodes.length) grid.textContent = rows.length ? '没有匹配的资料' : '从右上角新建或导入' + title;
  }
  return {update(next, selected) { rows = next; chosen = selected; render(); },
    dispose() { clear(); header.dispose(); cards.dispose(); }};
}
