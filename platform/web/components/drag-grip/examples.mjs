import {appendDragGrip} from '../dragGrip.mjs';

export function mount(root, {doc, props, emit, signal}) {
  const track = doc.createElement('div');
  track.style.cssText = 'position:relative;height:40px;margin:0 20px';
  const line = doc.createElement('div');
  line.style.cssText = 'position:absolute;inset:18px 0;border-radius:4px;background:var(--border)';
  const grip = doc.createElement('button');
  grip.type = 'button';
  grip.setAttribute('role', 'slider');
  grip.setAttribute('aria-label', '拖动位置');
  grip.style.cssText = 'position:absolute;top:0;width:40px;height:40px;transform:translateX(-50%)';
  appendDragGrip(grip);
  const note = doc.createElement('p');
  track.append(line, grip);
  root.append(track, note);
  let position, drag;
  function paint(next) {
    position = Math.max(0, Math.min(100, Math.round(next)));
    grip.style.left = position + '%';
    grip.setAttribute('aria-valuenow', String(position));
    note.textContent = '当前位置 ' + position + '% · 可拖动或按左右方向键';
  }
  paint(props.position);
  grip.addEventListener('pointerdown', event => {
    if (drag || event.button !== 0) return;
    drag = {id: event.pointerId, x: event.clientX, start: position};
    grip.setPointerCapture(drag.id);
  }, {signal});
  grip.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.id) return;
    const width = track.getBoundingClientRect().width;
    if (width) paint(drag.start + 100 * (event.clientX - drag.x) / width);
  }, {signal});
  function finish(commit) {
    const {id, start} = drag;
    drag = null;
    if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id);
    if (!commit) paint(start);
    else if (position !== start) emit('change', position);
  }
  grip.addEventListener('pointerup', event => {
    if (event.pointerId === drag?.id) finish(true);
  }, {signal});
  grip.addEventListener('lostpointercapture', event => {
    if (event.pointerId === drag?.id) finish(false);
  }, {signal});
  grip.addEventListener('keydown', event => {
    if (drag) {
      if (event.key === 'Escape') finish(false);
      return;
    }
    const next = {ArrowLeft: position - 1, ArrowRight: position + 1, Home: 0, End: 100}[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const previous = position;
    paint(next);
    if (previous !== position) emit('change', position);
  }, {signal});
  return {dispose() { if (drag) finish(false); }};
}
