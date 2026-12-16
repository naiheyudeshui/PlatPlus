// SPDX-License-Identifier: GPL-3.0-or-later
import { createFileAssets } from '/platform/web/fileAssets.mjs';

const KEY='plugin.official.mermaid-designer.documents';
const equivalent=(a,b)=>JSON.stringify(a??null)===JSON.stringify(b??null);
export function createMermaidStore(files=createFileAssets()) {
  let available=false;
  const load=async()=>{
    const status=await files.status();available=Boolean(status.initialized||status.ready);
    if(!available)return [];
    const result=await files.getSetting(KEY);
    const value=result.value;
    if(value && (value.schema!=='workbench.mermaid-documents/v1'||!Array.isArray(value.documents)))throw new Error('图表文档格式不兼容');
    return structuredClone(value?.documents||[]);
  };
  return {
    load, get initialized(){return available;},
    async initialize(){await files.initialize();available=true;},
    async remove(document){
      if(!available)throw new Error('请先启用当前资料库的文档存储');
      for(let attempt=0;attempt<3;attempt++){
        const current=await files.getSetting(KEY),value=current.value;
        if(!value||value.schema!=='workbench.mermaid-documents/v1'||!Array.isArray(value.documents))throw new Error('图表文档格式不兼容');
        const found=value.documents.find(d=>d.id===document.id);if(!found)return true;
        if(!equivalent(found,document))throw Object.assign(new Error('此图表已被修改，请重新载入后删除；其他内容未删除'),{code:'document-conflict'});
        try{await files.saveSetting(KEY,{...value,documents:value.documents.filter(d=>d.id!==document.id)},current.revision);return true;}
        catch(error){if(error.status!==409||attempt===2)throw error;}
      }
    },
    async save(document,base=null){
      if(!available)throw new Error('请先启用当前资料库的文档存储');
      if(typeof document?.id!=='string'||!document.id||document.id.length>200||typeof document.title!=='string'||!document.title.trim()||document.title.length>150||typeof document.source!=='string'||document.source.length>100000)throw new Error('图表文档无效或过长');
      const requestId=globalThis.crypto?.randomUUID?.()||`diagram-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      for(let attempt=0;attempt<3;attempt++){
        const current=await files.getSetting(KEY), value=current.value;
        if(value && (value.schema!=='workbench.mermaid-documents/v1'||!Array.isArray(value.documents)))throw new Error('图表文档格式不兼容');
        const documents=structuredClone(value?.documents||[]),found=documents.find(d=>d.id===document.id);
        // A response may be lost after saving. An identical retry is successful.
        if(equivalent(found,document))return structuredClone(found);
        if(!equivalent(found,base))throw Object.assign(new Error('此图表已在其他窗格修改；当前草稿保留，请导出后重新打开'),{code:'document-conflict'});
        if(found)documents.splice(documents.indexOf(found),1,structuredClone(document));else documents.push(structuredClone(document));
        try{
          await files.saveSetting(KEY,{schema:'workbench.mermaid-documents/v1',documents},current.revision,{requestId:requestId+'-'+attempt});
          return structuredClone(document);
        }catch(error){if(error.status!==409||attempt===2)throw error;}
      }
    },
  };
}
