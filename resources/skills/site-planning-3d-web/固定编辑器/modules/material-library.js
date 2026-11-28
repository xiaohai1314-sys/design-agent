import * as THREE from './vendor/three.module.js';
import {facadeMaterial,tileMetres} from './material-enhancement.js';

// Small, deterministic local textures keep the single HTML usable offline.
const cache=new Map();
export function surfaceTexture(kind){
 if(kind==='solid')return null;
 if(cache.has(kind))return cache.get(kind);
 const c=document.createElement('canvas');c.width=c.height=256;const x=c.getContext('2d'),pixels=x.createImageData(256,256),tau=Math.PI*2;
 // Periodic, low-contrast patterns have matching borders and no artificial joints.
 for(let y=0;y<256;y++)for(let u=0;u<256;u++){
  const a=u/255*tau,b=y/255*tau;
  const cloud=Math.sin(a*2+Math.sin(b))*Math.cos(b*3)+.4*Math.sin(a*7-b*5),fine=Math.sin(a*47+b*29)*Math.cos(b*53-a*31);
  let tone=244+cloud*2+fine;
  if(['wood','louvers'].includes(kind))tone=235+9*Math.sin(a*14+1.2*Math.sin(b)+.5*Math.sin(a*3+b*2))+3*Math.sin(a*38+.3*Math.cos(b*2));
  else if(['limestone','stone'].includes(kind))tone=243+4*Math.sin(a*3+b*2+Math.sin(b*3))+cloud*2;
  else if(kind==='concrete')tone=244+cloud*2.2+fine*1.5;
  else if(kind==='brick')tone=243+cloud*3+fine*2;
  else if(kind==='metal')tone=250+Math.sin(b*95)*1.5;
  else if(kind==='glass')tone=255;
  else if(['greenroof','lawn','shrub','dense','foliage','foliage-dark'].includes(kind))tone=225+cloud*8+fine*9;
  else if(kind.startsWith('water-'))tone=243+4*Math.sin(b*8+Math.sin(a*2));
  const i=(y*256+u)*4;pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=Math.max(0,Math.min(255,tone));pixels.data[i+3]=255;
 }x.putImageData(pixels,0,0);
 const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;t.wrapS=t.wrapT=THREE.RepeatWrapping;cache.set(kind,t);return t;
}

export const materialColors={greenroof:'#83a568',limestone:'#e5ddcc',glass:'#b4cedb',concrete:'#c6c4be',brick:'#ba9582',metal:'#b9c0c7',wood:'#ccb294',louvers:'#b9b2a4','asphalt-light':'#999fa5','asphalt-dark':'#4f565d',permeable:'#bdb4a3',lawn:'#a3b98d',shrub:'#8ca47c',dense:'#718b67',stone:'#c4c1b9','water-light':'#9ac5d1','water-deep':'#5e91ab',foliage:'#799573','foliage-dark':'#55764f','base-light':'#d7dade','base-sand':'#d1c1a7'};

export function applySurfaceUV(mesh,textureScale=1,rotation=0,overrideMaterial=null){
 const material=overrideMaterial||facadeMaterial(mesh),image=material.map?.image,aspect=image?.width&&image?.height?image.width/image.height:1;const metres=material.userData.tileMetres||6;mesh.updateWorldMatrix(true,false);const scale=mesh.getWorldScale(new THREE.Vector3());const g=mesh.geometry,uvName=overrideMaterial?'uv1':'uv';if(!g.attributes[uvName])g.setAttribute(uvName,new THREE.BufferAttribute(new Float32Array(g.attributes.position.count*2),2));const key=textureScale+':'+rotation+':'+aspect+':'+metres+':'+scale.toArray().join(',');if(g.userData[uvName+'SurfaceUV']===key)return;const p=g.attributes.position,n=g.attributes.normal,uv=g.attributes[uvName];if(!p||!n||!uv)return;const angle=rotation*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
 // Box projection in model metres avoids a texture tile per raw extrusion vertex.
 for(let i=0;i<p.count;i++){const nx=Math.abs(n.getX(i)),ny=Math.abs(n.getY(i)),nz=Math.abs(n.getZ(i));const u=ny>=nx&&ny>=nz?p.getX(i)*scale.x:nx>nz?p.getZ(i)*scale.z:p.getX(i)*scale.x,v=ny>=nx&&ny>=nz?p.getZ(i)*scale.z:p.getY(i)*scale.y;uv.setXY(i,(u*cos-v*sin)/(metres*textureScale*aspect),(u*sin+v*cos)/(metres*textureScale));}
 uv.needsUpdate=true;g.userData[uvName+'SurfaceUV']=key;
}
