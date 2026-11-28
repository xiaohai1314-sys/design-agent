import {installFaceHighlightOutline} from './face-highlight-outline.js';
import {installHeaderSettings} from './header-settings.js';
import * as THREE from './vendor/three.module.js';
import {roadOutline} from './geometry.js';
import {installSceneRecords} from './scene-records.js';
import {installScaleHandles} from './scale-handles.js';
import {installMoveHandles} from './move-handles.js';
import {installViewSplitter} from './view-splitter.js';
import {installPlanningViews} from './planning-views.js';
import {installProjectOrganization} from './project-organization.js';
import {installObjectList} from './object-list.js';

// The output editor has its own shell; the upload/configuration product is separate.
export function installFixedLayout(api){
 const $=id=>document.getElementById(id),planner=document.querySelector('.planner');
 planner.classList.add('fixed-editor');planner.dataset.uiVersion='site-editor-light-v1';
 const brand=document.createElement('strong');brand.textContent='建筑学长';document.querySelector('.output-brand img').after(brand);
 document.querySelector('.product-workflow')?.remove();
 const column=document.querySelector('.model-column'),viewport=document.querySelector('.viewport');
 const tools=document.querySelector('.toolbar');viewport.before(tools);
 const review=document.createElement('button');review.className='command review-plan-button';review.textContent='图纸校核';review.onclick=()=>$('open-plan-review').click();tools.prepend(review);
 const heading=document.querySelector('.model-heading');
 const modes=document.createElement('div');modes.className='workspace-modes';modes.setAttribute('aria-label','工作区视图');
 modes.innerHTML='<button data-layout="plan">平面</button><button data-layout="dual">对比</button><button data-layout="model">三维空间</button>';heading.append(modes);
 // Shared two-row editor header; relocate live controls without replacing their handlers.
 const topRow=document.createElement('div');topRow.className='editor-top-row';tools.before(topRow);topRow.append(tools,modes);
 const titleRow=document.createElement('div');titleRow.className='editor-project-row';const projectTitle=document.querySelector('.project-title');if(projectTitle)titleRow.append(projectTitle);document.querySelector('.inspector').prepend(titleRow);
 heading.hidden=true;document.querySelector('.output-brand span').textContent='三维场地规划可视化编辑工具';
 installHeaderSettings(api);
 const stage=document.createElement('div');stage.className='editor-stage';viewport.before(stage);
 const plan=document.createElement('section');plan.className='plan-overview';plan.setAttribute('aria-label','场地平面视图');
 plan.innerHTML='<canvas id="overview-canvas" aria-label="点击平面对象可同步选择"></canvas><button class="overview-review">编辑轮廓</button><span class="overview-scale"></span>';
 stage.append(plan,viewport);installViewSplitter(stage,plan,viewport);plan.querySelector('button').onclick=review.onclick;
 const label=document.createElement('span');label.className='canvas-label';label.textContent='三维场地 · 实时模型';viewport.append(label);
 // Keep the right rail focused on actionable controls; the former title/summary block is intentionally removed.
 document.querySelector('.inspector-heading')?.remove();
 document.querySelector('#context-tools')?.setAttribute('hidden','');
 // The final editor keeps the drawing review entry on the canvas; the right rail is reserved for editing, layers, style and delivery.
 document.querySelector('[data-tab="source"]')?.remove();
 document.querySelector('#panel-source')?.setAttribute('hidden','');
 document.querySelector('#panel-layers .commands')?.remove();
 const tabNames={edit:'对象',layers:'图层',style:'风格',project:'场景'};
 for(const b of document.querySelectorAll('[data-tab]'))b.textContent=tabNames[b.dataset.tab]||b.textContent;
 const capture=document.createElement('button');capture.className='command primary';capture.textContent='记录场景';
 $('open')?.remove();
 $('save').lastChild.textContent='保存工程';$('save').hidden=true;$('export').lastChild.textContent='导出 GLB';$('export').classList.add('primary');
 const inspector=document.querySelector('.inspector');inspector.id='editor-parameters';
 const railToggle=document.createElement('button');railToggle.id='toggle-parameters';railToggle.type='button';railToggle.setAttribute('aria-controls',inspector.id);planner.append(railToggle);
 function setRailCollapsed(collapsed){
  planner.classList.toggle('parameters-collapsed',collapsed);inspector.hidden=collapsed;
  railToggle.setAttribute('aria-expanded',String(!collapsed));railToggle.title=collapsed?'展开参数栏':'收起参数栏';railToggle.setAttribute('aria-label',railToggle.title);
  railToggle.innerHTML='<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="'+(collapsed?'M15 6l-6 6 6 6':'M9 6l6 6-6 6')+'"/></svg>';
  requestAnimationFrame(()=>window.dispatchEvent(new Event('resize')));
 }
 railToggle.onclick=()=>setRailCollapsed(!planner.classList.contains('parameters-collapsed'));setRailCollapsed(false);
 // Keep numeric transform and node tables out of the product surface. Transform remains available from the canvas toolbar.
 document.querySelector('#advanced-settings')?.setAttribute('hidden','');
 document.querySelector('#geometry-panel')?.setAttribute('hidden','');
 document.querySelector('#panel-edit .section[data-transform]')?.setAttribute('hidden','');
 document.querySelector('#uniform')?.closest('label')?.setAttribute('hidden','');
 document.querySelector('#snap')?.closest('label')?.setAttribute('hidden','');
 document.querySelector('.project-actions')?.setAttribute('hidden','');
 document.querySelector('.selection-label')?.setAttribute('hidden','');
 document.querySelector('.sketch-status')?.setAttribute('hidden','');
 document.querySelector('.statusbar')?.setAttribute('hidden','');
 const projectPanel=document.querySelector('#panel-project');
 if(projectPanel){
   // Keep legacy scheme controls for state compatibility, but expose camera scenes as the product surface.
   projectPanel.querySelectorAll('.section').forEach(section=>section.hidden=true);
   const compact=document.createElement('div');compact.id='fixed-project-content';compact.innerHTML='<div class="section scene-recorder"><div class="section-title">记录场景 <small>按顺序保存当前镜头</small></div><button id="record-current-scene" class="scene-current-card" type="button"><img alt="当前三维视图"><span><strong>记录当前场景</strong><small>点击添加到场景列表</small></span></button></div><div class="section"><div class="section-title">场景记录 <small id="scene-count">0 / 12</small></div><div id="scene-gallery" class="scene-gallery"></div><p id="scene-empty" class="source-note">场景会按记录顺序排列，可恢复、下载或删除。</p></div>';
   compact.querySelector('.scene-recorder')?.remove();
   projectPanel.append(compact);
   installSceneRecords(api,compact,capture);
 }
 let layout=innerWidth>=1100?'dual':'model';
 function setLayout(next){layout=next;stage.dataset.layout=next;for(const b of modes.children){b.classList.toggle('active',b.dataset.layout===next);b.setAttribute('aria-pressed',String(b.dataset.layout===next));}dirty=true;}
 modes.onclick=e=>{const b=e.target.closest('[data-layout]');if(b)setLayout(b.dataset.layout);};
 const canvas=$('overview-canvas'),ctx=canvas.getContext('2d');let dirty=true,signature='',image=null,imageURL=null,hits=[],last=0;
 new ResizeObserver(()=>dirty=true).observe(plan);
 function worldPoints(points,matrix,y=0){return points.map(([x,z])=>{const v=new THREE.Vector3(x,y,z).applyMatrix4(matrix);return [v.x,v.z];});}
 function draw(){
  if(layout==='model')return;const s=api.state(),w=plan.clientWidth,h=plan.clientHeight;if(!w||!h)return;
  const dpr=Math.min(devicePixelRatio||1,2);canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);ctx.fillStyle='#f7f8f9';ctx.fillRect(0,0,w,h);hits=[];
  api.root.updateMatrixWorld(true);
  const polygons=[];for(const d of s.objects){const mesh=api.meshes().get(d.id);if(!mesh?.visible)continue;const outline=d.path?roadOutline(d):{outer:d.footprint||[[-d.size[0]/2,-d.size[2]/2],[d.size[0]/2,-d.size[2]/2],[d.size[0]/2,d.size[2]/2],[-d.size[0]/2,d.size[2]/2]],holes:d.holes||[]};polygons.push({d,mesh,rings:[outline.outer,...outline.holes].map(p=>worldPoints(p,mesh.matrixWorld,d.size[1]/2))});}
  const pw=s.plan?.width||0,ph=pw/(s.plan?.aspect||1),corners=pw?worldPoints([[-pw/2,-ph/2],[pw/2,-ph/2],[pw/2,ph/2],[-pw/2,ph/2]],api.root.matrixWorld):[];
  const pts=[...corners,...polygons.flatMap(p=>p.rings[0])];if(!pts.length){ctx.fillStyle='#8493a3';ctx.textAlign='center';ctx.font='13px Microsoft YaHei';ctx.fillText('打开场地工程后显示平面',w/2,h/2);plan.querySelector('.overview-scale').textContent='';return;}
  let minX=Infinity,minZ=Infinity,maxX=-Infinity,maxZ=-Infinity;for(const [x,z]of pts){minX=Math.min(minX,x);maxX=Math.max(maxX,x);minZ=Math.min(minZ,z);maxZ=Math.max(maxZ,z);}
  const scale=Math.min(Math.max(1,w-48)/Math.max(1,maxX-minX),Math.max(1,h-120)/Math.max(1,maxZ-minZ));
  const project=([x,z])=>[(x-(minX+maxX)/2)*scale+w/2,(z-(minZ+maxZ)/2)*scale+h/2];
  if(image?.complete&&image.naturalWidth&&corners.length){const [a,b,,d]=corners.map(project);ctx.save();ctx.globalAlpha=s.plan.opacity;ctx.transform((b[0]-a[0])/image.width,(b[1]-a[1])/image.width,(d[0]-a[0])/image.height,(d[1]-a[1])/image.height,a[0],a[1]);ctx.drawImage(image,0,0);ctx.restore();}
  polygons.sort((a,b)=>(a.d.type==='site'?-1:0)-(b.d.type==='site'?-1:0)||a.d.p[1]-b.d.p[1]);
   const selectedIds=new Set(api.selection?.()||[]);for(const p of polygons){const path=new Path2D();for(const ring of p.rings){ring.map(project).forEach(([x,y],i)=>i?path.lineTo(x,y):path.moveTo(x,y));path.closePath();}const selected=selectedIds.has(p.d.id);ctx.fillStyle=facadeMaterial(p.mesh).color.getStyle();ctx.globalAlpha=selected?.85:.6;ctx.fill(path,'evenodd');ctx.globalAlpha=1;ctx.strokeStyle=selected?'#1664ff':'#627184';ctx.lineWidth=selected?2:0.65;ctx.stroke(path);hits.push({path,id:p.d.id});}
  const target=80/scale,power=10**Math.floor(Math.log10(target)),distance=[1,2,5,10].map(n=>n*power).find(n=>n>=target)||power*10;
  ctx.strokeStyle='#2c3d4d';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(16,h-22);ctx.lineTo(16+distance*scale,h-22);ctx.stroke();plan.querySelector('.overview-scale').textContent=distance.toLocaleString()+' m · 模型比例';
 }
 canvas.onclick=e=>{const r=canvas.getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top;ctx.save();ctx.setTransform(1,0,0,1,0,0);const hit=[...hits].reverse().find(o=>ctx.isPointInPath(o.path,x,y,'evenodd'));ctx.restore();if(hit){api.activateSelection(hit.id,e.ctrlKey||e.metaKey);api.tab('edit');}else if(!e.ctrlKey&&!e.metaKey)api.select('root');dirty=true;};
 function tick(now){requestAnimationFrame(tick);if(now-last<180)return;last=now;const s=api.state();if(imageURL!==s.plan?.url){imageURL=s.plan?.url;image=imageURL?new Image():null;if(image){image.onload=()=>dirty=true;image.src=imageURL;}dirty=true;}
   const next=JSON.stringify([s.name,s.objects,s.root,s.presentation,s.plan?.width,s.plan?.opacity,api.selection?.()||[]]);if(next!==signature){signature=next;dirty=true;}
  if(dirty){dirty=false;draw();}
 }
 setLayout(layout);requestAnimationFrame(()=>requestAnimationFrame(()=>api.fit()));requestAnimationFrame(tick);window.siteEditorLayout={version:'site-editor-light-v1',setLayout};
 installScaleHandles(api,viewport);installMoveHandles(api,viewport);installFaceHighlightOutline(api,viewport);
 installPlanningViews(api);
 installProjectOrganization(api);
 installObjectList(api,stage,tools);
}
import {facadeMaterial} from './material-enhancement.js';
