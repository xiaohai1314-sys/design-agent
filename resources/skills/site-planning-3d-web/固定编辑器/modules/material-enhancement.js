import * as THREE from './vendor/three.module.js';
export const facadeMaterial=mesh=>Array.isArray(mesh.material)?mesh.material[0]:mesh.material;
export const tileMetres={wood:2,louvers:2,limestone:4,stone:4,concrete:3,brick:3,metal:3,glass:6,greenroof:3};
let environment;
export function studioEnvironment(renderer){
 if(environment)return environment;
 const s=new THREE.Scene();s.background=new THREE.Color('#aebbc7');
 const floor=new THREE.Mesh(new THREE.PlaneGeometry(40,40),new THREE.MeshBasicMaterial({color:'#66717b'}));floor.rotation.x=-Math.PI/2;floor.position.y=-6;s.add(floor);
 for(const [x,y,z,w,h]of [[-6,5,0,5,12],[4,7,-5,9,7],[1,10,4,12,3]]){const m=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshBasicMaterial({color:new THREE.Color(3,3,3),side:THREE.DoubleSide}));m.position.set(x,y,z);m.lookAt(0,0,0);s.add(m);}
 const pmrem=new THREE.PMREMGenerator(renderer);environment=pmrem.fromScene(s,.1).texture;pmrem.dispose();s.traverse(m=>{m.geometry?.dispose();m.material?.dispose();});return environment;
}
export function configureBuildingSurface(mesh,d){
 if(d.type!=='building')return;
 const facade=facadeMaterial(mesh),g=mesh.geometry,previous=Array.isArray(mesh.material)?mesh.material[1]:null;
 if(d.materialCoverage==='all'){if(previous)previous.dispose();mesh.material=facade;g.clearGroups();return;}
 const roof=previous||new THREE.MeshStandardMaterial({color:'#e4e5e3',roughness:.9,metalness:0});mesh.material=[facade,roof];g.clearGroups();
 const p=g.attributes.position,index=g.index,count=index?index.count:p.count,a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3();let start=0,last=-1;
 for(let i=0;i<count;i+=3){a.fromBufferAttribute(p,index?index.getX(i):i);b.fromBufferAttribute(p,index?index.getX(i+1):i+1);c.fromBufferAttribute(p,index?index.getX(i+2):i+2);const normal=b.sub(a).cross(c.sub(a)).normalize(),mat=normal.y>.65?1:0;if(mat!==last){if(last!==-1)g.addGroup(start,i-start,last);start=i;last=mat;}}
 if(last!==-1)g.addGroup(start,count-start,last);
}
