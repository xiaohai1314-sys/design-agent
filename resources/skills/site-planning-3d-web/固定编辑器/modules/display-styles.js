import * as THREE from './vendor/three.module.js';
export const STYLE_IDS=['fresh','white','line','gray','transparent','wireframe'];
export const STYLE_NAMES={fresh:'材质模型',white:'实体白模',line:'消隐线稿',gray:'灰模研究',transparent:'透明体块',wireframe:'线框模型'};
export function styleSelection(s){
 const config=window.SITE_STYLE_SELECTION,p=s?.presentation||{};
 const list=config?.enabledStyles||p.enabledStyles||STYLE_IDS;
 const enabled=[...new Set(list.filter(id=>STYLE_IDS.includes(id)))];if(!enabled.length)enabled.push('fresh');
 const initial=enabled.includes(config?.defaultStyle||p.defaultStyle)?config?.defaultStyle||p.defaultStyle:enabled[0];
 return{enabled,initial,preset:enabled.includes(p.preset)?p.preset:initial};
}
const originals=new WeakMap();
const keys=['map','envMap','roughness','metalness','opacity','transparent','depthWrite','colorWrite','side'];
export function restoreDisplay(meshes){for(const mesh of meshes.values())mesh.traverse(o=>{if(!o.isMesh)return;for(const m of Array.isArray(o.material)?o.material:[o.material]){const saved=originals.get(m);if(saved){m.color.copy(saved.color);for(const k of keys)m[k]=saved[k];m.needsUpdate=true;originals.delete(m);}}});}
export function applyDisplay(meshes,preset){
 if(preset==='fresh')return;
 for(const mesh of meshes.values())mesh.traverse(o=>{
  if(o.isMesh){for(const m of Array.isArray(o.material)?o.material:[o.material]){originals.set(m,{color:m.color.clone(),...Object.fromEntries(keys.map(k=>[k,m[k]]))});
   if(['white','line','gray','wireframe'].includes(preset)){m.map=null;m.envMap=null;m.metalness=0;m.roughness=.95;m.transparent=false;m.opacity=1;m.depthWrite=true;m.color.set(preset==='gray'?'#a8adb3':'#f4f5f5');}
   if(preset==='transparent'){m.transparent=true;m.opacity=.32;m.depthWrite=false;m.side=THREE.DoubleSide;}
   if(preset==='wireframe'){m.colorWrite=false;m.depthWrite=false;}
   m.needsUpdate=true;
  }}
  if(o.name==='outline'){o.visible=['line','wireframe','transparent'].includes(preset);o.material.color.set('#445361');o.material.opacity=preset==='transparent'?.65:.85;o.material.depthTest=preset!=='wireframe';}
 });
}
