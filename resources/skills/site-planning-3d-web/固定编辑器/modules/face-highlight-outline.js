import * as THREE from './vendor/three.module.js';

// A screen-space boundary keeps the active face edge crisp at every zoom level.
export function installFaceHighlightOutline(api,viewport){
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.classList.add('active-face-outline');svg.setAttribute('aria-hidden','true');
 const path=document.createElementNS(svg.namespaceURI,'path');svg.append(path);viewport.append(svg);
 let key='',edges=null;
 function tick(){
  requestAnimationFrame(tick);
  const face=api.roof.visible?api.roof:api.scene.children.find(m=>m.name==='editor-face-highlight'&&m.visible);
  if(!face||api.mode()==='scale'){svg.style.display='none';return;}
  if(key!==face.geometry.uuid){edges?.dispose();edges=new THREE.EdgesGeometry(face.geometry,1);key=face.geometry.uuid;}
  const position=edges.attributes.position;if(!position?.count){svg.style.display='none';return;}
  face.updateMatrixWorld(true);api.camera.updateMatrixWorld();const rect=api.renderer.domElement.getBoundingClientRect(),base=viewport.getBoundingClientRect();let d='';
  const point=i=>new THREE.Vector3().fromBufferAttribute(position,i).applyMatrix4(face.matrixWorld).project(api.camera);
  for(let i=0;i<position.count;i+=2){const a=point(i),b=point(i+1);if(a.z< -1||a.z>1||b.z< -1||b.z>1)continue;d+='M'+((a.x+1)*rect.width/2+rect.left-base.left)+','+((1-a.y)*rect.height/2+rect.top-base.top)+'L'+((b.x+1)*rect.width/2+rect.left-base.left)+','+((1-b.y)*rect.height/2+rect.top-base.top);}
  path.setAttribute('d',d);svg.style.display=d?'block':'none';
 }
 tick();
}
