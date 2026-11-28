import * as THREE from './vendor/three.module.js';

// 框选工具：左键拖出矩形选择对象。
// 从左往右拖为窗选（对象投影完全在框内才选中），从右往左拖为交叉选（与框相交即选中），
// 按住 Ctrl / Command / Shift 时在现有选择上追加。
export function installBoxSelect(api){
 const {canvas,camera}=api;
 const viewport=canvas.closest('.viewport')||canvas.parentElement;
 const rect=document.createElement('div');rect.className='box-select-rect';rect.hidden=true;viewport.append(rect);
 const corner=new THREE.Vector3(),box=new THREE.Box3();
 let drag=null;

 function local(e){const r=viewport.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};}

 /** 对象包围盒八个角投影到视口像素后的外接矩形；全部在相机背后时返回 null。 */
 function screenBounds(mesh){
  box.setFromObject(mesh);if(box.isEmpty())return null;
  const c=canvas.getBoundingClientRect(),v=viewport.getBoundingClientRect(),ox=c.left-v.left,oy=c.top-v.top;
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity,front=0;
  for(let i=0;i<8;i++){
   corner.set(i&1?box.max.x:box.min.x,i&2?box.max.y:box.min.y,i&4?box.max.z:box.min.z).project(camera);
   if(corner.z>1)continue;front++;
   const x=ox+(corner.x+1)/2*c.width,y=oy+(1-corner.y)/2*c.height;
   minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
  }
  return front?{minX,minY,maxX,maxY}:null;
 }

 function draw(){
  const x=Math.min(drag.x0,drag.x1),y=Math.min(drag.y0,drag.y1);
  rect.style.left=x+'px';rect.style.top=y+'px';rect.style.width=Math.abs(drag.x1-drag.x0)+'px';rect.style.height=Math.abs(drag.y1-drag.y0)+'px';
  rect.classList.toggle('crossing',drag.x1<drag.x0);
 }

 function finish(cancel){
  if(!drag)return;const d=drag;drag=null;rect.hidden=true;
  if(canvas.hasPointerCapture(d.pointer))canvas.releasePointerCapture(d.pointer);
  if(cancel||Math.hypot(d.x1-d.x0,d.y1-d.y0)<=4)return;
  const area={minX:Math.min(d.x0,d.x1),maxX:Math.max(d.x0,d.x1),minY:Math.min(d.y0,d.y1),maxY:Math.max(d.y0,d.y1)},crossing=d.x1<d.x0;
  const ids=[];
  for(const [id,mesh] of api.meshes()){
   if(!mesh.visible)continue;const b=screenBounds(mesh);if(!b)continue;
   const hit=crossing
    ?b.maxX>=area.minX&&b.minX<=area.maxX&&b.maxY>=area.minY&&b.minY<=area.maxY
    :b.minX>=area.minX&&b.maxX<=area.maxX&&b.minY>=area.minY&&b.maxY<=area.maxY;
   if(hit)ids.push(id);
  }
  const current=new Set(d.additive?api.selection():[]);
  if(!d.additive)api.clear();
  for(const id of ids)if(!current.has(id)){api.select(id,true);current.add(id);}
  if(ids.length)api.tab('edit');
  api.toast(ids.length?`已框选 ${ids.length} 个对象`:'框内没有对象');
 }

 canvas.addEventListener('pointerdown',e=>{
  if(api.mode()!=='boxselect'||e.button!==0||api.dragging())return;
  e.preventDefault();const p=local(e);
  drag={pointer:e.pointerId,x0:p.x,y0:p.y,x1:p.x,y1:p.y,additive:e.ctrlKey||e.metaKey||e.shiftKey};
  canvas.setPointerCapture(e.pointerId);
 });
 canvas.addEventListener('pointermove',e=>{
  if(!drag||e.pointerId!==drag.pointer)return;const p=local(e);drag.x1=p.x;drag.y1=p.y;
  if(Math.hypot(drag.x1-drag.x0,drag.y1-drag.y0)>4){rect.hidden=false;draw();}
 });
 canvas.addEventListener('pointerup',e=>{if(drag&&e.pointerId===drag.pointer)finish(false);});
 canvas.addEventListener('pointercancel',()=>finish(true));
 window.addEventListener('keydown',e=>{if(drag&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();finish(true);}},true);
 window.addEventListener('blur',()=>finish(true));
}
