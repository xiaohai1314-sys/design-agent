import {surfaceTexture,materialColors,applySurfaceUV} from './material-library.js';
import * as THREE from './vendor/three.module.js';
import {roofTexture} from './roof-appearance.js';
import {configureBuildingSurface,studioEnvironment,tileMetres} from './material-enhancement.js';

const previews=new Map();let previewRenderer,previewEnvironment;
function previewImage(id){
 if(previews.has(id))return previews.get(id);
 if(!previewRenderer){previewRenderer=new THREE.WebGLRenderer({antialias:true,alpha:false,preserveDrawingBuffer:true});previewRenderer.setSize(192,160);previewRenderer.setPixelRatio(1);previewRenderer.toneMapping=THREE.ACESFilmicToneMapping;previewRenderer.toneMappingExposure=.85;previewEnvironment=studioEnvironment(previewRenderer);}
 const scene=new THREE.Scene();scene.background=new THREE.Color('#f0f2f4');
 const camera=new THREE.PerspectiveCamera(35,192/160,.1,100);camera.position.set(14,11,16);camera.lookAt(0,0,0);
 scene.add(new THREE.HemisphereLight('#ffffff','#aab1b7',1.4));const light=new THREE.DirectionalLight('#ffffff',2);light.position.set(-4,8,5);scene.add(light);
 const mat=new THREE.MeshStandardMaterial({color:materialColors[id]||'#e5e7e9',map:surfaceTexture(id),roughness:id==='glass'?.2:id==='metal'?.34:.85,metalness:id==='metal'?.68:id==='glass'?.35:0,envMap:['glass','metal'].includes(id)?previewEnvironment:null,envMapIntensity:.7});mat.userData.tileMetres=tileMetres[id]||6;
 const mesh=new THREE.Mesh(new THREE.BoxGeometry(6,7,6),mat);scene.add(mesh);configureBuildingSurface(mesh,{type:'building'});if(id==='greenroof'){mat.color.set('#d9dddf');mat.map=null;const roof=mesh.material[1];roof.color.set(materialColors.greenroof);roof.map=roofTexture(surfaceTexture('greenroof'));roof.userData.tileMetres=3;applySurfaceUV(mesh,1,0,roof);}applySurfaceUV(mesh);
 const ground=new THREE.Mesh(new THREE.PlaneGeometry(200,200),new THREE.MeshStandardMaterial({color:'#f0f2f4',roughness:1}));ground.rotation.x=-Math.PI/2;ground.position.y=-3.52;scene.add(ground);
 previewRenderer.render(scene,camera);const url=previewRenderer.domElement.toDataURL('image/png');previews.set(id,url);
 scene.traverse(o=>{o.geometry?.dispose();if(o.material)(Array.isArray(o.material)?o.material:[o.material]).forEach(m=>m.dispose());});return url;
}
export function installAppearanceModes(panel,onPreset){
 const $=id=>document.getElementById(id),tabs=document.createElement('div');tabs.className='appearance-mode-tabs';tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','材质模式');
 tabs.innerHTML='<button id="appearance-tab-presets" type="button" role="tab" aria-controls="appearance-presets">材质预设</button><button id="appearance-tab-custom" type="button" role="tab" aria-controls="appearance-custom">自定义材质</button>';
 panel.querySelector('.section-title').firstChild.textContent='材质 ';
 $('appearance-material').closest('label').hidden=true;panel.querySelector('.section-title').after(tabs);
 const presets=document.createElement('div');presets.id='appearance-presets';presets.className='appearance-preset-grid';presets.setAttribute('role','tabpanel');presets.setAttribute('aria-labelledby','appearance-tab-presets');
 const custom=document.createElement('div');custom.id='appearance-custom';custom.setAttribute('role','tabpanel');custom.setAttribute('aria-labelledby','appearance-tab-custom');
 const common=document.createElement('div');common.id='appearance-common-controls';common.className='appearance-common-controls';for(const node of [panel.querySelector('.appearance-color-label'),$('appearance-texture-controls'),$('appearance-roughness').previousElementSibling,$('appearance-roughness')])common.append(node);tabs.after(presets,custom,common);
 for(const node of [panel.querySelector('.appearance-drop'),$('appearance-upload'),panel.querySelector('.appearance-file')])custom.append(node);
 const original=panel.querySelector('.appearance-color-original'),colorButton=document.createElement('button');
 colorButton.type='button';colorButton.className='appearance-color-original';colorButton.id='appearance-color-button';colorButton.textContent='原色';colorButton.title='选择颜色并叠加到当前材质';colorButton.setAttribute('aria-expanded','false');colorButton.setAttribute('aria-controls','appearance-color-picker');original.replaceWith(colorButton);
 const picker=document.createElement('div');picker.id='appearance-color-picker';picker.className='appearance-color-picker';picker.hidden=true;picker.setAttribute('role','group');picker.setAttribute('aria-label','材质叠加颜色');
 const swatches=document.createElement('div');swatches.className='appearance-color-swatches';picker.append(swatches);
 for(const color of ['#ffffff','#d8dadd','#8c9299','#2c3d4d','#d5b997','#b88c79','#819dba','#a6b6a2']){const b=document.createElement('button');b.type='button';b.style.background=color;b.setAttribute('aria-label','叠加颜色 '+color);b.dataset.tint=color;b.onclick=()=>{const input=$('appearance-color');input.value=color;input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));};swatches.append(b);}
 const precise=document.createElement('div');precise.className='appearance-color-precise';const hex=document.createElement('input');hex.id='appearance-color-hex';hex.type='text';hex.maxLength=7;hex.setAttribute('aria-label','十六进制叠加颜色');hex.spellcheck=false;precise.append($('appearance-color'),hex);picker.append(precise);colorButton.closest('.appearance-color-label').append(picker);
 const close=()=>{picker.hidden=true;colorButton.setAttribute('aria-expanded','false');};
 colorButton.onclick=()=>{picker.hidden=!picker.hidden;colorButton.setAttribute('aria-expanded',String(!picker.hidden));hex.value=$('appearance-color').value;};
 hex.onchange=()=>{const color=hex.value.trim();if(!/^#[0-9a-f]{6}$/i.test(color)){hex.value=$('appearance-color').value;return;}const input=$('appearance-color');input.value=color;input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));};
 hex.onkeydown=e=>{if(e.key==='Enter'){hex.blur();e.preventDefault();}};
 document.addEventListener('pointerdown',e=>{if(!picker.hidden&&!picker.contains(e.target)&&!colorButton.contains(e.target))close();});
 picker.addEventListener('keydown',e=>{if(e.key==='Escape'){close();colorButton.focus();e.stopPropagation();}});
 function refreshControls(){
  for(const input of common.querySelectorAll('input[type="range"]')){const ratio=(Number(input.value)-Number(input.min))/(Number(input.max)-Number(input.min));input.style.setProperty('--range-fill',Math.max(0,Math.min(100,ratio*100))+'%');}
  $('appearance-color-hue').style.setProperty('--thumb-color',$('appearance-color').value);
  colorButton.style.setProperty('--tint',$('appearance-color').value);if(document.activeElement!==hex)hex.value=$('appearance-color').value;
  const scale=$('appearance-scale');if(document.activeElement!==scale&&scale.value!=='')scale.value=Number(scale.value).toFixed(2);
 }
 common.addEventListener('input',refreshControls);common.addEventListener('change',refreshControls);
 let mode='presets',selectionKey='',cardKey='';
 function show(value){mode=value;presets.hidden=value!=='presets';custom.hidden=value!=='custom';for(const [key,id]of [['presets','appearance-tab-presets'],['custom','appearance-tab-custom']]){$(id).setAttribute('aria-selected',String(value===key));$(id).tabIndex=value===key?0:-1;}}
 for(const [value,id]of [['presets','appearance-tab-presets'],['custom','appearance-tab-custom']]){$(id).onclick=()=>show(value);$(id).onkeydown=e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();const next=e.key==='Home'?'presets':e.key==='End'?'custom':mode==='presets'?'custom':'presets';show(next);$('appearance-tab-'+next).focus();}};}
 function sync(list,choices,editable){
  const key=list.map(d=>d.id).sort().join('|');if(key!==selectionKey){selectionKey=key;show(list.some(d=>d.texture)?'custom':'presets');}
  const optionsKey=JSON.stringify(choices);if(optionsKey!==cardKey){cardKey=optionsKey;presets.replaceChildren();for(const [id,label]of choices){const b=document.createElement('button');b.type='button';b.className='appearance-preset-card';b.dataset.material=id;const image=document.createElement('img');image.src=previewImage(id);image.alt='';const caption=document.createElement('span');caption.textContent=label;b.append(image,caption);b.onclick=()=>onPreset(id);presets.append(b);}}
  for(const b of presets.children){b.disabled=!editable;b.setAttribute('aria-pressed',String(list.every(d=>!d.texture&&(d.materialStyle||'solid')===b.dataset.material)));}
  // Mode navigation remains available when all selected objects are locked.
  $('appearance-tab-presets').disabled=false;$('appearance-tab-custom').disabled=false;
  const drop=panel.querySelector('.appearance-drop');drop.setAttribute('aria-disabled',String(!editable));drop.tabIndex=editable?0:-1;
  $('appearance-placeholder').toggleAttribute('hidden',list.every(d=>d.texture?.url)&&new Set(list.map(d=>d.texture.url)).size===1);
  show(mode);refreshControls();
 }
 show(mode);return{sync};
}
