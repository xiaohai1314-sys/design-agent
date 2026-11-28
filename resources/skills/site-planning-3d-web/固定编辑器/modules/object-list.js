// Reuse the live list and its filter/visibility bindings, outside the right-hand tabs.
export function installObjectList(api,stage,tools){
 const panel=document.getElementById('panel-layers');
 document.querySelector('[data-tab="layers"]')?.remove();
 panel.className='object-list-panel';panel.hidden=true;panel.setAttribute('aria-label','对象列表');
 const header=document.createElement('header');header.innerHTML='<strong>对象列表</strong><button type="button" aria-label="关闭对象列表" title="关闭对象列表">×</button>';
 const body=document.createElement('div');body.className='object-list-body';
 while(panel.firstChild)body.append(panel.firstChild);panel.append(header,body);stage.append(panel);
 body.querySelector('.section-title').firstChild.textContent='全部场景元素';
 body.querySelector('.stats').hidden=true;
 const button=document.createElement('button');button.id='toggle-object-list';button.type='button';button.className='icon';button.title='对象列表';button.setAttribute('aria-label','对象列表');button.setAttribute('aria-controls','panel-layers');
 button.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1"/></svg>';tools.append(button);
 function open(value){panel.hidden=!value;button.classList.toggle('active',value);button.setAttribute('aria-expanded',String(value));}
 button.onclick=()=>open(panel.hidden);header.querySelector('button').onclick=()=>{open(false);button.focus();};open(false);
 // List selection uses the existing Ctrl/Command toggle handler, then reveals its editor.
 panel.addEventListener('click',e=>{if(e.target.closest('.pick'))api.tab('edit');});
 panel.addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();open(false);button.focus();}});
}
