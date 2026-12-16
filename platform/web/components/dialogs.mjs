/** Shared themed confirmation. Escape, cancellation and disposal never approve. */
export function confirmWorkbenchAction({ document: doc = globalThis.document, owner, title, message, confirmLabel = "删除", cancelLabel = "取消", danger = true, signal } = {}) {
  if (signal?.aborted || (owner && !owner.isConnected)) return Promise.resolve(false);
  const make = (tag, text) => { const node = doc.createElement(tag); if (text) node.textContent = text; return node; };
  const dialog = make("dialog"), form = make("form"), actions = make("footer");
  dialog.className = "wb-confirm-dialog";
  const heading = make("h3", title), body = make("p", message);
  const id = `wb-confirm-${++confirmSequence}`;
  heading.id = `${id}-title`; body.id = `${id}-body`;
  dialog.setAttribute("aria-labelledby", heading.id); dialog.setAttribute("aria-describedby", body.id);
  form.method = "dialog";
  const cancel = make("button", cancelLabel), confirm = make("button", confirmLabel);
  cancel.type = confirm.type = "button";
  confirm.className = danger ? "danger" : "primary";
  cancel.dataset.dialogAction = "cancel"; confirm.dataset.dialogAction = "confirm";
  actions.append(cancel, confirm); form.append(heading, body, actions); dialog.append(form);
  const previousFocus = doc.activeElement;
  doc.body.append(dialog);
  return new Promise(resolve => {
    let finished = false, observer;
    const finish = accepted => {
      if (finished) return;
      finished = true; signal?.removeEventListener("abort", abort); observer?.disconnect();
      dialog.remove();
      if (previousFocus?.isConnected) previousFocus.focus?.({ preventScroll: true });
      resolve(accepted);
    };
    const close = accepted => {
      dialog.returnValue = accepted ? "confirm" : "cancel";
      if (typeof dialog.close === "function") dialog.close(dialog.returnValue);
      finish(accepted);
    };
    const abort = () => close(false);
    cancel.addEventListener("click", () => close(false));
    confirm.addEventListener("click", () => close(true));
    dialog.addEventListener("cancel", event => { event.preventDefault(); close(false); });
    dialog.addEventListener("close", () => finish(dialog.returnValue === "confirm"));
    form.addEventListener("submit", event => { event.preventDefault(); close(false); });
    signal?.addEventListener("abort", abort, { once: true });
    if (owner && doc.defaultView?.MutationObserver) {
      observer = new doc.defaultView.MutationObserver(() => { if (!owner.isConnected) close(false); });
      observer.observe(doc.body, { childList: true, subtree: true });
    }
    if (typeof dialog.showModal === "function") dialog.showModal(); else dialog.setAttribute("open", "");
    cancel.focus();
  });
}
let confirmSequence = 0;
