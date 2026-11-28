import * as THREE from './vendor/three.module.js';
import {validProfile,bounds} from './geometry.js';

export function faceDescriptor(d,normal,point){
 if(Math.abs(normal.y)>.9)return {kind:'cap',sign:normal.y>0?1:-1,normal:normal.clone()};
 let outer=d.footprint||[[-d.size[0]/2,-d.size[2]/2],[d.size[0]/2,-d.size[2]/2],[d.size[0]/2,d.size[2]/2],[-d.size[0]/2,d.size[2]/2]],rings=[outer,...(d.holes||[])].map(r=>r.map(p=>[...p]));
 // Curved facades are editable as their displayed contour segments.
 if(d.formStyle==='curved')rings=rings.map(r=>{const out=[];for(let i=0;i<r.length;i++){const p=r[i],a=r[(i+r.length-1)%r.length],b=r[(i+1)%r.length];for(let k=0;k<5;k++){const t=k/5;out.push([(1-t)**2*(a[0]+p[0])/2+2*(1-t)*t*p[0]+t*t*(p[0]+b[0])/2,(1-t)**2*(a[1]+p[1])/2+2*(1-t)*t*p[1]+t*t*(p[1]+b[1])/2]);}}return out;});
 let best=Infinity,face;for(let j=0;j<rings.length;j++)for(let i=0;i<rings[j].length;i++){const a=rings[j][i],b=rings[j][(i+1)%rings[j].length],v=new THREE.Vector2(b[0]-a[0],b[1]-a[1]),w=new THREE.Vector2(point.x-a[0],point.z-a[1]),t=THREE.MathUtils.clamp(w.dot(v)/v.lengthSq(),0,1),dist=w.sub(v.clone().multiplyScalar(t)).lengthSq();if(dist<best){best=dist;face={kind:'side',ring:j,index:i,rings,normal:new THREE.Vector3(normal.x,0,normal.z).normalize()};}}
 return face;
}
export function pushFace(d,before,face,distance){
 if(before.solid)return false;
 const output=d;d=JSON.parse(JSON.stringify(before));
 if(face.kind==='cap'){const next=before.size[1]+distance;if(next<.1||next>Math.min(2000,1000/d.s[1]))return false;setExtrusionHeight(d,next);if(face.sign<0){const q=new THREE.Quaternion().setFromEuler(new THREE.Euler(...d.r.map(THREE.MathUtils.degToRad))),shift=new THREE.Vector3(0,-distance*d.s[1],0).applyQuaternion(q);d.p=d.p.map((v,i)=>v+shift.getComponent(i));}Object.assign(output,d);return true;}
 const rings=(before.footprint&&before.formStyle!=='curved'?[before.footprint,...(before.holes||[])]:face.rings).map(r=>r.map(p=>[...p])),r=rings[face.ring],i=face.index,j=(i+1)%r.length,a=r[i],b=r[j],prev=r[(i+r.length-1)%r.length],next=r[(j+1)%r.length],n=[face.normal.x,face.normal.z];
 const shift=p=>[p[0]+n[0]*distance,p[1]+n[1]*distance],cross=(a,b)=>a[0]*b[1]-a[1]*b[0],sub=(a,b)=>[a[0]-b[0],a[1]-b[1]];
 function intersection(a,b,c,d,fallback){const u=sub(b,a),v=sub(d,c),den=cross(u,v);if(Math.abs(den)<1e-8)return fallback;const t=cross(sub(c,a),v)/den;return[a[0]+t*u[0],a[1]+t*u[1]];}
 r[i]=intersection(prev,a,shift(a),shift(b),shift(a));r[j]=intersection(b,next,shift(a),shift(b),shift(b));
 const signed=ring=>ring.reduce((sum,p,i)=>{const q=ring[(i+1)%ring.length];return sum+p[0]*q[1]-q[0]*p[1];},0);
 if(signed(r)*signed(face.rings[face.ring])<=0||!validProfile(rings[0],rings.slice(1)))return false;
 d.footprint=rings[0];d.holes=rings.slice(1);if(d.formStyle==='curved')d.formStyle='square';bounds(d);if(d.size[0]<.1||d.size[2]<.1||d.size[0]>2000||d.size[2]>2000)return false;Object.assign(output,d);return true;
}

// Keep the lower plane fixed in the object's parent frame, including tilted objects.
export function setExtrusionHeight(d,height){
 const next=THREE.MathUtils.clamp(height,.1,Math.min(2000,1000/d.s[1]));
 const rotation=new THREE.Quaternion().setFromEuler(new THREE.Euler(...d.r.map(THREE.MathUtils.degToRad)));
 const shift=new THREE.Vector3(0,(next-d.size[1])*d.s[1]/2,0).applyQuaternion(rotation);
 d.p=d.p.map((v,i)=>v+shift.getComponent(i));d.size[1]=next;d.estimatedHeight=false;
}

export function createDirectEditing(api){
 const {canvas,camera,scene,orbit,gizmo}=api;
 const raycaster=new THREE.Raycaster();let drag=null,roofKey='',hover=null,activeFace=null,activeId=null;
 const roof=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial({color:0x187be7,transparent:true,opacity:.34,toneMapped:false,side:THREE.DoubleSide,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2}));
 roof.matrixAutoUpdate=false;roof.visible=false;roof.renderOrder=3;scene.add(roof);
 const hint=document.createElement('output');hint.className='face-distance-hint';hint.hidden=true;document.querySelector('.viewport').append(hint);
 function cast(event){const r=canvas.getBoundingClientRect();raycaster.setFromCamera(new THREE.Vector2((event.clientX-r.left)/r.width*2-1,-(event.clientY-r.top)/r.height*2+1),camera);return raycaster.intersectObjects(api.meshes().filter(m=>m.visible),false)[0];}
 function stop(e){e.preventDefault();e.stopImmediatePropagation();}
 function sync(){const d=api.data(),mesh=api.target();if(!api.canEdit()||api.mode()!=='pushpull'||activeId&&activeId!==d?.id){activeFace=null;activeId=null;hover=null;}document.getElementById('pull-settings').dataset.face=activeFace&&activeId===d?.id?activeId:'';if(!drag)hint.hidden=true;roof.visible=api.canEdit()&&api.mode()==='pushpull'&&d?.type==='building'&&mesh?.visible&&!!hover;canvas.style.cursor=drag?'grabbing':'';if(!roof.visible)return;const key=mesh.geometry.uuid+hover.normal.toArray()+hover.point.toArray();if(roofKey!==key){roofKey=key;const g=mesh.geometry.index?mesh.geometry.toNonIndexed():mesh.geometry,p=g.attributes.position,n=g.attributes.normal,positions=[],normal=hover.normal,plane=normal.dot(hover.point);for(let i=0;i<p.count;i+=3){const v=new THREE.Vector3().fromBufferAttribute(p,i),fn=new THREE.Vector3().fromBufferAttribute(n,i);if(fn.dot(normal)>.99&&Math.abs(normal.dot(v)-plane)<.03)for(let j=0;j<3;j++)positions.push(p.getX(i+j),p.getY(i+j),p.getZ(i+j));}roof.geometry.dispose();roof.geometry=new THREE.BufferGeometry();roof.geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));if(g!==mesh.geometry)g.dispose();}mesh.updateWorldMatrix(true,false);roof.matrix.copy(mesh.matrixWorld);}
 canvas.addEventListener('pointerdown',e=>{
  if(e.button!==0||e.shiftKey||e.ctrlKey||e.metaKey||drag)return;
  if(!['translate','pushpull'].includes(api.mode()))return;
  if(api.mode()!=='pushpull'&&gizmo.axis)return;
  const hit=cast(e),d=api.data(),mesh=api.target();if(!hit||hit.object!==mesh||!d||d.locked||!mesh.userData.id)return;
  if(api.mode()==='pushpull'&&d.type!=='building')return;
  if(api.mode()==='pushpull'&&!api.canEdit())return;
  if(api.mode()==='pushpull'&&d.solid){api.readout('局部编辑后的建筑，请使用画面工具继续推拉');return;}
  const localPoint=mesh.worldToLocal(hit.point.clone()),face=faceDescriptor(d,hit.face.normal,localPoint);activeFace=face;activeId=d.id;hover={normal:hit.face.normal.clone(),point:localPoint};
  mesh.updateWorldMatrix(true,false);camera.updateMatrixWorld();
  const parentInverse=mesh.parent.matrixWorld.clone().invert();
  const up=(api.mode()==='pushpull'?face.normal.clone():new THREE.Vector3(0,1,0)).applyMatrix3(new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld));
  const rect=canvas.getBoundingClientRect(),a=hit.point.clone().project(camera),b=hit.point.clone().add(up).project(camera);
  const screen=new THREE.Vector2((b.x-a.x)*rect.width/2,-(b.y-a.y)*rect.height/2);
  const normal=new THREE.Vector3(0,1,0).applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(mesh.parent.matrixWorld));
  const plane=new THREE.Plane().setFromNormalAndCoplanarPoint(normal,hit.point);
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,before:JSON.parse(JSON.stringify(d)),face,mesh,screen,plane,parentInverse,start:hit.point.clone(),started:false,mode:api.mode()};
  sync();orbit.enabled=false;canvas.setPointerCapture(e.pointerId);stop(e);
 },true);
 canvas.addEventListener('pointermove',e=>{
  if(!drag){if(api.mode()==='pushpull'){const hit=cast(e);hover=hit?.object===api.target()?{normal:hit.face.normal.clone(),point:hit.object.worldToLocal(hit.point.clone())}:null;sync();canvas.style.cursor=hover?'grab':'crosshair';}return;}
  if(e.pointerId!==drag.id)return;stop(e);
  const delta=new THREE.Vector2(e.clientX-drag.x,e.clientY-drag.y);if(!drag.started&&delta.length()<3)return;
  if(!drag.started){drag.started=true;api.begin();}
  const d=api.data();
  if(drag.mode==='pushpull'){
   const pixels=drag.screen.lengthSq();let amount=pixels>.04?delta.dot(drag.screen)/pixels:-delta.y*.1;if(api.snap())amount=Math.round(amount);
   const previous=JSON.parse(JSON.stringify(d));if(pushFace(d,drag.before,drag.face,amount)){api.updateGeometry();const worldAmount=amount*drag.face.normal.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(drag.mesh.matrixWorld)).length();hint.textContent=worldAmount.toFixed(2)+' m';hint.hidden=false;const rect=canvas.parentElement.getBoundingClientRect();hint.style.left=Math.max(8,Math.min(rect.width-95,e.clientX-rect.left+16))+'px';hint.style.top=Math.max(8,e.clientY-rect.top-30)+'px';api.readout((drag.face.kind==='cap'?(drag.face.sign>0?'顶面':'底面'):'侧面')+'推拉 '+worldAmount.toFixed(2)+' m');}else Object.assign(d,previous);
  }else{
   cast(e);const point=raycaster.ray.intersectPlane(drag.plane,new THREE.Vector3());if(!point)return;
   const shift=point.clone().applyMatrix4(drag.parentInverse).sub(drag.start.clone().applyMatrix4(drag.parentInverse));
   d.p=drag.before.p.map((v,i)=>{const n=v+shift.getComponent(i);return api.snap()&&i!==1?Math.round(n):n;});api.updateTransform();
   api.readout('移动 '+new THREE.Vector3().fromArray(d.p).distanceTo(new THREE.Vector3().fromArray(drag.before.p)).toFixed(2)+' m');
  }
  sync();
 },true);
 function finish(e,cancel=false){if(!drag||e.pointerId!==drag.id)return;stop(e);const current=drag;drag=null;orbit.enabled=true;if(canvas.hasPointerCapture(e.pointerId))canvas.releasePointerCapture(e.pointerId);if(current.started){if(cancel)api.cancel(current.before);else api.commit();}sync();}
 canvas.addEventListener('pointerup',e=>finish(e),true);
 canvas.addEventListener('pointercancel',e=>finish(e,true),true);
 canvas.addEventListener('lostpointercapture',e=>{if(drag)finish(e,true);},true);
 window.addEventListener('keydown',e=>{if(drag&&e.key==='Escape'){const current=drag;drag=null;orbit.enabled=true;if(canvas.hasPointerCapture(current.id))canvas.releasePointerCapture(current.id);if(current.started)api.cancel(current.before);sync();e.preventDefault();e.stopImmediatePropagation();}},true);
 return {sync,roof,pushDistance(value){if(!api.canEdit()||api.mode()!=='pushpull'||!activeFace||activeId!==api.data()?.id)return false;const d=api.data(),mesh=api.target();if(!d||d.type!=='building'||d.locked)return false;const before=JSON.parse(JSON.stringify(d)),face=activeId===d.id&&activeFace?activeFace:{kind:'cap',sign:1,normal:new THREE.Vector3(0,1,0)};const scale=face.normal.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld)).length();if(!pushFace(d,before,face,value/scale)){Object.assign(d,before);return false;}return true;},get dragging(){return !!drag;}};
}
