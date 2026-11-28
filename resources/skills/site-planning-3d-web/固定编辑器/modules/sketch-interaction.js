import { MOUSE } from './vendor/three.module.js';

// Keep camera gestures separate from model editing; no vendor controls are patched.
export function createSketchInteraction(api){
 const $=id=>document.getElementById(id),{canvas,orbit,gizmo}=api;
 const navigation=['orbit','pan','zoom'];
 const tools=[['select','选择','Space'],['boxselect','框选','B'],['translate','移动','M'],['pushpull','推拉','P'],['rotate','旋转','Q'],['scale','缩放','S'],['orbit','环绕观察','O'],['pan','平移视图','H'],['zoom','缩放视图','Z']];
 const toolbar=document.querySelector('.toolbar');toolbar.classList.add('sketch-toolbar');
 const nav=document.createElement('span');nav.className='sketch-navigation';
 nav.innerHTML=[['orbit','orbit'],['pan','hand'],['zoom','zoom-in']].map(([id,glyph])=>`<button id="${id}" class="icon" aria-label="${tools.find(t=>t[0]===id)[1]}"><i data-lucide="${glyph}"></i></button>`).join('');
 toolbar.insertBefore(nav,$('undo').previousElementSibling);
 const help=document.createElement('button');help.id='sketch-help';help.className='icon';help.title='鼠标与快捷键（?）';help.setAttribute('aria-label','鼠标与快捷键');help.innerHTML='<i data-lucide="keyboard"></i>';toolbar.append(help);
 for(const [id,label,key] of tools){
  const button=$(id);button.title=`${label}（${key}）`;button.dataset.tool=id;button.setAttribute('aria-keyshortcuts',key==='Space'?'Space':key.toLowerCase());
  const badge=document.createElement('kbd');badge.textContent=key==='Space'?'空格':key;button.append(badge);
  if(navigation.includes(id))button.onclick=()=>api.setMode(id);
  const context=$('context-'+id);if(context)context.title=`${label}（${key}）`;
 }
 $('fit').title='显示全部模型（Shift+Z）';$('undo').title='撤销（Ctrl+Z）';$('redo').title='重做（Ctrl+Y / Ctrl+Shift+Z）';
 const status=document.createElement('div');status.className='sketch-status';status.innerHTML='<span class="sketch-preset">SU 操作习惯</span><span id="operation-hint"></span><span class="sketch-mouse-hint">中键环绕 · Shift＋中键平移 · 滚轮缩放</span>';
 document.querySelector('.statusbar').before(status);
 const dialog=document.createElement('dialog');dialog.id='sketch-shortcuts';dialog.className='sketch-shortcuts';dialog.setAttribute('aria-labelledby','shortcut-title');
 dialog.innerHTML=`<div class="shortcut-heading"><h2 id="shortcut-title">鼠标与快捷键</h2><button id="close-shortcuts" class="icon" aria-label="关闭快捷键说明">×</button></div><div class="shortcut-grid">${tools.map(([,label,key])=>`<span>${label}</span><kbd>${key==='Space'?'空格':key}</kbd>`).join('')}<span>显示全部模型</span><kbd>Shift＋Z</kbd><span>撤销 / 重做</span><kbd>Ctrl＋Z / Ctrl＋Y</kbd><span>保存工程</span><kbd>Ctrl＋S</kbd><span>删除选中对象</span><kbd>Delete</kbd><span>取消当前操作</span><kbd>Esc</kbd></div><div class="shortcut-mouse"><p>中键拖动：环绕观察</p><p>按住 Shift 后中键拖动：平移视图</p><p>滚轮：缩放视图；双击中键：显示全部模型</p><p>右键：对象菜单；触屏双指：缩放与平移</p></div><p class="shortcut-note">采用常用 SU 操作习惯。单击选中建筑后启用推拉或绘面工具；未实现 SU 的全部建模命令；模型仍使用 Y 轴向上。</p>`;
 document.querySelector('.planner').append(dialog);help.onclick=()=>{if(!dialog.open)dialog.showModal();};$('close-shortcuts').onclick=()=>dialog.close();
 const menu=document.createElement('div');menu.className='sketch-context-menu';menu.id='sketch-context-menu';menu.setAttribute('role','menu');menu.setAttribute('aria-label','对象操作');menu.hidden=true;
 const actions=[['translate','移动','M'],['pushpull','推拉','P'],['rotate','旋转','Q'],['scale','缩放','S'],['focus','聚焦对象',''],['duplicate','复制对象',''],['delete','删除对象','Del'],['fit','显示全部模型','⇧ Z']];
 menu.innerHTML=actions.map(([id,label,key])=>`<button role="menuitem" data-action="${id}"><span>${label}</span><kbd>${key}</kbd></button>`).join('');document.querySelector('.viewport').append(menu);
 function closeMenu(){menu.hidden=true;}
 menu.onclick=e=>{const id=e.target.closest('[data-action]')?.dataset.action;if(!id)return;closeMenu();canvas.focus({preventScroll:true});if(['translate','pushpull','rotate','scale'].includes(id))api.setMode(id);else if(id==='focus')$('context-focus').click();else $(id).click();};
 menu.onkeydown=e=>{if(!['ArrowDown','ArrowUp','Escape'].includes(e.key))return;e.preventDefault();e.stopPropagation();if(e.key==='Escape'){closeMenu();canvas.focus({preventScroll:true});return;}const buttons=[...menu.querySelectorAll('button:not(:disabled)')],i=buttons.indexOf(document.activeElement);buttons[(i+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length].focus();};
 canvas.tabIndex=0;canvas.setAttribute('aria-label','三维建模画布');
 orbit.mouseButtons.LEFT=null;orbit.mouseButtons.MIDDLE=MOUSE.ROTATE;orbit.mouseButtons.RIGHT=null;orbit.zoomToCursor=true;orbit.enableDamping=false;
 let middleStart=null,lastMiddle=null;
 canvas.addEventListener('pointerdown',e=>{
  if(api.dragging()&&e.button!==0){e.preventDefault();e.stopImmediatePropagation();return;}
  canvas.focus({preventScroll:true});closeMenu();
  if(e.button===1){e.preventDefault();middleStart={x:e.clientX,y:e.clientY};canvas.classList.add('camera-drag');}
 },true);
 canvas.addEventListener('pointerup',e=>{
  if(e.button!==1)return;canvas.classList.remove('camera-drag');
  if(middleStart&&Math.hypot(e.clientX-middleStart.x,e.clientY-middleStart.y)<4){const now=performance.now();if(lastMiddle&&now-lastMiddle.time<350&&Math.hypot(e.clientX-lastMiddle.x,e.clientY-lastMiddle.y)<6){api.fit();lastMiddle=null;}else lastMiddle={time:now,x:e.clientX,y:e.clientY};}else lastMiddle=null;middleStart=null;
 },true);
 canvas.addEventListener('pointercancel',()=>{canvas.classList.remove('camera-drag');middleStart=null;lastMiddle=null;});
 canvas.addEventListener('auxclick',e=>{if(e.button===1)e.preventDefault();});
 canvas.addEventListener('contextmenu',e=>{
  e.preventDefault();if(api.dragging())return;const hit=api.hitAt(e);if(hit){if(navigation.includes(api.mode()))api.setMode('select');api.activateSelection(hit.object.userData.id);}
  const single=api.selected()!=='root';for(const b of menu.querySelectorAll('button'))b.disabled=b.dataset.action!=='fit'&&(!single||(b.dataset.action==='pushpull'&&api.data()?.type!=='building'));
  menu.hidden=false;const r=menu.parentElement.getBoundingClientRect();menu.style.left=Math.max(8,Math.min(e.clientX-r.left,r.width-menu.offsetWidth-8))+'px';menu.style.top=Math.max(8,Math.min(e.clientY-r.top,r.height-menu.offsetHeight-8))+'px';menu.querySelector('button:not(:disabled)')?.focus();
 });
 document.addEventListener('pointerdown',e=>{if(!menu.contains(e.target))closeMenu();});
 window.addEventListener('blur',()=>{closeMenu();canvas.classList.remove('camera-drag');});
 window.addEventListener('keydown',e=>{
  if(e.isComposing||e.repeat||e.altKey||!$('busy').hidden||document.querySelector('dialog[open]')||e.target.closest('input,textarea,select,[contenteditable="true"]'))return;
  const key=e.key.toLowerCase(),ctrl=e.ctrlKey||e.metaKey;
  if(api.dragging()){if(e.key==='Escape'&&gizmo.dragging){e.preventDefault();api.cancelGizmo();}else if(ctrl||key===' '||['delete','b','m','p','q','s','o','h','z'].includes(key))e.preventDefault();return;}
  if(ctrl){if(key==='z'){e.preventDefault();api.restore(e.shiftKey?'redo':'undo');}else if(key==='y'){e.preventDefault();api.restore('redo');}else if(key==='s'){e.preventDefault();$('save').click();}return;}
  if(e.key==='Escape'){e.preventDefault();if(!menu.hidden){closeMenu();canvas.focus({preventScroll:true});return;}api.setMode('select');return;}
  if(key==='delete'){if(api.selected()!=='root'){e.preventDefault();$('delete').click();}return;}
  if(key==='?' ){e.preventDefault();help.click();return;}
  if(key==='z'&&e.shiftKey){e.preventDefault();api.fit();return;}
  const next=({' ':'select',b:'boxselect',m:'translate',p:'pushpull',q:'rotate',s:'scale',o:'orbit',h:'pan',z:'zoom'})[key];
  if(next&&!e.shiftKey){e.preventDefault();closeMenu();api.setMode(next);}
 });
 const hints={select:'单击选择对象',boxselect:'左键拖框选择 · 左→右框住才选中 · 右→左碰到即选中 · Ctrl/Shift 追加',translate:'拖动体块或坐标轴移动',pushpull:'拖动高亮屋顶推拉 · 右侧可输入距离',rotate:'拖动旋转环调整角度',scale:'拖动缩放手柄调整体量',orbit:'左键拖动环绕观察',pan:'左键拖动平移视图',zoom:'左键上下拖动缩放视图'};
 function sync(){const mode=api.mode();canvas.dataset.tool=mode;orbit.mouseButtons.LEFT=({orbit:MOUSE.ROTATE,pan:MOUSE.PAN,zoom:MOUSE.DOLLY})[mode]??null;for(const [id]of tools){$(id).classList.toggle('active',mode===id);$(id).setAttribute('aria-pressed',String(mode===id));}$('operation-hint').textContent=hints[mode]||'';}
 return {sync};
}
