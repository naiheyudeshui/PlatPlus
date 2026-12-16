export function mountFeedbackForm(container, {
  request, state = {}, submitFeedback = payload => request('/api/v2/feedback', payload),
} = {}) {
  const doc = container.ownerDocument;
  const panel = doc.createElement('form');
  panel.className = 'wb-system-panel';
  const heading = doc.createElement('h2');
  heading.textContent = '问题反馈';
  const title = doc.createElement('input');
  title.placeholder = '标题';
  title.setAttribute('aria-label', '反馈标题');
  title.required = true;
  title.maxLength = 200;
  title.value = state.title || '';
  const body = doc.createElement('textarea');
  body.placeholder = '描述问题';
  body.setAttribute('aria-label', '反馈内容');
  body.required = true;
  body.maxLength = 20000;
  body.rows = 5;
  body.value = state.body || '';
  title.addEventListener('input', () => { state.title = title.value; });
  body.addEventListener('input', () => { state.body = body.value; });
  const submit = doc.createElement('button');
  submit.type = 'submit';
  submit.textContent = '提交';
  const status = doc.createElement('div');
  status.setAttribute('role', 'status');
  const sync = () => { submit.disabled = Boolean(state.pending); status.textContent = state.status || ''; };
  sync();
  state.pending?.then(sync);
  panel.addEventListener('submit', event => {
    event.preventDefault();
    if (state.pending) return;
    const values = {title: title.value, body: body.value};
    state.status = '';
    state.pending = submitFeedback({...values, context: state.feedbackContext})
      .then(() => { state.status = '已提交'; }, error => { state.status = error.message; })
      .finally(() => { delete state.pending; sync(); });
    sync();
  });
  panel.append(heading, title, body, submit, status);
  container.append(panel);
  return {dispose() { panel.remove(); }};
}
