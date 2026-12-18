import {createMermaidStore} from '../mermaidStore.mjs';
import {actionButton} from '../button/index.mjs';

function memoryFiles() {
  let value = null, revision = 0;
  return {
    status: async () => ({ready: true}),
    getSetting: async () => ({value: structuredClone(value), revision}),
    async saveSetting(key, next, expected) {
      if (revision !== expected) throw Object.assign(new Error('版本冲突'), {status: 409});
      value = structuredClone(next);
      revision++;
    }
  };
}

export function mount(root, {doc, emit, signal}) {
  const store = createMermaidStore(memoryFiles());
  const ready = store.load();
  let saved = null;
  const source = doc.createElement('textarea');
  source.rows = 3;
  source.setAttribute('aria-label', '图表源码');
  source.value = 'graph LR\nA[草稿] --> B[发布]';
  const note = doc.createElement('p');
  note.setAttribute('role', 'status');
  note.textContent = '仅保存在本次示例中。重置后清空。';
  const bar = doc.createElement('div');
  bar.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap';
  function action(label, name, run) {
    return actionButton(doc, {label, async run() {
      try {
        await ready;
        const message = await run();
        if (signal.aborted) return;
        note.textContent = message;
        emit(name, message);
      } catch (error) {
        if (signal.aborted) return;
        note.textContent = error.message;
        emit('error', error.message);
      }
    }});
  }
  const remove = action('删除副本', 'remove', async () => {
    await store.remove(saved);
    saved = null;
    remove.disabled = true;
    return '已删除内存副本，草稿保留。';
  });
  remove.disabled = true;
  bar.append(action('保存副本', 'save', async () => {
    saved = await store.save({id: 'draft', title: '发布流程', source: source.value}, saved);
    remove.disabled = false;
    return '已保存。试着改写源码，再点“重新读取”。';
  }), action('重新读取', 'load', async () => {
    [saved = null] = await store.load();
    if (!saved) return '还没有保存的副本。';
    source.value = saved.source;
    return '已恢复上次保存的源码。';
  }), remove);
  root.append(source, bar, note);
  return {dispose() { saved = null; }};
}
