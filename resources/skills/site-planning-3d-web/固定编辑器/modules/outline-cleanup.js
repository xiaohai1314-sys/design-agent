import {validProfile,polygonArea,bounds} from './geometry.js';
export function softenAcuteCorners(ring,threshold=25){
 const signed=ring.reduce((s,p,i)=>{const q=ring[(i+1)%ring.length];return s+p[0]*q[1]-q[0]*p[1];},0),out=[];let count=0;
 for(let i=0;i<ring.length;i++){const p=ring[i],a=ring[(i+ring.length-1)%ring.length],b=ring[(i+1)%ring.length],u=[a[0]-p[0],a[1]-p[1]],v=[b[0]-p[0],b[1]-p[1]],al=Math.hypot(...u),bl=Math.hypot(...v),angle=Math.acos(Math.max(-1,Math.min(1,(u[0]*v[0]+u[1]*v[1])/(al*bl))))*180/Math.PI,convex=(u[0]*v[1]-u[1]*v[0])*signed<0;
  if(convex&&angle<threshold&&Math.min(al,bl)>.05){const cut=Math.min(al*.2,bl*.2,.8);out.push([p[0]+u[0]*cut/al,p[1]+u[1]*cut/al],[p[0]+v[0]*cut/bl,p[1]+v[1]*cut/bl]);count++;}else out.push([...p]);
 }
 return{points:out,count};
}
export function repairObject(d){if(!d.footprint||d.solid||d.locked)return 0;const outer=softenAcuteCorners(d.footprint),holes=(d.holes||[]).map(r=>softenAcuteCorners(r));if(!outer.count&&!holes.some(h=>h.count))return 0;if(!validProfile(outer.points,holes.map(h=>h.points)))return 0;const before=polygonArea(d.footprint),after=polygonArea(outer.points);if(Math.abs(before-after)>Math.max(.05,before*.05))return 0;d.footprint=outer.points;if(d.holes)d.holes=holes.map(h=>h.points);bounds(d);d.cornerRepair={count:outer.count+holes.reduce((s,h)=>s+h.count,0),threshold:25};return d.cornerRepair.count;}
export function repairRecognized(s){for(const d of s.objects||[])if(/原图|分割|识别|提取/.test(d.source||''))repairObject(d);return s;}
