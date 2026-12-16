import { createUiIcon } from '../icons.mjs';
import { bindTouchDrag } from '../touchDrag.mjs?v=20261102-touch-owner1';

const preferenceKey = 'platplus.system-tools:hidden';
const english = {help: 'Help', language: 'Language', theme: 'Appearance',
  refresh: 'Refresh', delete: 'Close pane', feedback: 'Bug feedback'};

/** Render both entrances from the same tool list and the same pin preference. */
export function createSystemTools({toolbar, activate, beginDrag, layout, onError}) {
  const doc = toolbar.ownerDocument, win = doc.defaultView;
  let tools = [], hidden = new Set(), picker;
  let dockBindings = [], pickerBindings = [];
  const isEnglish = () => doc.documentElement.lang.startsWith('en');
  const name = tool => isEnglish() ? english[tool.command] || tool.label
    : tool.command === 'delete' ? '关闭窗格' : tool.label;
  const read = raw => {
    const value = JSON.parse(raw || '[]');
    if (!Array.isArray(value) || value.some(id => typeof id !== 'string')) throw new Error('Invalid system tool preferences');
    return new Set(value);
  };
  try { hidden = read(win.localStorage.getItem(preferenceKey)); } catch {}

  const sync = () => {
    for (const button of toolbar.children) button.hidden = hidden.has(button.dataset.systemTool);
    toolbar.hidden = !tools.some(tool => !hidden.has(tool.id));
    for (const pin of picker?.querySelectorAll('[data-system-choice]') || []) {
      const pinned = !hidden.has(pin.dataset.systemChoice);
      const label = isEnglish() ? (pinned ? 'Unpin' : 'Pin') : (pinned ? '取消固定' : '固定');
      pin.setAttribute('aria-pressed', String(pinned));
      pin.setAttribute('aria-label', `${label} ${pin.dataset.toolName}`);
      pin.title = `${label} ${pin.dataset.toolName}`;
    }
    layout();
  };
  const buttonFor = (tool, close) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = close ? 'wb-system-picker-launch' : 'wb-system-tool';
    button.dataset.systemTool = tool.id;
    if (tool.panePluginId) button.dataset.layoutSource = tool.panePluginId;
    button.title = name(tool);
    button.setAttribute('aria-label', button.title);
    const icon = doc.createElement('span');
    icon.className = 'wb-system-picker-icon';
    icon.append(createUiIcon(doc, tool.icon || 'toolbox'));
    button.append(icon);
    if (close) {
      const caption = doc.createElement('span');
      caption.className = 'wb-system-picker-caption';
      caption.textContent = button.title;
      button.append(caption);
    }
    button.addEventListener('click', () => {
      close?.();
      Promise.resolve().then(() => activate(tool, button)).catch(onError);
    });
    button.draggable = true;
    if (tool.command === 'theme') {
      button.setAttribute('aria-haspopup', 'menu');
      const paint = () => icon.replaceChildren(createUiIcon(doc, doc.documentElement.dataset.theme === 'dark' ? 'moon' : 'sun'));
      doc.addEventListener('workbench:themechange', paint);
      (close ? pickerBindings : dockBindings).push(() => doc.removeEventListener('workbench:themechange', paint));
      paint();
    }
    const start = event => {
      beginDrag(event, tool, button.title);
      // Keep the native drag source painted while exposing the controls behind the picker.
      if (close) picker?.classList.add('is-dragging');
    };
    button.addEventListener('dragstart', start);
    if (close) button.addEventListener('dragend', () => close({restoreFocus: false}));
    (close ? pickerBindings : dockBindings).push(bindTouchDrag(button, {onStart: start}));
    return button;
  };
  const renderDock = () => {
    for (const release of dockBindings.splice(0)) release();
    toolbar.replaceChildren(...tools.map(tool => buttonFor(tool)));
    sync();
  };
  const closePicker = () => {
    picker = undefined;
    for (const release of pickerBindings.splice(0)) release();
  };
  const restore = event => {
    if (event.key !== preferenceKey) return;
    try { hidden = read(event.newValue); sync(); } catch (error) { onError(error); }
  };
  win.addEventListener('storage', restore);
  doc.addEventListener('workbench:languagechange', renderDock);
  return {
    setTools(next) { tools = next.filter(tool => tool.state === 'available'); renderDock(); },
    open(panel, {title, close}) {
      picker = panel;
      const heading = doc.createElement('strong');
      heading.className = 'wb-system-picker-title';
      heading.textContent = title;
      panel.append(heading);
      for (const tool of tools) {
        const card = doc.createElement('div');
        card.className = 'wb-system-picker-item';
        const pin = doc.createElement('button');
        pin.type = 'button';
        pin.className = 'wb-system-picker-pin';
        pin.dataset.systemChoice = tool.id;
        pin.dataset.toolName = name(tool);
        pin.append(createUiIcon(doc, 'pin'));
        pin.addEventListener('click', () => {
          if (!hidden.delete(tool.id)) hidden.add(tool.id);
          sync();
          try { win.localStorage.setItem(preferenceKey, JSON.stringify([...hidden])); } catch (error) { onError(error); }
        });
        card.append(buttonFor(tool, close), pin);
        panel.append(card);
      }
      sync();
      return closePicker;
    },
    dispose() {
      closePicker();
      for (const release of dockBindings.splice(0)) release();
      win.removeEventListener('storage', restore);
      doc.removeEventListener('workbench:languagechange', renderDock);
    },
  };
}
