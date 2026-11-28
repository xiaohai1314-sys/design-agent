import * as THREE from './vendor/three.module.js';
import {selectSolidFace,moveSolidFace} from './solid-face.js';
import {extrudePolygonRegion} from './polygon-region.js';
import {roadOutline} from './geometry.js';
import {groundRing,groundPositions,groundObject} from './ground-drawing.js';

// Face-local clipping: remove only the selected rectangle, then stitch a cap
// and four walls. No overlapping box or hidden original face is retained.
const EPS=1e-5;
const vector=a=>new THREE.Vector3().fromArray(a);
function clip(poly,axis,bound,above){
 const out=[];if(!poly.length)return out;
 for(let i=0;i<poly.length;i++){const a=poly[i],b=poly[(i+1)%poly.length],da=(a[axis]-bound)*(above?1:-1),db=(b[axis]-bound)*(above?1:-1);if(da>=-EPS)out.push(a);if((da>EPS&&db<-EPS)||(da<-EPS&&db>EPS)){const t=da/(da-db);out.push(a.map((v,k)=>v+(b[k]-v)*t));}}
 return out;
}
function insideRect(poly,r){for(const [axis,bound,above]of [[0,r[0],true],[0,r[2],false],[1,r[1],true],[1,r[3],false]])poly=clip(poly,axis,bound,above);return poly;}
function polyArea(p){return Math.abs(p.reduce((s,a,i)=>{const b=p[(i+1)%p.length];return s+a[0]*b[1]-a[1]*b[0];},0))/2;}
export function faceFrame(normal,origin){
 const n=normal.clone().normalize(),u=Math.abs(n.y)>.9?new THREE.Vector3(1,0,0):new THREE.Vector3(0,1,0).cross(n).normalize(),v=n.clone().cross(u).normalize();
 return {origin:origin.toArray(),u:u.toArray(),v:v.toArray(),n:n.toArray()};
}
export function storeSolid(d,positions){
 const box=new THREE.Box3();for(let i=0;i<positions.length;i+=3)box.expandByPoint(new THREE.Vector3(...positions.slice(i,i+3)));
 const center=box.getCenter(new THREE.Vector3()),size=box.getSize(new THREE.Vector3()).toArray();
 if(!d.footprint){if(d.path){const profile=roadOutline(d);d.footprint=profile.outer;d.holes=profile.holes;}else d.footprint=[[-d.size[0]/2,-d.size[2]/2],[d.size[0]/2,-d.size[2]/2],[d.size[0]/2,d.size[2]/2],[-d.size[0]/2,d.size[2]/2]];}
 for(const ring of [d.footprint,...(d.holes||[])])for(const p of ring){p[0]-=center.x;p[1]-=center.z;}
 if(d.path)for(const point of d.path){point[0]-=center.x;point[1]-=center.z;}
 const shift=center.clone().multiply(vector(d.s)).applyEuler(new THREE.Euler(...d.r.map(THREE.MathUtils.degToRad)));d.p=d.p.map((v,i)=>v+shift.getComponent(i));
 d.size=size;d.solid={size:[...size],positions:positions.map((v,i)=>v-center.getComponent(i%3))};
}
export function extrudeRegion(geometry,frame,rect,depth){
 if(!Number.isFinite(depth)||Math.abs(depth)<1e-6||Math.abs(depth)>10000)throw Error('无效的局部推拉距离');
 if(rect[2]-rect[0]<.05||rect[3]-rect[1]<.05)throw Error('绘制区域太小');
 const o=vector(frame.origin),u=vector(frame.u),v=vector(frame.v),n=vector(frame.n),toLocal=p=>{const q=p.clone().sub(o);return[q.dot(u),q.dot(v),q.dot(n)];},toWorld=p=>o.clone().addScaledVector(u,p[0]).addScaledVector(v,p[1]).addScaledVector(n,p[2]);
 const g=geometry.index?geometry.toNonIndexed():geometry,p=g.attributes.position,triangles=[];let covered=0,limit=Infinity;
 for(let i=0;i<p.count;i+=3){const world=[0,1,2].map(j=>new THREE.Vector3().fromBufferAttribute(p,i+j)),tri=world.map(toLocal),normal=world[1].clone().sub(world[0]).cross(world[2].clone().sub(world[0])).normalize(),coplanar=tri.every(a=>Math.abs(a[2])<EPS)&&normal.dot(n)>.9999,cut=insideRect(tri,rect);triangles.push({tri,coplanar});if(coplanar)covered+=polyArea(cut);else if(cut.length>=3){const vals=cut.map(a=>a[2]*Math.sign(depth)),max=Math.max(...vals),min=Math.min(...vals);if(max>EPS)limit=Math.min(limit,Math.max(0,min));}}
 if(g!==geometry)g.dispose();
 const expected=(rect[2]-rect[0])*(rect[3]-rect[1]);if(Math.abs(covered-expected)>Math.max(1e-4,expected*1e-5))throw Error('矩形必须完整位于同一个平面内，不能跨越边界或孔洞');
 if(Math.abs(depth)>=limit-.01)throw Error('推拉将穿透或碰到其他表面，请减小距离');
 const result=[];
 function emit(poly){if(poly.length<3)return;for(let i=1;i<poly.length-1;i++){const a=toWorld(poly[0]),b=toWorld(poly[i]),c=toWorld(poly[i+1]);if(b.clone().sub(a).cross(c.clone().sub(a)).lengthSq()<1e-14)continue;result.push(...a.toArray(),...b.toArray(),...c.toArray());}}
 for(const {tri,coplanar}of triangles){if(!coplanar){emit(tri);continue;}let remainder=tri;for(const [axis,bound,above]of [[0,rect[0],true],[0,rect[2],false],[1,rect[1],true],[1,rect[3],false]]){emit(clip(remainder,axis,bound,!above));remainder=clip(remainder,axis,bound,above);}}
 const ring=[[rect[0],rect[1],0],[rect[2],rect[1],0],[rect[2],rect[3],0],[rect[0],rect[3],0]],cap=ring.map(a=>[a[0],a[1],depth]);emit(cap);
 for(let i=0;i<4;i++){const j=(i+1)%4;emit([ring[i],ring[j],cap[j],cap[i]]);}
 if(result.length>270000)throw Error('局部编辑面数已达上限，请保存后简化模型');
 return result;
}

export function installFaceRegion(api){
 const {canvas,camera,scene,orbit}=api,$=id=>document.getElementById(id),ray=new THREE.Raycaster();let phase='',draft=null,drag=null;
 const groundTarget=new THREE.Object3D();groundTarget.updateMatrixWorld();
 const target=()=>draft?.ground?groundTarget:api.target();
 function groundHit(e){cast(e);const point=ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0),0),new THREE.Vector3());return point&&point.length()<10000?{point,ground:true,face:{normal:new THREE.Vector3(0,1,0)}}:null;}
 const tool=document.createElement('button');tool.id='draw-face-region';tool.className='icon';tool.innerHTML='<i data-lucide="rectangle-horizontal"></i><kbd>R</kbd>';tool.title='在对象表面画矩形（R）';tool.setAttribute('aria-label',tool.title);tool.setAttribute('aria-keyshortcuts','r');$('pushpull').after(tool);
 let shape='rectangle';const shapeTools={rectangle:tool};for(const [kind,id,glyph,label,key]of [['circle','draw-face-circle','circle','圆形','C'],['polygon','draw-face-polygon','pentagon','多边形','G']]){const b=document.createElement('button');b.id=id;b.className='icon';b.innerHTML='<i data-lucide="'+glyph+'"></i><kbd>'+key+'</kbd>';b.title='在对象表面画'+label+'（'+key+'）';b.setAttribute('aria-label',b.title);tool.parentElement.insertBefore(b,tool.nextSibling);shapeTools[kind]=b;b.onclick=()=>start(kind);}
 const panel=document.createElement('div');panel.className='section';panel.id='face-region-controls';panel.hidden=true;panel.innerHTML='<div class="section-title">面推拉</div><p id="face-region-status" class="source-note"></p><label class="row-label">推拉距离 / m<input id="region-depth" type="number" step="0.1" min="-500" max="500" value="1"></label><div class="commands"><button id="region-push" class="command primary">应用推拉</button><button id="region-cancel" class="command">取消</button></div>';document.querySelector('.viewport').append(panel);$('region-depth').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('region-push').click();}});
 const outline=new THREE.LineLoop(new THREE.BufferGeometry(),new THREE.LineBasicMaterial({color:0x2878d0,depthTest:false}));outline.name='editor-face-outline';outline.visible=false;outline.renderOrder=10;scene.add(outline);
 const preview=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial({color:0x2878d0,transparent:true,opacity:.18,side:THREE.DoubleSide,depthWrite:false}));preview.name="editor-face-preview";preview.visible=false;scene.add(preview);
 const highlight=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial({color:0x187be7,transparent:true,opacity:.34,toneMapped:false,side:THREE.DoubleSide,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-3}));highlight.name="editor-face-highlight";highlight.visible=false;highlight.renderOrder=8;scene.add(highlight);
 function highlightFace(face){highlight.geometry.dispose();const positions=face.triangles.flatMap(i=>face.positions.slice(i*3,i*3+9));highlight.geometry=new THREE.BufferGeometry();highlight.geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));highlight.matrixAutoUpdate=false;highlight.matrix.copy(target().matrixWorld);highlight.visible=true;panel.dataset.highlighted='true';}
 function pickFace(hit){const point=target().worldToLocal(hit.point.clone()),face=selectSolidFace(target().geometry,hit.face.normal,point);draft={data:api.data(),frame:faceFrame(hit.face.normal,point),rect:[0,0,0,0],face};highlightFace(face);outline.visible=false;panel.hidden=false;status('已选中面 · 拖动或输入距离推拉');}
 const stop=e=>{e.preventDefault();e.stopImmediatePropagation();};
 function cast(e,all=false){const r=canvas.getBoundingClientRect();ray.setFromCamera(new THREE.Vector2((e.clientX-r.left)/r.width*2-1,1-(e.clientY-r.top)/r.height*2),camera);return ray.intersectObjects(all?api.meshes().filter(m=>m.visible):[target()].filter(Boolean),false)[0];}
 function status(s){$('face-region-status').textContent=s;canvas.dataset.faceTool=phase==='draw'?'draw':phase?'push':'';}
 function cancel(){delete panel.dataset.ground;if(api.mode()!=='pushpull')$('pushpull').classList.remove('active');if(drag&&canvas.hasPointerCapture(drag.id))canvas.releasePointerCapture(drag.id);phase='';draft=null;drag=null;orbit.enabled=true;outline.visible=preview.visible=highlight.visible=false;panel.dataset.highlighted='false';panel.hidden=true;Object.values(shapeTools).forEach(t=>t.classList.remove('active'));canvas.style.cursor='';}
 function ready(){if(draft?.ground)return api.state()===draft.project;const d=api.data();return api.canEdit()&&api.selection().length===1&&d&&!d.locked&&target()?.visible&&!!target()?.geometry;}
 function start(kind='rectangle'){cancel();shape=kind;api.setMode('select');phase='draw';shapeTools[kind].classList.add('active');panel.hidden=false;api.tab('edit');status(kind==='polygon'?'逐点点击，点击起点或按 Enter 闭合；Backspace 撤回顶点':kind==='circle'?'在平面上从圆心拖出半径；Esc 取消':'在任意对象平面拖动绘制矩形；Esc 取消');canvas.style.cursor='crosshair';}
 function makeDraft(hit){if(hit.ground){panel.dataset.ground='true';draft={ground:true,project:api.state(),frame:faceFrame(new THREE.Vector3(0,1,0),hit.point),rect:[0,0,0,0],polygon:shape==='polygon'?[[0,0]]:null,plane:new THREE.Plane(new THREE.Vector3(0,1,0),0)};return;}const mesh=target(),point=mesh.worldToLocal(hit.point.clone()),normal=hit.face.normal.clone(),worldNormal=normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld));draft={data:api.data(),frame:faceFrame(normal,point),rect:[0,0,0,0],polygon:shape==='polygon'?[[0,0]]:null,plane:new THREE.Plane().setFromNormalAndCoplanarPoint(worldNormal,hit.point)};}
 function uv(point){const q=point.clone().sub(vector(draft.frame.origin));return[q.dot(vector(draft.frame.u)),q.dot(vector(draft.frame.v))];}
 function circle(point){const [a,b]=uv(point),matrix=new THREE.Matrix3().setFromMatrix4(target().matrixWorld),su=vector(draft.frame.u).applyMatrix3(matrix).length(),sv=vector(draft.frame.v).applyMatrix3(matrix).length(),radius=Math.hypot(a*su,b*sv);draft.polygon=Array.from({length:32},(_,i)=>{const t=i/32*Math.PI*2;return[Math.cos(t)*radius/su,Math.sin(t)*radius/sv];});draft.rect=[-radius/su,-radius/sv,radius/su,radius/sv];return radius;}
 function fillRegion(){if(!draft||draft.face)return;try{const ring=groundRing(draft),f=draft.frame,g=new THREE.ShapeGeometry(new THREE.Shape(ring.map(p=>new THREE.Vector2(...p)))),a=g.attributes.position;for(let i=0;i<a.count;i++){const p=vector(f.origin).addScaledVector(vector(f.u),a.getX(i)).addScaledVector(vector(f.v),a.getY(i));a.setXYZ(i,p.x,p.y,p.z);}highlight.geometry.dispose();highlight.geometry=g;highlight.matrixAutoUpdate=false;highlight.matrix.copy(target().matrixWorld);highlight.visible=true;panel.dataset.highlighted='true';}catch{}}
 function finishPolygon(){if(!draft||draft.polygon?.length<3)return api.toast('至少需要三个顶点');try{positions(.01);phase='push';drawOutline();fillRegion();status('区域已闭合，拖动推拉或输入正负距离');}catch(e){api.toast(e.message);}}
 function projectPoint(e){cast(e);const hit=ray.ray.intersectPlane(draft.plane,new THREE.Vector3());return hit?target().worldToLocal(hit):null;}
 function rectangle(point){const f=draft.frame,q=point.clone().sub(vector(f.origin)),a=q.dot(vector(f.u)),b=q.dot(vector(f.v));return[Math.min(0,a),Math.min(0,b),Math.max(0,a),Math.max(0,b)];}
 function drawOutline(depth=0){if(draft.face)return;const f=draft.frame,m=target(),[a,b,c,d]=draft.rect,pts=(draft.polygon||[[a,b],[c,b],[c,d],[a,d]]).map(([x,y])=>m.localToWorld(vector(f.origin).addScaledVector(vector(f.u),x).addScaledVector(vector(f.v),y).addScaledVector(vector(f.n),depth)));outline.geometry.dispose();outline.geometry=new THREE.BufferGeometry().setFromPoints(pts);outline.visible=true;}
 function scale(){return vector(draft.frame.n).applyMatrix3(new THREE.Matrix3().setFromMatrix4(target().matrixWorld)).length();}
 function positions(depth){if(!Number.isFinite(depth)||Math.abs(depth)<.01||Math.abs(depth)>500)throw Error('推拉距离须为 ±0.01 至 ±500 米');if(draft?.ground){if(!ready())throw Error('工程已改变，请重新绘制');return groundPositions(draft,depth);}if(!draft||api.data()!==draft.data||!ready())throw Error('对象已改变，请重新绘制区域');return draft.face?moveSolidFace(draft.face,depth/scale()):draft.polygon?extrudePolygonRegion(target().geometry,draft.frame,draft.polygon,depth/scale()):extrudeRegion(target().geometry,draft.frame,draft.rect,depth/scale());}
 function showPreview(depth){try{const p=positions(depth);preview.geometry.dispose();preview.geometry=new THREE.BufferGeometry();preview.geometry.setAttribute('position',new THREE.Float32BufferAttribute(p,3));preview.matrixAutoUpdate=false;preview.matrix.copy(target().matrixWorld);preview.visible=true;drawOutline(depth/scale());status('局部推拉 '+depth.toFixed(2)+' m');return true;}catch(e){preview.visible=false;status(e.message);return false;}}
 function commit(depth){let p;try{p=positions(depth);}catch(e){api.toast(e.message);return;}if(draft.ground){
   if(Math.abs(depth)<.1)return api.toast('独立体块高度至少为 0.1 米');
   if(api.state().objects.length>=500)return api.toast('对象数量已达500个上限');
   let object;try{object=groundObject(draft,p,api.root,storeSolid);}catch(e){return api.toast(e.message);}
   object.name='新建体块 '+(api.state().objects.filter(d=>d.source==='网格地面绘制').length+1);
   if(api.change(()=>api.state().objects.push(object))){cancel();api.select(object.id);phase='pick';panel.hidden=false;status('独立体块已生成，点击表面继续推拉');}return;
  }
  const d=api.data();cancel();if(api.change(()=>storeSolid(d,p))){api.toast('面推拉已完成，可继续点击其他面');phase='pick';panel.hidden=false;status('点击任意可见平面继续推拉');}}
 tool.onclick=()=>start('rectangle');$('region-cancel').onclick=cancel;$('region-push').onclick=()=>commit(Number($('region-depth').value));$('region-depth').oninput=()=>{if(draft)showPreview(Number($('region-depth').value));};
 function activatePush(e){if(!ready()){stop(e);api.toast('请选择单个可见且未锁定的对象');return true;}if(draft||api.data()?.solid||api.data()?.type!=='building'){stop(e);api.setMode('select');phase=draft?'push':'pick';panel.hidden=false;api.tab('edit');status('点击需要编辑的面，高亮后拖动推拉');return true;}return false;}
 $('pushpull').addEventListener('click',activatePush,true);
 canvas.addEventListener('pointerdown',e=>{if(!phase||e.button!==0||e.ctrlKey||e.metaKey)return;stop(e);let hit;
  if(phase==='draw'&&!draft){
   hit=cast(e,true);if(!hit)hit=groundHit(e);if(!hit){status('请朝向网格地面绘制；Esc 取消');return;}
   const nextShape=shape;if(!hit.ground)api.select(hit.object.userData.id);
   // Selection synchronization may cancel the previous tool; restore the pending draw.
   shape=nextShape;phase='draw';panel.hidden=false;shapeTools[shape].classList.add('active');canvas.style.cursor='crosshair';
   if(!hit.ground&&!ready()){status('此对象已锁定或不可编辑，请选择其他表面');return;}
  }else{if(!ready())return cancel();hit=draft?.ground?groundHit(e):cast(e);}
  if(!hit)return;if(shape==='polygon'&&phase==='draw'){if(!draft)makeDraft(hit);else{if(Math.abs(draft.plane.distanceToPoint(hit.point))>.001)return api.toast('请在同一个平面上绘制');const p=uv(target().worldToLocal(hit.point.clone())),first=draft.polygon[0],startWorld=target().localToWorld(vector(draft.frame.origin).addScaledVector(vector(draft.frame.u),first[0]).addScaledVector(vector(draft.frame.v),first[1])).project(camera),r=canvas.getBoundingClientRect(),dist=Math.hypot(e.clientX-(r.left+(startWorld.x+1)*r.width/2),e.clientY-(r.top+(1-startWorld.y)*r.height/2));if(dist<10&&draft.polygon.length>=3){finishPolygon();return;}if(draft.polygon.length>=32)return api.toast('多边形最多 32 个顶点');if(Math.hypot(p[0]-draft.polygon.at(-1)[0],p[1]-draft.polygon.at(-1)[1])>.01)draft.polygon.push(p);}drawOutline();status('已绘制 '+draft.polygon.length+' 个顶点 · Enter 闭合');return;}orbit.enabled=false;canvas.setPointerCapture(e.pointerId);
  if(phase==='draw'){makeDraft(hit);drag={id:e.pointerId,kind:'draw'};}
  else{const point=target().worldToLocal(hit.point.clone());let same=false;if(draft&&!draft.face){const q=point.clone().sub(vector(draft.frame.origin)),x=q.dot(vector(draft.frame.u)),y=q.dot(vector(draft.frame.v));let inside=x>=draft.rect[0]&&x<=draft.rect[2]&&y>=draft.rect[1]&&y<=draft.rect[3];if(draft.polygon){inside=false;for(let i=0,j=draft.polygon.length-1;i<draft.polygon.length;j=i++){const a=draft.polygon[i],b=draft.polygon[j];if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])inside=!inside;}}same=Math.abs(q.dot(vector(draft.frame.n)))<.001&&inside;}if(!same){if(draft?.ground){orbit.enabled=true;canvas.releasePointerCapture(e.pointerId);return;}pickFace(hit);}phase='push';const f=draft.frame,rect=canvas.getBoundingClientRect(),center=hit.point.clone(),normal=vector(f.n).applyMatrix3(new THREE.Matrix3().setFromMatrix4(target().matrixWorld)).normalize(),a=center.clone().project(camera),b=center.clone().add(normal).project(camera);drag={id:e.pointerId,kind:'push',x:e.clientX,y:e.clientY,axis:new THREE.Vector2((b.x-a.x)*rect.width/2,-(b.y-a.y)*rect.height/2),depth:0,valid:false};}
 },true);
 canvas.addEventListener('pointermove',e=>{
  if(phase==='pick'&&!drag&&ready()){const hit=cast(e);if(hit){try{const face=selectSolidFace(target().geometry,hit.face.normal,target().worldToLocal(hit.point.clone()));highlightFace(face);}catch{highlight.visible=false;}}else highlight.visible=false;}
  if(!phase||!drag||drag.id!==e.pointerId)return;stop(e);if(drag.kind==='draw'){const p=projectPoint(e);if(p){draft.rect=rectangle(p);if(shape==='circle')circle(p);drawOutline();status((shape==='circle'?'圆形直径 ':'矩形 ')+((draft.rect[2]-draft.rect[0])*vector(draft.frame.u).applyMatrix3(new THREE.Matrix3().setFromMatrix4(target().matrixWorld)).length()).toFixed(2)+' m × '+((draft.rect[3]-draft.rect[1])*vector(draft.frame.v).applyMatrix3(new THREE.Matrix3().setFromMatrix4(target().matrixWorld)).length()).toFixed(2)+' m');}}
  else{const delta=new THREE.Vector2(e.clientX-drag.x,e.clientY-drag.y);drag.depth=drag.axis.lengthSq()>.04?delta.dot(drag.axis)/drag.axis.lengthSq():-delta.y*.1;$('region-depth').value=drag.depth.toFixed(2);drag.valid=showPreview(drag.depth);}
 },true);
 canvas.addEventListener('pointerup',e=>{if(!phase||!drag||drag.id!==e.pointerId)return;stop(e);const current=drag;drag=null;if(canvas.hasPointerCapture(e.pointerId))canvas.releasePointerCapture(e.pointerId);orbit.enabled=true;if(current.kind==='draw'){try{positions(.01);phase='push';fillRegion();status('区域已闭合，拖动推拉或输入正负距离');}catch(error){api.toast(error.message);cancel();}}else if(current.valid)commit(current.depth);},true);
 canvas.addEventListener('pointercancel',()=>{if(phase)cancel();},true);
 window.addEventListener('keydown',e=>{if(/INPUT|SELECT|TEXTAREA/.test(e.target.tagName))return;const key=e.key.toLowerCase();if(e.key==='Escape'&&phase){stop(e);cancel();}else if(phase==='draw'&&shape==='polygon'&&e.key==='Enter'){stop(e);finishPolygon();}else if(phase==='draw'&&shape==='polygon'&&e.key==='Backspace'){stop(e);if(draft?.polygon.length>1){draft.polygon.pop();drawOutline();}}else if(['r','c','g'].includes(key)&&!e.ctrlKey&&!e.metaKey){stop(e);start({r:'rectangle',c:'circle',g:'polygon'}[key]);}else if(key==='p'){activatePush(e);}else if(phase){cancel();}},true);
 document.addEventListener('click',e=>{if(!phase)return;if(e.target.closest('#face-region-controls,#draw-face-region,#draw-face-circle,#draw-face-polygon,#pushpull,canvas'))return;cancel();},true);
 // A rebuild invalidates pending face coordinates (undo, load, selection/style changes).
 function watch(){if(draft&&(!ready()||(!draft.ground&&api.data()!==draft.data)))cancel();canvas.dataset.faceTool=phase==='draw'?'draw':phase?'push':'';if(phase==='push'||phase==='pick')$('pushpull').classList.add('active');requestAnimationFrame(watch);}requestAnimationFrame(watch);
 return {cancel,activatePush};
}
