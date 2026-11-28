import * as THREE from './vendor/three.module.js';
const V=a=>new THREE.Vector3().fromArray(a);
// Select a connected coplanar face, including split triangles and T junctions.
export function selectSolidFace(geometry,normal,point){
 const g=geometry.index?geometry.toNonIndexed():geometry,p=g.attributes.position,n=normal.clone().normalize(),plane=n.dot(point),candidates=[];
 for(let i=0;i<p.count;i+=3){const a=new THREE.Vector3().fromBufferAttribute(p,i),b=new THREE.Vector3().fromBufferAttribute(p,i+1),c=new THREE.Vector3().fromBufferAttribute(p,i+2),t=new THREE.Triangle(a,b,c);if(t.getNormal(new THREE.Vector3()).dot(n)>.999&&[a,b,c].every(v=>Math.abs(n.dot(v)-plane)<.0001))candidates.push({i,t});}
 const seed=candidates.find(f=>f.t.closestPointToPoint(point,new THREE.Vector3()).distanceToSquared(point)<.00001);if(!seed)throw Error('未找到可编辑平面');
 const touches=(a,b)=>[a.a,a.b,a.c].some(v=>b.closestPointToPoint(v,new THREE.Vector3()).distanceToSquared(v)<1e-10)||[b.a,b.b,b.c].some(v=>a.closestPointToPoint(v,new THREE.Vector3()).distanceToSquared(v)<1e-10),faces=[seed],seen=new Set([seed.i]);
 for(let i=0;i<faces.length;i++)for(const f of candidates)if(!seen.has(f.i)&&touches(faces[i].t,f.t)){seen.add(f.i);faces.push(f);}
 const positions=Array.from(p.array),indices=[];for(let i=0;i<p.count;i++){const v=new THREE.Vector3().fromBufferAttribute(p,i);if(Math.abs(n.dot(v)-plane)<.0001&&faces.some(f=>f.t.closestPointToPoint(v,new THREE.Vector3()).distanceToSquared(v)<1e-9))indices.push(i);}
 if(g!==geometry)g.dispose();return{normal:n.toArray(),point:point.toArray(),positions,indices,triangles:faces.map(f=>f.i)};
}
export function moveSolidFace(face,amount){
 if(!Number.isFinite(amount)||Math.abs(amount)>500)throw Error('面推拉距离超限');const out=[...face.positions],n=V(face.normal),selected=new Set(face.triangles);
 // Stop before another parallel boundary. Never silently turn an extrusion inside out.
 let limit=Infinity;for(let i=0;i<out.length;i+=9){if(selected.has(i/3))continue;const vs=[0,3,6].map(k=>V(out.slice(i+k,i+k+3))),ds=vs.map(v=>v.clone().sub(V(face.point)).dot(n)*Math.sign(amount));if(ds.every(d=>d>.0001))limit=Math.min(limit,...ds);}
 if(Math.abs(amount)>=limit-.01)throw Error('推拉将越过其他表面，请减小距离');
 for(const i of face.indices)for(let k=0;k<3;k++)out[i*3+k]+=n.getComponent(k)*amount;
 for(let i=0;i<out.length;i+=9){const tri=a=>[0,3,6].map(k=>V(a.slice(i+k,i+k+3))),before=tri(face.positions),after=tri(out),cross=t=>t[1].clone().sub(t[0]).cross(t[2].clone().sub(t[0])),a=cross(before),b=cross(after);if(a.lengthSq()>1e-10&&(b.lengthSq()<1e-10||a.dot(b)<=0))throw Error('推拉造成面折叠，请减小距离');}
 return out;
}
