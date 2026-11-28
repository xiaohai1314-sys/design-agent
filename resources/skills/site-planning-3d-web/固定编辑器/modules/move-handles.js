import * as THREE from './vendor/three.module.js';

// Screen-space labels share the scale tool's visual language; movement stays
// constrained to a world-space axis, converted back into each object's parent.
export function installMoveHandles(api,viewport){
 const axes=['x','y','z'],layer=document.createElement('div');layer.className='axis-scale-layer axis-move-layer';layer.hidden=true;viewport.append(layer);
 const lines=axes.map(a=>{const el=document.createElement('div');el.className='scale-axis-line axis-'+a;layer.append(el);return el;});
 const handles=axes.map(a=>{const el=document.createElement('button');el.type='button';el.className='axis-scale-handle axis-move-handle axis-'+a;el.dataset.axis=a;el.textContent=a.toUpperCase();el.title='沿 '+a.toUpperCase()+' 轴移动';el.setAttribute('aria-label',el.title);layer.append(el);return el;});
 const feedback=document.createElement('output');feedback.className='scale-axis-feedback';feedback.hidden=true;layer.append(feedback);
 let drag=null;
 const project=p=>{const v=p.clone().project(api.camera),r=api.renderer.domElement.getBoundingClientRect(),b=viewport.getBoundingClientRect();return new THREE.Vector2((v.x+1)*r.width/2+r.left-b.left,(1-v.y)*r.height/2+r.top-b.top);};
 function selection(){return api.selection().map(id=>api.state().objects.find(d=>d.id===id)).filter(Boolean);}
 function setup(){
  const list=selection();if(!list.length||list.some(d=>d.locked||!d.visible))return null;
  api.root.updateMatrixWorld(true);const box=new THREE.Box3();
  for(const d of list){const m=api.meshes().get(d.id);if(!m)return null;m.geometry.computeBoundingBox();box.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld));}
  const frame=list.length===1?api.meshes().get(list[0].id).matrixWorld:api.root.matrixWorld;
  return{list,center:box.getCenter(new THREE.Vector3()),directions:axes.map((_,i)=>new THREE.Vector3().setComponent(i,1).transformDirection(frame))};
 }
 function finish(cancel=false){
  if(!drag)return;const old=drag;drag=null;feedback.hidden=true;layer.dataset.activeAxis='';
  for(const b of old.base){const m=api.meshes().get(b.id);if(m&&api.state()===old.state){m.position.fromArray(b.p);m.updateMatrixWorld(true);}}
  if(old.el.hasPointerCapture(old.pointer))old.el.releasePointerCapture(old.pointer);api.orbit.enabled=old.orbit;
  if(!cancel&&old.latest&&api.state()===old.state){const result=new Map(old.latest.map(b=>[b.id,b.p]));api.change(()=>{for(const d of api.state().objects)if(result.has(d.id)&&!d.locked)d.p=result.get(d.id);});}
  api.updateSelectionBox();
 }
 handles.forEach((el,i)=>el.onpointerdown=e=>{
  if(e.button!==0||drag)return;const s=setup();if(!s)return api.toast('请选择可见且未锁定的对象');
  e.preventDefault();e.stopPropagation();const r=api.renderer.domElement.getBoundingClientRect(),unit=2*api.camera.position.distanceTo(s.center)*Math.tan(THREE.MathUtils.degToRad(api.camera.fov/2))/r.height;
  const vector=project(s.center.clone().addScaledVector(s.directions[i],unit*82)).sub(project(s.center));
  if(vector.length()<8)return api.toast('该轴接近视线方向，请稍微旋转视角');
  drag={el,pointer:e.pointerId,axis:axes[i],direction:s.directions[i],vector,unit,start:new THREE.Vector2(e.clientX,e.clientY),base:s.list.map(d=>({id:d.id,p:[...d.p]})),state:api.state(),key:api.selection().join('|'),orbit:api.orbit.enabled,latest:null};
  el.setPointerCapture(e.pointerId);api.orbit.enabled=false;layer.dataset.activeAxis=axes[i];feedback.hidden=false;feedback.textContent=axes[i].toUpperCase()+' 轴 · 0.00 m';
 });
 window.addEventListener('pointermove',e=>{
  if(!drag||drag.pointer!==e.pointerId)return;e.preventDefault();
  if(api.mode()!=='translate'||api.state()!==drag.state||api.selection().join('|')!==drag.key){finish(true);return;}
  const delta=new THREE.Vector2(e.clientX,e.clientY).sub(drag.start);let distance=delta.dot(drag.vector)/drag.vector.lengthSq()*drag.unit*82;
  if(document.getElementById('snap')?.checked)distance=Math.round(distance);
  drag.latest=drag.base.map(b=>{const m=api.meshes().get(b.id),p=m.parent.localToWorld(new THREE.Vector3().fromArray(b.p)).addScaledVector(drag.direction,distance);m.parent.worldToLocal(p);m.position.copy(p);m.updateMatrixWorld(true);return{id:b.id,p:p.toArray()};});
  feedback.textContent=drag.axis.toUpperCase()+' 轴 · '+distance.toFixed(2)+' m';api.updateSelectionBox();
 });
 window.addEventListener('pointerup',e=>{if(drag?.pointer===e.pointerId)finish();});
 window.addEventListener('pointercancel',e=>{if(drag?.pointer===e.pointerId)finish(true);});
 window.addEventListener('keydown',e=>{if(drag&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();finish(true);}},true);
 window.addEventListener('blur',()=>finish(true));
 function render(){
  if(drag&&(api.mode()!=='translate'||api.state()!==drag.state||api.selection().join('|')!==drag.key))finish(true);
  const s=api.mode()==='translate'?setup():null;layer.hidden=!s;
  if(s){const origin=project(s.center),rect=api.renderer.domElement.getBoundingClientRect(),unit=2*api.camera.position.distanceTo(s.center)*Math.tan(THREE.MathUtils.degToRad(api.camera.fov/2))/rect.height;
   axes.forEach((a,i)=>{const p=project(s.center.clone().addScaledVector(s.directions[i],unit*82)),v=p.clone().sub(origin);lines[i].style.cssText='left:'+origin.x+'px;top:'+origin.y+'px;width:'+v.length()+'px;transform:rotate('+Math.atan2(v.y,v.x)+'rad)';handles[i].style.left=p.x+'px';handles[i].style.top=p.y+'px';handles[i].style.cursor='move';});
  }requestAnimationFrame(render);
 }render();
}
