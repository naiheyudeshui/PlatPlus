/** Shared six-dot affordance for moving panes and host tool groups. */
export function appendDragGrip(button) {
  button.classList.add('wb-drag-grip');
  const dots=button.ownerDocument.createElement('span');
  dots.className='wb-drag-grip-dots';
  dots.setAttribute('aria-hidden','true');
  for(let i=0;i<6;i++)dots.append(button.ownerDocument.createElement('i'));
  button.append(dots);
  return dots;
}
