// Route appearance edits to independent roof fields without changing object identity.
const fields=new Set(['materialStyle','texture','customColor','customSurface','materialRoughness','color','textureScale','textureRotation']);
export function appearanceData(d){
 if(d.type!=='building'||d.materialCoverage!=='roof')return d;
 return new Proxy(d,{get(o,k){if(fields.has(k))return o.roofAppearance?.[k]??(k==='color'?'#e4e5e3':k==='materialStyle'?'solid':undefined);return o[k];},set(o,k,v){if(fields.has(k)){o.roofAppearance||={};o.roofAppearance[k]=v;}else o[k]=v;return true;},deleteProperty(o,k){if(fields.has(k)){if(o.roofAppearance)delete o.roofAppearance[k];}else delete o[k];return true;}});
}
export function roofData(d){return {...d,...{materialStyle:'solid',color:'#e4e5e3',texture:undefined,customColor:false,textureScale:1,textureRotation:0,materialRoughness:.9},...d.roofAppearance};}
export function selectedSurface(mesh,d){return d?.materialCoverage==='roof'&&Array.isArray(mesh.material)?mesh.material[1]:Array.isArray(mesh.material)?mesh.material[0]:mesh.material;}
const maps=new WeakMap();
export function roofTexture(map){if(!map)return null;if(!maps.has(map)){const t=map.clone();t.channel=1;t.needsUpdate=true;maps.set(map,t);}return maps.get(map);}
