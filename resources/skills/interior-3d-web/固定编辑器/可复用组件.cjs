// Data factories only. The frozen editor owns geometry and interactions.
const styles=['ref_warm','ref_bauhaus','ref_italian','minimal','scandi','wabi','oriental','cream'];
const sizes={sofa:[2.7,.86,1.04],lounge:[.88,.92,.85],roundTable:[1.4,.4,.92],cabinet:[2.3,.65,.48],bed:[1.7,1.05,2.05],lamp:[.45,.7,.45],rug:[3.5,.018,2.7]};
function furniture({id,name,type,styleId,room,pos,size=sizes[type],rotation=0,color='#d5cbbb',usage,cabinetVariant,bays,shelves}){
 if(!styles.includes(styleId)||!sizes[type])throw Error('未知风格或组件类型');
 if(!/^[a-zA-Z0-9_-]+$/.test(id)||!name||!room||!Array.isArray(pos)||pos.length!==3||!pos.every(Number.isFinite)||!size||size.length!==3||!size.every(n=>Number.isFinite(n)&&n>0)||!Number.isFinite(rotation))throw Error('组件需提供本次户型的唯一 ID、房间、坐标与有效尺寸');
 return {id,name,type,layer:'design',room,pos:[...pos],size:[...size],rotation,visible:true,color,material:{preset:'fabric'},furnitureDetail:{version:'furniture-detail/1.0',styleId,...(usage?{usage}:{}),...(cabinetVariant?{cabinetVariant}:{}),...(bays?{bays}:{}),...(shelves?{shelves}:{})}};
}
function lighting(kelvin=3000){return {ambient:1.4,sun:1.8,indoor:{enabled:false,intensity:.8,kelvin,roomFill:false}};}
// Conservative 2D bounding checks for furniture layout, not a collision solver.
function inspectPlacement(scene,sid){const issues=[],list=scene.schemes[sid]?.objects||[];
 const inside=(p,poly)=>{let yes=false;for(let i=0,j=poly.length-1;i<poly.length;j=i++){const a=poly[i],b=poly[j];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])yes=!yes;}return yes;};
 for(const o of list){if(!o.furnitureDetail||['rug','lamp'].includes(o.type))continue;const r=scene.rooms.find(r=>r.id===o.room);if(!r){issues.push({id:o.id,kind:'missing-room'});continue;}if(o.quaternion){issues.push({id:o.id,kind:'needs-3d-check'});continue;}
  const c=Math.cos(o.rotation||0),s=Math.sin(o.rotation||0);for(const x of [-1,1])for(const z of [-1,1]){const px=x*o.size[0]/2,pz=z*o.size[2]/2;if(!inside([o.pos[0]+px*c+pz*s,o.pos[2]-px*s+pz*c],r.polygon)){issues.push({id:o.id,kind:'outside-room'});break;}}
 }return [...new Map(issues.map(i=>[i.id+':'+i.kind,i])).values()];}
module.exports={version:'reusable-components/1.0',styles,sizes,furniture,lighting,inspectPlacement};
