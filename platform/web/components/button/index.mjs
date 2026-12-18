import {createUiIcon} from '../../icons.mjs';

export function actionButton(doc, {label, icon, run, showLabel = false, className = '', disabled = false}) {
  const button = doc.createElement('button');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.className = ('wb-unified-action pp-action ' + className).trim();
  button.disabled = disabled;
  if (icon) button.append(createUiIcon(doc, icon));
  if (!icon || showLabel) button.append(doc.createTextNode(label));
  if (run) button.addEventListener('click', event => run(button, event));
  return button;
}
