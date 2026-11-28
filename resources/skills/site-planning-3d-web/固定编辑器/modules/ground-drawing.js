import * as THREE from './vendor/three.module.js';
import {validPolygon} from './geometry.js';

export function groundRing(draft){
 const [a,b,c,d]=draft.rect;const ring=draft.polygon||[[a,b],[c,b],[c,d],[a,d]];
 if(!validPolygon(ring))throw Error('区域过小或自交，请重新绘制');
 return ring;
}
export function groundPositions(draft,depth){
 const ring=groundRing(draft),shape=new THREE.Shape(ring.map(p=>new THREE.Vector2(...p)));
 const g=new THREE.ExtrudeGeometry(shape,{depth:Math.abs(depth),bevelEnabled:false,steps:1});
 const o=new THREE.Vector3().fromArray(draft.frame.origin),u=new THREE.Vector3().fromArray(draft.frame.u),v=new THREE.Vector3().fromArray(draft.frame.v),n=new THREE.Vector3().fromArray(draft.frame.n),out=[];
 const a=g.attributes.position;
 for(let i=0;i<a.count;i++){const point=o.clone().addScaledVector(u,a.getX(i)).addScaledVector(v,a.getY(i)).addScaledVector(n,a.getZ(i)+Math.min(0,depth));out.push(...point.toArray());}
 g.dispose();return out;
}
export function groundObject(draft,positions,root,storeSolid){
 root.updateMatrixWorld(true);const inverse=root.matrixWorld.clone().invert();
 const transformed=[];for(let i=0;i<positions.length;i+=3)transformed.push(...new THREE.Vector3(...positions.slice(i,i+3)).applyMatrix4(inverse).toArray());
 const origin=new THREE.Vector3().fromArray(draft.frame.origin),u=new THREE.Vector3().fromArray(draft.frame.u),v=new THREE.Vector3().fromArray(draft.frame.v);
 const footprint=groundRing(draft).map(([x,y])=>{const p=origin.clone().addScaledVector(u,x).addScaledVector(v,y).applyMatrix4(inverse);return[p.x,p.z];});
 const object={id:'draw-'+crypto.randomUUID(),name:'新建体块',type:'building',p:[0,0,0],r:[0,0,0],s:[1,1,1],size:[1,1,1],color:'#e5e7e9',visible:true,locked:false,footprint,source:'网格地面绘制'};
 storeSolid(object,transformed);return object;
}
