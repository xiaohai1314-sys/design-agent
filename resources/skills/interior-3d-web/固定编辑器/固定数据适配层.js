// Appended to the frozen module. Reuses its existing viewer, UI and editing code.
const frozenVersion='jzxz-interior/1.0.0';
function frozenBindSource() {
  const src=model.source;
  document.querySelectorAll('#planTransform img,.source-summary>img').forEach(img=>img.src=src.imageData);
  document.title=model.name+' · 三维交互编辑';
  document.querySelector('.model-heading h1').textContent=model.name;
  document.querySelector('.model-heading p').textContent=model.isSample?'固定引擎 · 旧图示例，非新图识别结果':'固定引擎 · 本次场景数据';
  document.querySelector('.source-summary strong').textContent=src.name;
  document.querySelector('.source-summary span').textContent='底图 '+model.drawing.sourceWidth+' × '+model.drawing.sourceHeight;
  byId('planTransform').style.aspectRatio=model.drawing.width+' / '+model.drawing.height;
  byId('styleSelect').replaceChildren(...Object.entries(model.schemes).map(([k,s])=>new Option(s.name,k)));
  byId('styleSelect').value=style;
}
function frozenLoad(data) {
  validateScene(data); // Validate fully before touching current scene state.
  model=clone(data);style=model.style;selected=null;past=[];future=[];unlocked=false;
  layout=model.display?.layout||'three';mode=model.display?.mode||'material';
  viewer.mode=mode;viewer.cut=false;viewer.ceiling=false;
  byId('cutWalls').checked=false;byId('showCeiling').checked=false;
  frozenBindSource();viewer.build(model,style);applyLayout();renderAll();viewer.view('perspective');
  const c=model.display?.camera;
  if(c){viewer.camera.position.fromArray(c.position);viewer.controls.target.fromArray(c.target);viewer.camera.fov=c.fov;viewer.camera.updateProjectionMatrix();viewer.controls.update()}
}
// The old wall-shortening switch and window overlay are not genuine section/opening operations.
byId('cutWalls').disabled=true;
byId('cutWalls').title='本固定版停用旧版半墙显示，统一剖切待后续引擎升级';
byId('openingTool').disabled=true;
byId('openingTool').title='本固定版不支持自动关联开洞；请在场景中定义分段墙及门窗';
byId('projectInput').onchange=async e=>{
  const f=e.target.files[0];if(!f)return;
  try{const next=JSON.parse(await f.text());frozenLoad(next);toast('场景已载入：固定编辑器未改变')}
  catch(err){toast(err.message||'场景无效')}
  finally{e.target.value=''}
};
function frozenSnapshot(){return {...clone(model),engineVersion:frozenVersion,style,selected:null,display:{mode,layout,splitRatio,camera:viewer.cameraData()}}}
save=function(){const data=frozenSnapshot();validateScene(data);download(JSON.stringify(data,null,2),model.name+'.scene.json');toast('已保存可复用的场景 JSON')};
byId('saveProject').onclick=save;
byId('exportJson').onclick=()=>{save();byId('exportDialog').close()};
const frozenRebuild=rebuild;
rebuild=function(next){const c=viewer.cameraData();frozenRebuild(next);byId('styleSelect').value=next;viewer.camera.position.fromArray(c.position);viewer.controls.target.fromArray(c.target);viewer.camera.fov=c.fov;viewer.camera.updateProjectionMatrix();viewer.controls.update()};
// Read-only inspection API for regression tests, not a claim of geometry accuracy.
window.FixedInterior=Object.freeze({
  version:frozenVersion,
  snapshot:()=>clone(frozenSnapshot()),
  inspect:()=>({version:frozenVersion,perspective:viewer.activeCamera.isPerspectiveCamera===true,webgl:!!viewer.renderer.getContext(),meshes:(()=>{let n=0;viewer.root.traverse(o=>{if(o.isMesh)n++});return n})(),cut:viewer.cut,objects:objects().length,selected})
});
frozenLoad(model);
window.__frozenReady=true;
