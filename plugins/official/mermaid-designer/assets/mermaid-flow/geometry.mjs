// SPDX-License-Identifier: GPL-3.0-or-later
// Adapted from THANSHEER/obsidian-mermaid-flow, commit
// 114ce295060846f9478725aaa381122279b2c22a, src/nodeGeometry.ts and textMetrics.ts.
// Changes: remove Obsidian createEl dependency; injected measurement; native ESM.
// Original source and license are distributed alongside this file.
export function estimateNodeSize(node, measure = text => [...text].reduce((n,ch)=>n+(ch.codePointAt(0)>=0x1100?16.4:8.2),0)) {
  if(node.w && node.h)return {w:node.w,h:node.h};
  const lines=(node.label||node.id).split('\n');
  let w=Math.max(80,Math.ceil(Math.max(...lines.map(measure)))+32),h=44+Math.max(0,(lines.length-1)*16);
  switch(node.shape){
    case 'circle': case 'double-circle': w=h=Math.max(w,66);break;
    case 'diamond':w=Math.max(w+28,100);h=Math.max(h,72);break;
    case 'hexagon':w+=40;break;
    case 'parallelogram':case 'parallelogram-alt':case 'trapezoid':case 'trapezoid-alt':w+=46;break;
    case 'asymmetric':w+=26;break;
    case 'cylinder':h+=20;break;
    case 'stadium':w+=16;break;
  }
  return {w,h};
}
