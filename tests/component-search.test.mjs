import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { createSearchBox, bindSearchBox } from '../platform/web/components/search-box/index.mjs';
import { createChoiceDropdown, renderTableChoices } from '../platform/web/components/dropdown/index.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(t) {
  const {window} = new JSDOM('<body><main></main></body>', {url:'http://localhost/'});
  t.after(() => window.close());
  const key = (node, key) => node.dispatchEvent(new window.KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}));
  const input = (node, value) => {
    node.value = value;
    node.dispatchEvent(new window.Event('input', {bubbles:true}));
  };
  return {document:window.document, window, key, input};
}

test('search retains scope and item identity, skips disabled options and safely renders titles', t => {
  const {document, key} = setup(t);
  const selected = [];
  const box = createSearchBox({document, fill:true, onSelect:item => selected.push(item),
    getOptions:() => [
      {id:'1', label:'同名', disabled:true},
      {id:'2', label:'同名', description:'B 项目'},
      {id:'3', label:'<img src=x>', description:'A 项目'},
    ]});
  document.body.append(box.element);
  box.input.focus();
  assert.equal(document.querySelectorAll('[role=option]').length,3);
  assert.equal(document.querySelector('img'),null);
  assert.equal(document.querySelector('small').textContent,'B 项目');
  key(box.input,'ArrowDown');
  const id = box.input.getAttribute('aria-activedescendant');
  assert.equal(document.getElementById(id).getAttribute('aria-selected'),'true');
  key(box.input,'Enter');
  assert.equal(box.input.value,'同名');
  assert.equal(selected[0].id,'2');
  assert.equal(document.querySelector('[role=listbox]'),null);
  assert.equal(box.input.getAttribute('aria-expanded'),'false');
  box.input.click();
  key(box.input,'Escape');
  assert.equal(selected.length,1);
  box.dispose();
});

test('slow async answers cannot overwrite newer suggestions, closed panes or a disposed instance', async t => {
  const {document, input} = setup(t);
  const calls = new Map();
  const box = createSearchBox({document, getOptions:(query,{signal}) => new Promise((resolve,reject) =>
    calls.set(query, {signal,resolve,reject}))});
  document.body.append(box.element);
  box.input.focus();
  assert.equal(box.input.getAttribute('aria-busy'),'true');
  input(box.input,'新');
  assert.ok(calls.get('').signal.aborted);
  calls.get('新').resolve([{id:42,label:'新结果'}]);
  await tick();
  calls.get('').resolve([{id:1,label:'旧结果'}]);
  await tick();
  assert.equal(document.querySelector('[role=option]').textContent,'新结果');
  input(box.input,'故障');
  calls.get('故障').reject(new Error('通信失败'));
  await tick();
  assert.match(document.querySelector('[role=status]').textContent,/通信失败/);
  box.input.click();
  calls.get('故障').resolve([]);
  await tick();
  assert.match(document.querySelector('[role=status]').textContent,/没有匹配/);
  input(box.input,'最后');
  box.dispose();
  assert.ok(calls.get('最后').signal.aborted);
  calls.get('最后').resolve([{id:'a',label:'过时'}]);
  await tick();
  assert.equal(document.querySelector('[role=listbox]'),null);
});

test('IME composing neither selects a candidate nor submits; repeated final input is ignored', t => {
  const {window,document,key,input} = setup(t);
  const queries = [], submissions = [];
  const box = createSearchBox({document, getOptions:value=>{queries.push(value);return [];},
    onSubmit:value=>submissions.push(value)});
  document.body.append(box.element);
  box.input.focus();
  box.input.dispatchEvent(new window.Event('compositionstart'));
  input(box.input,'zhong');
  key(box.input,'Enter');
  box.input.value = '中';
  box.input.dispatchEvent(new window.Event('compositionend'));
  input(box.input,'中');
  assert.deepEqual(submissions,[]);
  key(box.input,'Enter');
  assert.deepEqual(submissions,['中']);
  assert.deepEqual(queries,['','中']);
  box.dispose();
});

test('a detached pane cleans up its popup even when a second search is active', async t => {
  const {document} = setup(t);
  const options = {document,getOptions:()=>[{id:'a',label:'A'}]};
  const a = createSearchBox(options), b = createSearchBox(options);
  document.body.append(a.element,b.element);
  a.input.focus();
  b.input.focus();
  assert.equal(a.input.getAttribute('aria-expanded'),'false');
  assert.equal(document.querySelectorAll('[role=listbox]').length,1);
  b.element.remove();
  await tick();
  assert.equal(document.querySelector('[role=listbox]'),null);
  a.dispose(); b.dispose();
});

test('debounce coalesces queries, external result grids stay in place', async t => {
  const {document,input,key} = setup(t);
  const queries = [];
  const a = createSearchBox({document,debounceMs:10,getOptions:value=>{queries.push(value);return [];}});
  document.body.append(a.element);
  a.input.focus();
  input(a.input,'a'); input(a.input,'ab'); input(a.input,'abc');
  await new Promise(resolve=>setTimeout(resolve,35));
  assert.deepEqual(queries,['','abc']);
  a.dispose();
  const b = document.createElement('input'), result = document.createElement('button');
  let selected = 0;
  result.onclick = () => selected++;
  document.body.append(b,result);
  const inline = bindSearchBox({input:b, getResults:()=>[result]});
  key(b,'Enter');
  assert.equal(selected,1);
  key(b,'ArrowDown');
  assert.equal(document.activeElement,result);
  inline.dispose();
});

test('single picker escapes pane clipping, maintains focus and releases an open menu', t => {
  const {document,key} = setup(t);
  const values = [];
  const picker = createChoiceDropdown({document,label:'类别',onChange:value=>values.push(value),
    options:[{label:'一',value:'a'},{label:'二',value:'b',disabled:true},{label:'三',value:'c'}]});
  document.body.append(picker.element);
  const trigger = picker.element.querySelector('button');
  trigger.click();
  const menu = document.querySelector('body > [role=listbox]');
  assert.ok(menu);
  key(document.activeElement,'ArrowDown');
  assert.equal(document.activeElement.textContent,'三');
  document.activeElement.click();
  assert.deepEqual(values,['c']);
  assert.equal(picker.getValue(),'c');
  assert.equal(document.activeElement,trigger);
  picker.setOptions([]);
  picker.open();
  assert.ok(trigger.disabled);
  assert.equal(trigger.getAttribute('aria-expanded'),'false');
  assert.equal(trigger.getAttribute('aria-controls'),null);
  picker.setOptions([{value:'d',label:'四'}]);
  assert.equal(picker.getValue(),'d');
  picker.open();
  picker.dispose();
  assert.equal(menu.isConnected,false);
});

test('table and print selectors retain only available values, without writing a binding', t => {
  const {document} = setup(t);
  const select = document.createElement('select');
  const objects = [{name:'tasks',kind:'table'},{name:'today',kind:'view'}];
  renderTableChoices(select,objects,'today');
  assert.equal(select.value,'today');
  assert.equal(select.querySelectorAll('optgroup').length,2);
  renderTableChoices(select,objects,'missing',{grouped:false});
  assert.equal(select.value,'');
  assert.equal(select.options[2].textContent,'视图 · today');
});
