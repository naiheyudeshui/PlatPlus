import { canonicalTheme, THEME_PRESETS } from "./themeService.mjs?v=20261202-styles";
export const THEME_LIBRARY_KEY = "official.system-theme.library";
export const THEME_LIBRARY_SCHEMA = "workbench.theme-library/v1";
const clone = value => structuredClone(value);
const plain = value => value && typeof value === "object" && !Array.isArray(value) && [Object.prototype,null].includes(Object.getPrototypeOf(value));
const fields = (v,keys) => plain(v) && Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k));
const nameOK = value => typeof value === "string" && value.trim() && value.length<=80 && !/[\u0000-\u001f]/.test(value);
const idOK = value => typeof value === "string" && /^[a-zA-Z0-9._-]{1,100}$/.test(value);
export function assertThemeLibrary(value) {
  if (!fields(value,["schema","defaultId","entries"]) || value.schema!==THEME_LIBRARY_SCHEMA || !Array.isArray(value.entries) || value.entries.length>40) throw Error("Invalid theme library");
  const ids=new Set();
  for(const entry of value.entries){
    if(!fields(entry,["id","name","config"]) || !idOK(entry.id) || ids.has(entry.id) || !nameOK(entry.name)) throw Error("Invalid or duplicate theme entry");
    ids.add(entry.id);const c=entry.config;
    const legacy = c?.version === 3;
    const keys=["version","mode","preset","accent","page","panel","image","blur","overlay","surfaceOpacity",legacy ? "atmosphere" : "style"];
    if(Object.hasOwn(c||{},"palettes")) {
      keys.push("palettes");
      if(!fields(c.palettes,["dark","light"]) || !Object.values(c.palettes).every(p=>fields(p,["page","panel"]) && [p.page,p.panel].every(x=>typeof x==="string" && /^#[0-9a-f]{6}$/i.test(x)))) throw Error("Invalid theme palettes");
    }
    if(!fields(c,Object.hasOwn(c||{},"paletteMode")?[...keys,"paletteMode"]:keys) || (Object.hasOwn(c,"paletteMode") && !["auto","custom"].includes(c.paletteMode)) || ![3,4].includes(c.version) || !["dark","light"].includes(c.mode) || typeof c.preset!=="string" || c.preset.length>40 || !["accent","page","panel"].every(k=>/^#[0-9a-f]{6}$/i.test(c[k])) || !(legacy ? ["none","grid","glow"].includes(c.atmosphere) : ["office","neumorphic"].includes(c.style))) throw Error("Invalid theme configuration");
    for(const[k,min,max]of[["blur",0,40],["overlay",.2,.9],["surfaceOpacity",0,1]])if(typeof c[k]!=="number"||!Number.isFinite(c[k])||c[k]<min||c[k]>max)throw Error("Invalid theme parameter");
    if(c.image!==null && (!fields(c.image,["assetId","width","height","name"]) || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(c.image.assetId) || !["width","height"].every(k=>Number.isInteger(c.image[k])&&c.image[k]>0&&c.image[k]<=100000) || typeof c.image.name!=="string" || c.image.name.length>120))throw Error("Invalid managed wallpaper");
  }
  if(value.defaultId!==null && !ids.has(value.defaultId))throw Error("Unknown default theme");
  if(new TextEncoder().encode(JSON.stringify(value)).length>131072)throw Error("Theme library exceeds size limit");
  return value;
}
export function createThemeLibrary({fileAssets,themeAssets,themeService,document=globalThis.document,onError=()=>{}}){
  let record=null,disposed=false,busy=false,appliedDefault=null,readSequence=0;
  const listeners=new Set(),win=document.defaultView;
  const emit=()=>{for(const fn of listeners)fn(snapshot())};
  const snapshot=()=>record ? clone(record) : null;
  const freshId=()=>"theme-"+Array.from(win.crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
  const read=async()=>{
    const sequence=++readSequence;
    const next=await fileAssets.getSetting(THEME_LIBRARY_KEY);
    if(next.value!==null)assertThemeLibrary(next.value);
    if(!disposed && sequence===readSequence && (!record || next.revision>=record.revision)){record=clone(next);if(record.value)record.value.entries=record.value.entries.map(e=>({...e,config:canonicalTheme(e.config)}));emit()}return snapshot() || next;
  };
  const fallback=()=>canonicalTheme({version:4,preset:"graphite",mode:"dark",style:"office"});
  async function change(edit){
    if(disposed||busy)throw Error("Theme library operation is busy");
    if(!record?.value)throw Error("Create or reload the theme library first");
    busy=true;
    try{const value=clone(record.value);await edit(value);assertThemeLibrary(value);
      const next=await fileAssets.saveSetting(THEME_LIBRARY_KEY,value,record.revision);
      record=clone(next);emit();return snapshot();
    }finally{busy=false}
  }
  const api={
    available:Boolean(fileAssets),snapshot,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},read,
    async initialize(){
      await themeAssets.initialize();const existing=await read();if(existing.value)return snapshot();
      const old=await fileAssets.getSetting("official.system-theme.default");
      const entries=THEME_PRESETS.map(p=>({id:p.id,name:p.zh,config:canonicalTheme({version:4,preset:p.id,mode:"dark",accent:p.accent,style:"office"})}));
      let defaultId="graphite";
      if(old.value){entries.push({id:"legacy-default",name:"原有主题",config:canonicalTheme({...old.value,version:3})});defaultId="legacy-default";}
      const value=assertThemeLibrary({schema:THEME_LIBRARY_SCHEMA,defaultId,entries});
      record=await fileAssets.saveSetting(THEME_LIBRARY_KEY,value,existing.revision);emit();return snapshot();
    },
    async add(config,name,{makeDefault=false}={}){const themeRevision=themeService.snapshot().revision;if(!nameOK(name))throw Error("Enter a theme name (1–80 characters)");const value=await themeAssets.prepare(config);const id=freshId();await change(lib=>{lib.entries.push({id,name:name.trim(),config:value});if(makeDefault)lib.defaultId=id});if(makeDefault && !disposed && themeRevision===themeService.snapshot().revision){themeService.apply(value);appliedDefault=JSON.stringify(record.value.entries.find(e=>e.id===id))}return id;},
    async update(id,config,{makeDefault=false,name}={}){if(name!==undefined&&!nameOK(name))throw Error("Enter a theme name (1–80 characters)");const themeRevision=themeService.snapshot().revision;const value=await themeAssets.prepare(config);return change(lib=>{const e=lib.entries.find(e=>e.id===id);if(!e)throw Error("Theme was removed");e.config=value;if(name!==undefined)e.name=name.trim();if(makeDefault)lib.defaultId=id}).then(result=>{if(makeDefault && !disposed && themeRevision===themeService.snapshot().revision){themeService.apply(value);appliedDefault=JSON.stringify(result.value.entries.find(e=>e.id===id))}return result})},
    rename(id,name){if(!nameOK(name))return Promise.reject(Error("Enter a theme name (1–80 characters)"));return change(lib=>{const e=lib.entries.find(e=>e.id===id);if(!e)throw Error("Theme was removed");e.name=name.trim()})},
    remove(id){return change(lib=>{if(lib.defaultId===id)throw Error("Choose another default before deleting this theme");if(!lib.entries.some(e=>e.id===id))throw Error("Theme was removed");lib.entries=lib.entries.filter(e=>e.id!==id)})},
    async setDefault(id){const themeRevision=themeService.snapshot().revision;const next=await change(lib=>{if(!lib.entries.some(e=>e.id===id))throw Error("Theme was removed");lib.defaultId=id});if(!disposed && themeRevision===themeService.snapshot().revision){themeService.apply(next.value.entries.find(e=>e.id===id).config);appliedDefault=JSON.stringify(next.value.entries.find(e=>e.id===id))}return next;},
    async loadDefault({force=false}={}){
      const revision=themeService.snapshot().revision;
      const next=await read();if(!next.value)return false;
      const entry=next.value.entries.find(e=>e.id===next.value.defaultId),signature=JSON.stringify(entry||null);
      if(disposed || themeService.snapshot().preview || revision!==themeService.snapshot().revision)return true;
      if(force||signature!==appliedDefault){themeService.apply(entry?.config||fallback());appliedDefault=signature}return true;
    },
    async importTheme(file){
      const receipt=await themeAssets.importTheme(file);const value=canonicalTheme(receipt.imported.value);
      const name=receipt.imported.name || file.name.replace(/\.zip$/i,"") || "导入的主题";
      const id="import-"+receipt.imported.key.split(".").at(-1);
      if(!record?.value?.entries.some(e=>e.id===id))await change(lib=>lib.entries.push({id,name:name.slice(0,80),config:value}));
      // The catalog now owns the image reference. Release the transient import
      // setting; a failed cleanup does not undo a successful catalog save.
      try{await fileAssets.saveSetting(receipt.imported.key,null,receipt.imported.revision)}catch(e){onError(e)}
      return id;
    },
    exportUrl(id){if(!record?.value?.entries.some(e=>e.id===id))throw Error("Theme was removed");return fileAssets.bundleExportUrl({scope:"theme",key:THEME_LIBRARY_KEY,id});},
    exportTheme(id){return fileAssets.exportBundle({scope:"theme",key:THEME_LIBRARY_KEY,id})},
    dispose(){disposed=true;listeners.clear()}
  };return api;
}
