/** Intrinsic widths with equal deficit sharing; fixed system controls keep size. */
export function allocateDockWidths(width,items,gap=8){
 const available=Math.max(1,width),sizes=Object.fromEntries(items.map(i=>[i.id,Math.min(available,i.preferred)]));
 const minimum=i=>Math.min(available,i.min??i.preferred);
 let active=items.filter(i=>!i.fixed),budget=available-gap*Math.max(0,items.length-1)-items.filter(i=>i.fixed).reduce((n,i)=>n+sizes[i.id],0);
 // Keep system controls intact on their own row when the shared row cannot fit.
 const wrapped=active.reduce((n,i)=>n+minimum(i),0)>budget&&items.some(i=>i.fixed);
 if(wrapped)budget=available-gap*Math.max(0,active.length-1);
 let deficit=active.reduce((n,i)=>n+sizes[i.id],0)-budget;
 while(deficit>.01&&active.length){const share=deficit/active.length;let taken=0;for(const i of active){const cut=Math.min(share,Math.max(0,sizes[i.id]-minimum(i)));sizes[i.id]-=cut;taken+=cut;}if(taken<.01)break;deficit-=taken;active=active.filter(i=>sizes[i.id]>minimum(i)+.01);}
 return{widths:sizes,wrapped};
}
