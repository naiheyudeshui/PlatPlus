// SPDX-License-Identifier: GPL-3.0-or-later
// Local, illustrative SVGs. Actual diagram rendering remains in mermaidRenderer.
const NS = 'http://www.w3.org/2000/svg';
function illustration(document, box) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', box);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const add = (tag, attributes) => {
    const node = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    svg.append(node);
    return node;
  };
  return {svg, add};
}

export function createMermaidShapeIcon(document, shape) {
  const {svg, add} = illustration(document, '0 0 40 30');
  svg.classList.add('wb-mermaid-shape-icon');
  const paths = {
    diamond: 'M20 2 38 15 20 28 2 15Z',
    hexagon: 'M10 3H30L38 15 30 27H10L2 15Z',
    cylinder: 'M3 7C3 0 37 0 37 7V23C37 30 3 30 3 23ZM3 7C3 14 37 14 37 7',
    subroutine: 'M3 3H37V27H3ZM9 3V27M31 3V27',
  };
  if (paths[shape]) add('path', {d: paths[shape]});
  else if (['circle', 'double-circle'].includes(shape)) {
    add('circle', {cx: 20, cy: 15, r: 12});
    if (shape === 'double-circle') add('circle', {cx: 20, cy: 15, r: 8});
  } else add('rect', {x: 3, y: 3, width: 34, height: 24, rx: shape === 'stadium' ? 12 : shape === 'round' ? 6 : 0});
  return svg;
}

export function createDiagramThumbnail(document, kind) {
  const {svg, add} = illustration(document, '0 0 180 86');
  svg.classList.add('wb-mermaid-template-image');
  const line = d => add('path', {d});
  const box = (x, y, w = 38, h = 20, rx = 5) => add('rect', {x, y, width: w, height: h, rx, fill: 'var(--md-thumbnail-fill, transparent)'});
  if (kind === 'flowchart') {
    line('M48 43H70M110 43H132M90 59V75H151V54');
    box(10, 32); add('path', {d: 'M90 22 112 43 90 64 68 43Z', fill: 'var(--md-thumbnail-fill, transparent)'}); box(132, 32);
    line('m64 39 6 4-6 4m62-8 6 4-6 4');
  } else if (kind === 'state') {
    add('circle', {cx: 14, cy: 43, r: 5, fill: 'currentColor'});
    line('M19 43H37M75 43H104M142 43H160M56 30V15H123V30'); box(37, 32); box(104, 32);
    add('circle', {cx: 165, cy: 43, r: 6});
    line('m98 39 6 4-6 4');
  } else if (kind === 'sequence') {
    box(15, 5, 44); box(121, 5, 44);
    add('path', {d: 'M37 26V80M143 26V80', 'stroke-dasharray': '3 4', opacity: '.5'});
    line('M37 44H143m-7-4 7 4-7 4'); add('path', {d: 'M143 67H37m7-4-7 4 7 4', 'stroke-dasharray': '4 3'});
  } else if (kind === 'mindmap') {
    line('M70 43H95V17H119M95 43H119M95 43V69H119'); box(10, 31, 60, 24, 12);
    for (const y of [7, 33, 59]) box(119, y, 50, 20);
  } else if (kind === 'class' || kind === 'er') {
    box(15, 12, 57, 62); box(109, 12, 57, 62); line('M15 31H72M109 31H166M72 43H109');
    line(kind === 'er' ? 'M76 37V49M101 43 109 36M101 43 109 50' : 'M72 43 81 37V49Z');
    for (const x of [25, 119]) line(`M${x} 43h28M${x} 54h21M${x} 64h26`);
  } else if (kind === 'gantt') {
    add('path', {d: 'M15 10V75H170M55 10V75M95 10V75M135 10V75', opacity: '.3'});
    box(20, 17, 63, 12, 3); box(65, 37, 66, 12, 3); box(115, 57, 50, 12, 3);
  } else {
    add('circle', {cx: 70, cy: 43, r: 32, opacity: '.4'});
    add('path', {d: 'M70 11V43H102A32 32 0 0 0 70 11Z', fill: 'currentColor', opacity: '.6'});
    line('M70 43 47 66M124 23h36M124 43h29M124 63h34');
  }
  return svg;
}
