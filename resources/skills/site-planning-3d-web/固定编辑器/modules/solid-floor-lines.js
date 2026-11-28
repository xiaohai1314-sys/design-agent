import * as THREE from './vendor/three.module.js';

// Intersect the actual triangle surface, so recesses, holes and separate wings
// are followed rather than bridged by a bounding rectangle.
export function addSolidFloorLines(mesh,d){
 const g=mesh.geometry,p=g.attributes.position,index=g.index;g.computeBoundingBox();
 const min=g.boundingBox.min.y,max=g.boundingBox.max.y,height=max-min;
 const floors=Math.max(1,Math.min(80,Math.round(height*d.s[1]/(d.floorHeight||3))));
 if(floors<2||height<=0)return;
 const epsilon=Math.max(1e-7,height*1e-8),positions=[],a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3();
 const count=index?index.count:p.count,vertex=(out,i)=>out.fromBufferAttribute(p,index?index.getX(i):i);
 for(let level=1;level<floors;level++){
  const y=min+height*level/floors,segments=new Set();
  for(let i=0;i<count;i+=3){
   vertex(a,i);vertex(b,i+1);vertex(c,i+2);const vertices=[a,b,c],dist=vertices.map(v=>v.y-y);
   // Horizontal caps have no facade section. In particular, don't draw their
   // triangulation diagonals when a floor meets the top of a lower wing.
   if(dist.every(v=>Math.abs(v)<=epsilon)||dist.every(v=>v>epsilon)||dist.every(v=>v< -epsilon))continue;
   const hits=[];const add=q=>{if(!hits.some(v=>v.distanceToSquared(q)<epsilon*epsilon))hits.push(q);};
   for(let j=0;j<3;j++){
    const k=(j+1)%3;if(Math.abs(dist[j])<=epsilon)add(vertices[j].clone().setY(y));
    if(dist[j]*dist[k]<0&&Math.abs(dist[j])>epsilon&&Math.abs(dist[k])>epsilon)add(vertices[j].clone().lerp(vertices[k],dist[j]/(dist[j]-dist[k])).setY(y));
   }
   if(hits.length!==2||hits[0].distanceToSquared(hits[1])<=epsilon*epsilon)continue;
   const key=hits.map(v=>[v.x,v.z].map(n=>Math.round(n/epsilon)).join(',')).sort().join('|');
   if(segments.has(key))continue;segments.add(key);positions.push(...hits[0].toArray(),...hits[1].toArray());
  }
 }
 if(!positions.length)return;
 const lines=new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute(positions,3)),new THREE.LineBasicMaterial({color:'#3f5263',transparent:true,opacity:.9,depthWrite:false,depthTest:true,toneMapped:false}));
 lines.name='floor-line';mesh.add(lines);
}
