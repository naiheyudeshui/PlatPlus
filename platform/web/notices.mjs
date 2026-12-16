// One place where the workbench shows what plugins' rules concluded (ADR 0015).
// The server sends notices in the X-PlatPlus-Notices header of a successful call and a
// {detail, code, lock?} body for a failed one; every pane's request goes through the host,
// so every plugin's warnings and locks look the same here.
const LEVEL = { info: '提示', warning: '注意', error: '错误', lock: '已锁定' };
const HOLDER = { user: '用户', agent: '智能体' };

export function createNoticeArea(document, { pluginName = (id) => id, timeout = 9000 } = {}) {
  const area = document.createElement('section');
  area.className = 'pp-notices';
  area.setAttribute('aria-live', 'polite');
  area.setAttribute('aria-label', '插件提示');
  document.body.append(area);

  const holderName = (holder) => holder?.kind === 'pane'
    ? `${pluginName(holder.plugin)}（窗格 ${holder.instance}）` : HOLDER[holder?.kind] || '其他调用方';

  function add(level, title, text, detail) {
    const item = document.createElement('article');
    item.className = 'pp-notice';
    item.dataset.level = level;
    item.setAttribute('role', level === 'error' || level === 'lock' ? 'alert' : 'status');
    const head = document.createElement('strong');
    head.textContent = `${LEVEL[level] || level} · ${title}`;
    const body = document.createElement('p');
    body.textContent = text;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'pp-notice-close';
    close.textContent = '×';
    close.setAttribute('aria-label', '关闭提示');
    close.addEventListener('click', () => item.remove());
    item.append(head, close, body);
    if (detail) {
      const more = document.createElement('small');
      more.textContent = detail;
      item.append(more);
    }
    area.append(item);
    while (area.children.length > 6) area.firstElementChild.remove();
    if (level !== 'lock' && level !== 'error') setTimeout(() => item.remove(), timeout);
    return item;
  }

  return {
    /** Notices of a successful call: [{plugin, level, message, target?}]. */
    show(items) {
      for (const notice of items || []) {
        const where = notice.target?.table ? `${notice.target.table} ${notice.target.key ?? ''}`.trim() : '';
        add(notice.level, pluginName(notice.plugin), notice.message, where && `记录：${where}`);
      }
    },
    /** A call refused because someone else is editing the record. */
    lock(error) {
      const lock = error.lock || {};
      const seconds = lock.secondsLeft != null ? `约 ${lock.secondsLeft} 秒后自动释放，` : '';
      return add('lock', holderName(lock.holder), error.message,
        `对方保存或取消编辑后立即解锁，${seconds}之后可重试。读取和预览不受影响。`);
    },
    error(error, source) { return add('error', source || '操作失败', error.message); },
    dispose() { area.remove(); },
  };
}

/** Notices carried in a response header, or [] when there are none or the header is malformed. */
export function readNotices(response) {
  const value = response.headers.get('X-PlatPlus-Notices');
  if (!value) return [];
  try {
    const items = JSON.parse(value);
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}
