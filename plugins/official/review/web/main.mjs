import {renderMarkdown} from '/platform/web/study/studyMarkdown.mjs';

export function mount(container, context) {
  const doc = container.ownerDocument;
  const abort = new AbortController();
  const section = doc.createElement('section');
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  const cardArea = doc.createElement('article');
  section.append(status, cardArea);
  container.replaceChildren(section);

  const button = (text, action, operation) => {
    const control = doc.createElement('button');
    control.type = 'button';
    control.textContent = text;
    if (operation) control.dataset.ppOp = operation;
    control.onclick = action;
    return control;
  };
  const error = reason => { if (!abort.signal.aborted) status.textContent = reason.message; };

  async function refresh() {
    const {cards} = await context.call('review.due', {write: false, signal: abort.signal});
    if (abort.signal.aborted) return;
    status.textContent = cards.length ? `待复习 ${cards.length} 张` : '目前没有到期的卡片';
    cardArea.replaceChildren();
    const card = cards[0];
    if (!card) return;
    cardArea.dataset.ppModule = 'cardItem';
    cardArea.dataset.ppKey = card.id;
    const title = doc.createElement('h3');
    title.textContent = card.title;
    cardArea.append(title);
    if (card.hint) {
      const hint = doc.createElement('p');
      hint.textContent = card.hint;
      cardArea.append(hint);
    }
    const reveal = button('查看答案', () => {
      const answer = doc.createElement('div');
      renderMarkdown(card.content_md || '', answer);
      reveal.replaceWith(answer);
      const ratings = doc.createElement('div');
      for (const [index, label] of ['忘记', '困难', '记得', '简单'].entries()) {
        ratings.append(button(label, async () => {
          for (const control of ratings.children) control.disabled = true;
          try {
            await context.call('review.rate', {this: card.id, args: {rating: index + 1}});
          } catch (reason) {
            error(reason);
            for (const control of ratings.children) control.disabled = false;
            return;
          }
          ratings.remove();
          await refresh().catch(error);
        }, 'review.rate'));
      }
      cardArea.append(ratings);
    });
    cardArea.append(reveal);
  }

  section.append(button('刷新到期卡片', () => refresh().catch(error), 'review.due'));
  refresh().catch(error);
  return {dispose: () => abort.abort()};
}
