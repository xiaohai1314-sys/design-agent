import * as THREE from './vendor/three.module.js';
import {addSolidFloorLines} from './solid-floor-lines.js';

function contour(points,curved=false){const shape=new THREE.Shape();if(!curved){points.forEach(([x,z],i)=>i?shape.lineTo(x,-z):shape.moveTo(x,-z));shape.closePath();return shape;}const midpoint=(a,b)=>[(a[0]+b[0])/2,(a[1]+b[1])/2];const start=midpoint(points.at(-1),points[0]);shape.moveTo(start[0],-start[1]);points.forEach((p,i)=>{const end=midpoint(p,points[(i+1)%points.length]);shape.quadraticCurveTo(p[0],-p[1],end[0],-end[1]);});shape.closePath();return shape;}
function offsetLine(points,width,closed){return points.map((p,i)=>{const prev=points[i===0?(closed?points.length-1:0):i-1],next=points[i===points.length-1?(closed?0:i):i+1];let ax=p[0]-prev[0],az=p[1]-prev[1],bx=next[0]-p[0],bz=next[1]-p[1];if(!ax&&!az){ax=bx;az=bz;}if(!bx&&!bz){bx=ax;bz=az;}const al=Math.hypot(ax,az)||1,bl=Math.hypot(bx,bz)||1;ax/=al;az/=al;bx/=bl;bz/=bl;let nx=-az-bz,nz=ax+bx,nl=Math.hypot(nx,nz)||1;nx/=nl;nz/=nl;const scale=Math.min(width*2,width/Math.max(.25,nx*(-bz)+nz*bx));return [p[0]+nx*scale,p[1]+nz*scale];});}
export function roadOutline(d){let p=d.path.map(v=>[...v]);const closed=p.length>3&&Math.hypot(p[0][0]-p.at(-1)[0],p[0][1]-p.at(-1)[1])<.01;if(closed)p.pop();const left=offsetLine(p,d.width/2,closed),right=offsetLine([...p].reverse(),d.width/2,closed);if(!closed)return {outer:[...left,...right],holes:[]};const a=polygonArea(left),b=polygonArea(right);return a>b?{outer:left,holes:[right]}:{outer:right,holes:[left]};}
export function geometry(d){
 if(d.solid){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(d.solid.positions,3));g.scale(...d.size.map((v,i)=>v/d.solid.size[i]));g.computeVertexNormals();g.setAttribute('uv',new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count*2),2));return g;}
 if(d.type==='tree'){const g=new THREE.SphereGeometry(1,8,6);g.scale(d.size[0]/2,d.size[1]*.35,d.size[2]/2);g.translate(0,d.size[1]*.15,0);return g;}
 if(!d.footprint&&!d.path&&d.type!=='building')return new THREE.BoxGeometry(...d.size);
 if(!d.footprint&&!d.path&&d.type==='building'&&!d.formStyle)return new THREE.BoxGeometry(...d.size);
 if(!d.footprint&&!d.path&&d.type==='building'){d={...d,footprint:[[-d.size[0]/2,-d.size[2]/2],[d.size[0]/2,-d.size[2]/2],[d.size[0]/2,d.size[2]/2],[-d.size[0]/2,d.size[2]/2]]};}
 const outline=d.path?roadOutline(d):{outer:d.footprint,holes:d.holes||[]};const shape=contour(outline.outer);for(const h of outline.holes){const hole=new THREE.Path();h.forEach(([x,z],i)=>i?hole.lineTo(x,-z):hole.moveTo(x,-z));hole.closePath();shape.holes.push(hole);}
 const curved=d.type==='building'&&d.formStyle==='curved',profile=curved?contour(outline.outer,true):shape;
 if(curved)for(const h of outline.holes){const hole=contour(h,true);profile.holes.push(hole);}
 const bevel=d.type==='building'&&d.formStyle==='bevel';const edge=Math.max(.08,Math.min(d.size[0],d.size[2],d.size[1])*.035);
 const g=new THREE.ExtrudeGeometry(profile,{depth:d.size[1],steps:1,bevelEnabled:bevel,bevelSegments:2,bevelSize:edge,bevelThickness:edge,curveSegments:curved?5:1});g.rotateX(-Math.PI/2);g.translate(0,-d.size[1]/2,0);return g;
}
export function decorate(mesh,d){
 if(d.solid){if(d.type==='building'&&d.floorLines)addSolidFloorLines(mesh,d);return;}
 if(d.type==='tree'){const trunk=new THREE.Mesh(new THREE.CylinderGeometry(d.size[0]*.055,d.size[0]*.07,d.size[1]*.6,5),new THREE.MeshStandardMaterial({color:'#897c67'}));trunk.position.y=-d.size[1]*.2;mesh.add(trunk);}
 if(d.type==='road'&&d.width>=6){const pts=d.path.map(p=>new THREE.Vector3(p[0],d.size[1]/2+.04,p[1]));const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineDashedMaterial({color:'#e2d8ab',dashSize:1.7,gapSize:1.3}));line.computeLineDistances();mesh.add(line);}
 if(d.type==='building'&&d.floorLines){const floors=Math.max(1,Math.min(80,Math.round(d.size[1]*d.s[1]/(d.floorHeight||3)))),outer=d.footprint||[[-d.size[0]/2,-d.size[2]/2],[d.size[0]/2,-d.size[2]/2],[d.size[0]/2,d.size[2]/2],[-d.size[0]/2,d.size[2]/2]];for(const ring of [outer,...(d.holes||[])])for(let level=1;level<floors;level++){const y=-d.size[1]/2+d.size[1]*level/floors,profile=contour(ring,d.formStyle==='curved').getPoints(d.formStyle==='curved'?5:1),pts=profile.map(p=>new THREE.Vector3(p.x,y,-p.y));const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color:'#3f5263',transparent:true,opacity:.9,depthWrite:false,depthTest:true,toneMapped:false}));line.name='floor-line';mesh.add(line);}}
}
// Remove coplanar T-junction lines introduced when a rectangle splits triangles.
// Real convex/concave crease edges remain visible.
export function outlineGeometry(g,solid=false){
 const edges=new THREE.EdgesGeometry(g,25);if(!solid)return edges;
 const p=g.attributes.position,groups=new Map();for(let i=0;i<p.count;i+=3){const a=new THREE.Vector3().fromBufferAttribute(p,i),b=new THREE.Vector3().fromBufferAttribute(p,i+1),c=new THREE.Vector3().fromBufferAttribute(p,i+2),triangle=new THREE.Triangle(a,b,c),n=triangle.getNormal(new THREE.Vector3()),d=n.dot(a),key=[...n.toArray(),d].map(v=>v.toFixed(4)).join(',');if(!groups.has(key))groups.set(key,{n,d,triangles:[]});groups.get(key).triangles.push(triangle);}
 const pos=edges.attributes.position,result=[],tmp=new THREE.Vector3();for(let i=0;i<pos.count;i+=2){const a=new THREE.Vector3().fromBufferAttribute(pos,i),b=new THREE.Vector3().fromBufferAttribute(pos,i+1),mid=a.clone().add(b).multiplyScalar(.5),direction=b.clone().sub(a).normalize();let seam=false;for(const group of groups.values()){if(Math.abs(group.n.dot(a)-group.d)>.0002||Math.abs(group.n.dot(b)-group.d)>.0002)continue;const side=group.n.clone().cross(direction).multiplyScalar(.001),left=mid.clone().add(side),right=mid.clone().sub(side),contains=q=>group.triangles.some(t=>t.closestPointToPoint(q,tmp).distanceToSquared(q)<1e-10);if(contains(left)&&contains(right)){seam=true;break;}}if(!seam)result.push(...a.toArray(),...b.toArray());}
 edges.dispose();return new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute(result,3));
}
export function polygonArea(points){let a=0;for(let i=0;i<points.length;i++){const p=points[i],n=points[(i+1)%points.length];a+=p[0]*n[1]-n[0]*p[1];}return Math.abs(a)/2;}
export function area(d){return d.footprint?Math.max(0,polygonArea(d.footprint)-(d.holes||[]).reduce((s,p)=>s+polygonArea(p),0)):d.path?polygonArea(roadOutline(d).outer)-(roadOutline(d).holes||[]).reduce((s,p)=>s+polygonArea(p),0):d.size[0]*d.size[2];}
export function resizeFootprint(d,axis,value){const ratio=value/d.size[axis];if(axis===0||axis===2){const k=axis===0?0:1;for(const points of [d.footprint,d.path,...(d.holes||[])])if(points)for(const p of points)p[k]*=ratio;}d.size[axis]=value;}
export function volume(d){if(!d.solid)return area(d)*d.size[1]*d.s.reduce((a,b)=>a*b,1);const p=d.solid.positions;let sum=0;for(let i=0;i<p.length;i+=9){const a=new THREE.Vector3(...p.slice(i,i+3)),b=new THREE.Vector3(...p.slice(i+3,i+6)),c=new THREE.Vector3(...p.slice(i+6,i+9));sum+=a.dot(b.cross(c))/6;}return Math.abs(sum)*d.size.reduce((a,v,i)=>a*v/d.solid.size[i]*d.s[i],1);}
export function bounds(d){const p=d.path?roadOutline(d).outer:d.footprint;if(p){d.size[0]=Math.max(...p.map(x=>x[0]))-Math.min(...p.map(x=>x[0]));d.size[2]=Math.max(...p.map(x=>x[1]))-Math.min(...p.map(x=>x[1]));}}
export function validPolygon(points){if(!Array.isArray(points)||points.length<3||points.length>500)return false;if(!points.every(p=>Array.isArray(p)&&p.length===2&&p.every(n=>Number.isFinite(n)&&Math.abs(n)<10000)))return false;if(polygonArea(points)<.01)return false;const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);for(let i=0;i<points.length;i++)for(let j=i+2;j<points.length;j++){if(i===0&&j===points.length-1)continue;const a=points[i],b=points[(i+1)%points.length],c=points[j],d=points[(j+1)%points.length];if(cross(a,b,c)*cross(a,b,d)<0&&cross(c,d,a)*cross(c,d,b)<0)return false;}return true;}
export function validProfile(outer,holes=[]){
 if(!validPolygon(outer)||!holes.every(validPolygon))return false;
 const inside=(p,ring)=>{let yes=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const a=ring[i],b=ring[j];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])yes=!yes;}return yes;};
 if(holes.some(h=>h.some(p=>!inside(p,outer))))return false;
 const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
 const overlap=(a,b)=>a.some((p,i)=>b.some((q,j)=>{const n=a[(i+1)%a.length],m=b[(j+1)%b.length];return cross(p,n,q)*cross(p,n,m)<0&&cross(q,m,p)*cross(q,m,n)<0;}));
 for(let i=0;i<holes.length;i++){if(overlap(outer,holes[i]))return false;for(let j=i+1;j<holes.length;j++)if(overlap(holes[i],holes[j])||inside(holes[i][0],holes[j])||inside(holes[j][0],holes[i]))return false;}return true;
}
