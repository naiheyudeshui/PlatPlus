import { createPluginIcon, createUiIcon } from "../icons.mjs";
import { gridMetrics } from "../layoutGeometry.mjs";
/** Draw the saved BSP ratios without mounting plugins or touching their data. */
export function createLayoutThumbnail(document, tree, labels = {}, icons = {}, viewport) {
  const root = document.createElement('span'); root.className = 'wb-layout-thumbnail'; root.setAttribute('aria-hidden','true');
  const screen = document.createElement('span'); screen.className = 'wb-layout-screen';
  const usable = viewport && Number.isFinite(viewport.width) && Number.isFinite(viewport.height) && viewport.width >= 1 && viewport.height >= 1;
  const metrics = usable ? gridMetrics(viewport.width, viewport.height) : null;
  if (metrics) {
    root.dataset.frame = metrics.orientation;
    // Keep the saved shape, but bound the drawing so an extreme window never
    // collapses into an unusable sliver.
    root.style.setProperty('--wb-ratio', String(Math.min(2.6, Math.max(0.4, viewport.width / viewport.height))));
  }
  const visit = node => {
    const el = document.createElement('span');
    if (!node) { el.className='wb-layout-empty'; return el; }
    if(node.kind==='leaf') { el.className='wb-layout-tile';el.title=node.pluginId ? (labels[node.pluginId]||node.pluginId) : '空白页';if(node.pluginId)el.append(createPluginIcon(document,icons[node.pluginId]||{kind:'builtin',name:'app'})); }
    else { el.className='wb-layout-split';el.style.flexDirection=node.orientation==='vertical'?'row':'column';const first=visit(node.first),second=visit(node.second);first.style.flex=`${node.ratio} 1 0`;second.style.flex=`${1-node.ratio} 1 0`;el.append(first,second); }
    return el;
  };
  screen.append(visit(tree));
  if (!metrics) { root.dataset.frame='unknown';root.style.setProperty('--wb-ratio','1');root.title='原始比例未知 / Original aspect ratio unknown'; }
  if (metrics) {
    const mark = document.createElement('span'); mark.className = 'wb-layout-device';
    mark.append(createUiIcon(document, metrics.orientation === 'portrait' ? 'phone' : 'monitor'));
    screen.append(mark);
  }
  root.append(screen);
  return root;
}
