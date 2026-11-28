// Editing availability follows selection, not a separate enter/exit session.
export function createEditSession(api){
 const $=id=>document.getElementById(id);let previous=null,project=null;
 function canEdit(){if(!api.state())return false;const ids=api.selection(),d=api.data();return ids.length===1&&ids[0]===d?.id&&!d.locked&&d.visible;}
 function sync(){
  const active=canEdit(),d=active?api.data():null;
  if(previous&&(previous!==d||project!==api.state()))api.cancel();previous=d;project=api.state();
  const pull=$('pull-settings');if(pull)pull.hidden=!(active&&$('pushpull').classList.contains('active')&&pull.dataset.face===d.id&&d.type==='building'&&!d.solid);
  for(const id of ['pushpull','context-pushpull']){const button=$(id);if(button){const pending=document.getElementById('face-region-controls');const groundReady=pending?.dataset.ground==='true'&&!pending.hidden&&document.querySelector('#scene canvas')?.dataset.faceTool==='push';button.disabled=!active&&!groundReady;button.title=active||groundReady?button.getAttribute('aria-label')||'推拉':'请选择单个可见且未锁定的对象';}}
  for(const id of ['draw-face-region','draw-face-circle','draw-face-polygon']){const button=$(id);if(button){button.disabled=false;button.title=button.getAttribute('aria-label');}}
  if($('apply-pull'))$('apply-pull').disabled=!active||pull?.hidden;
  api.box.material.color.set(api.selection().length?0x1664ff:0x8493a3);
 }
 function tick(){sync();requestAnimationFrame(tick);}tick();return{canEdit,sync};
}
