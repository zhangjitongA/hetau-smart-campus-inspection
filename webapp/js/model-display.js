import * as THREE from 'three';
import { BUILDING } from './building.js';

// 每层的百叶和檐口随外墙剖开，地台独立留在总览中。
export function finishArchitecture(root, floors) {
  const metal = new THREE.MeshStandardMaterial({color:0x9eaea9, metalness:0.64, roughness:0.31});
  const trim = new THREE.MeshStandardMaterial({color:0xd3b484, metalness:0.58, roughness:0.32});
  const outline = new THREE.LineBasicMaterial({color:0x66e7e4});
  const cube = new THREE.BoxGeometry(1,1,1);
  const pose = new THREE.Object3D();
  for (const floor of Object.values(floors)) {
    const id = floor.userData.floorId;
    if (id === 'B1') continue;
    const exterior = floor.getObjectByName('EXTERIOR_' + id);
    const height = id === 'F01' ? 5.8 : 4.8;
    const positions = [];
    for (const side of [-1,1]) {
      for (let x=-73; x<=73; x+=8.6) {
        if (id === 'F01' && Math.abs(x)<13) continue;
        positions.push([x,side*48.55,0.32,1.4,side*0.32]);
      }
      for (let z=-44; z<=44; z+=8) positions.push([side*78.5,z,1.25,0.30,side*0.2]);
    }
    const fins = new THREE.InstancedMesh(cube,metal,positions.length);
    positions.forEach(([x,z,w,d,angle],i) => {
      pose.position.set(x,height/2,z);
      pose.scale.set(w,height-0.52,d);
      pose.rotation.y=angle;
      pose.updateMatrix();
      fins.setMatrixAt(i,pose.matrix);
    });
    exterior.add(fins);
    for (const z of [-48.48,48.48]) {
      const fascia = new THREE.Mesh(cube,trim);
      fascia.scale.set(156.8,0.17,0.96);
      fascia.position.set(0,height-0.28,z);
      exterior.add(fascia);
    }
  }
  // 屋顶两侧的休憩区避开原有光伏和设备房，组合木平台、格栅、花池与小乔木。
  const roof=floors.FLOOR_06.getObjectByName('ROOF');
  const timber=new THREE.MeshStandardMaterial({color:0x946d4d,roughness:0.82});
  const leaf=new THREE.MeshStandardMaterial({color:0x487651,roughness:0.88,flatShading:true});
  const crown=new THREE.IcosahedronGeometry(1,1);
  const landscape=[];
  const slats=[];
  const posts=[];
  const planters=[];
  const decks=[];
  for(const side of [-1,1]) {
    const x=side*70;
    decks.push([x,5.32,0,9.5,0.26,73]);
    for(const z of [-30,-16,15,30]) {
      planters.push([x,5.82,z,6,0.94,5.2]);
      posts.push([x,7,z,0.4,2.8,0.4]);
      landscape.push([x,8.65,z,2.6,2.3,2.4]);
    }
    for(const z of [-7,7]) for(const dx of [-3.7,3.7]) posts.push([x+dx,7.65,z,0.24,4.6,0.24]);
    for(let z=-8;z<=8;z+=1.1) slats.push([x,10,z,9,0.32,0.45]);
  }
  function batch(parent,geometry,material,items) {
    const group=new THREE.InstancedMesh(geometry,material,items.length);
    items.forEach(([x,y,z,w,h,d],i)=>{
      pose.position.set(x,y,z);
      pose.rotation.set(0,0,0);
      pose.scale.set(w,h,d);
      pose.updateMatrix();
      group.setMatrixAt(i,pose.matrix);
    });
    group.castShadow=true;
    group.receiveShadow=true;
    parent.add(group);
  }
  batch(roof,cube,timber,decks);
  batch(roof,cube,trim,slats);
  batch(roof,cube,timber,posts);
  batch(roof,cube,metal,planters);
  batch(roof,crown,leaf,landscape);
  const entry=floors.FLOOR_01.getObjectByName('EXTERIOR_F01');
  const canopy=new THREE.Mesh(cube,new THREE.MeshPhysicalMaterial({
    color:0x34828c,metalness:0.42,roughness:0.23,clearcoat:1
  }));
  canopy.scale.set(32,0.46,8);
  canopy.position.set(0,4.85,52);
  entry.add(canopy);
  const beams=[];
  for(const x of [-14,14]) {
    beams.push([x,2.5,54.6,0.42,5,0.42]);
    beams.push([x,5.2,52,0.38,0.38,8.2]);
  }
  batch(entry,cube,trim,beams);
  const lettering=document.createElement('canvas');
  lettering.width=1024;lettering.height=128;
  const ctx=lettering.getContext('2d');
  ctx.fillStyle='#163442';ctx.fillRect(0,0,1024,128);
  ctx.fillStyle='#ffe5b6';ctx.font='600 77px "Microsoft YaHei",sans-serif';
  ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('深圳河套学院',512,64);
  const texture=new THREE.CanvasTexture(lettering);
  texture.colorSpace=THREE.SRGBColorSpace;
  const sign=new THREE.Mesh(new THREE.PlaneGeometry(26,2.8),new THREE.MeshBasicMaterial({map:texture}));
  sign.userData.signTexture=texture;
  sign.position.set(0,5.15,56.04);
  entry.add(sign);
  // 不同楼层的窗内照明形成夜间立面节奏，玻璃反光和原有窗框保持可见。
  const lightGlass=new THREE.MeshStandardMaterial({color:0xc5aa79,emissive:0x51371c,roughness:0.32,metalness:0.46});
  for(let n=1;n<=6;n++) {
    const floor=floors['FLOOR_0'+n];
    const lit=[];
    for(let bay=0;bay<36;bay++) {
      if((bay*7+n*5)%13>2 || (n===1 && bay>=14 && bay<=21)) continue;
      lit.push([-78+(bay+0.5)*156/36,2.2,48.09,3.86,1.65,0.04]);
    }
    batch(floor.getObjectByName('EXTERIOR_F0'+n),cube,lightGlass,lit);
  }
  const site=root.getObjectByName('SITE_BASE');
  for (const [width,depth,y] of [[184,124,-0.8],[187,127,-1.7]]) {
    const plinth=new THREE.Mesh(cube,new THREE.MeshStandardMaterial({color:0x172e41,metalness:0.46,roughness:0.5}));
    plinth.position.y=y-0.55;
    plinth.scale.set(width,1.1,depth);
    site.add(plinth);
    const corners=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,z])=>new THREE.Vector3(x*width/2,y,z*depth/2));
    site.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(corners),outline));
  }
}

// 巡检路线使用模型局部米制坐标，末段从走廊侧的门口进入房间。
export function patrolRoute(floorId) {
  const floor=BUILDING.floors.find(f=>f.id===floorId);
  const index={F01:0,F02:5,F03:1,F04:0,F05:6,F06:3}[floorId];
  const room=floor.rooms[index];
  const z=-room.cy;
  const corridor=Math.sign(z)*18;
  return {room,points:[[49,-17],[38,-17],[38,corridor],[room.cx,corridor],[room.cx,z]],
    stops:['东侧电梯厅',z>0?'南侧走廊':'北侧走廊',room.id+' '+room.name]};
}

export function createPatrolLayers(container, floors, points, onOpen) {
  const world = new THREE.Vector3();
  const buttons = points.map(p => {
    const floor=floors[p.floor];
    const anchor=p.node && floor.getObjectByName(p.node);
    const local=new THREE.Vector3(p.x || 0,2.6,-(p.y || 0));
    const button=document.createElement('button');
    button.className='model-pin '+p.layer;
    button.dataset.id=p.id;
    button.title=p.label;
    button.setAttribute('aria-label',p.label);
    button.innerHTML=p.icon;
    button.append(document.createTextNode(p.short));
    button.hidden=true;
    button.onclick=()=>onOpen(p);
    container.append(button);
    return {p,floor,anchor,local,button};
  });
  const route=new THREE.Group();
  const paint=new THREE.MeshBasicMaterial({color:0x36f9c3,depthTest:false,depthWrite:false,transparent:true});
  const arrowPaint=new THREE.MeshBasicMaterial({color:0xffdf96,depthTest:false,depthWrite:false,transparent:true});
  const segment=new THREE.BoxGeometry(1,0.24,1);
  const arrow=new THREE.ConeGeometry(0.95,2.5,3);
  arrow.rotateX(Math.PI/2);
  const stop=new THREE.CylinderGeometry(1.25,1.25,0.28,16);
  const badges=[];
  const projection=document.createElementNS('http://www.w3.org/2000/svg','svg');
  projection.classList.add('route-projection');
  projection.setAttribute('aria-hidden','true');
  projection.innerHTML='<polyline class="underlay"/><polyline class="trail"/><polyline class="direction"/>';
  container.prepend(projection);
  let vertices=[];
  let boundFloor;
  function buildRoute(floor) {
    route.clear();
    badges.forEach(b=>b.el.remove());
    badges.length=0;
    const {points,stops}=patrolRoute(floor.userData.floorId);
    vertices=points.map(([x,z])=>new THREE.Vector3(x,1.55,z));
    for(let i=1;i<vertices.length;i++) {
      const delta=vertices[i].clone().sub(vertices[i-1]);
      if(delta.length()<0.01) continue;
      const bar=new THREE.Mesh(segment,paint);
      bar.position.copy(vertices[i-1]).addScaledVector(delta,0.5);
      bar.scale.set(0.7,1,delta.length());
      bar.rotation.y=Math.atan2(delta.x,delta.z);
      bar.renderOrder=20;
      route.add(bar);
      const head=new THREE.Mesh(arrow,arrowPaint);
      head.position.copy(bar.position);
      head.rotation.y=bar.rotation.y;
      head.renderOrder=21;
      route.add(head);
    }
    [0,3,4].forEach((index,i)=>{
      const dot=new THREE.Mesh(stop,arrowPaint);
      dot.position.copy(vertices[index]);
      dot.renderOrder=22;
      route.add(dot);
      const el=document.createElement('span');
      el.className='route-stop';
      el.textContent=String(i+1);
      el.title=stops[i];
      container.append(el);
      badges.push({el,dot});
    });
    floor.add(route);
    route.updateWorldMatrix(true,true);
    boundFloor=floor;
  }
  return {
    update(camera,layers,selected,cutaway) {
      const floor=floors[selected];
      if(boundFloor!==floor) buildRoute(floor);
      route.visible=!!layers.route;
      projection.style.display=layers.itinerary && route.visible?'block':'none';
      if(layers.itinerary && route.visible) {
        const w=container.clientWidth,h=container.clientHeight;
        const coords=vertices.map(v=>{
          floor.localToWorld(world.copy(v)).project(camera);
          return [(world.x+1)*w/2,(1-world.y)*h/2].join(',');
        }).join(' ');
        for(const line of projection.children) line.setAttribute('points',coords);
      }
      for(const {dot,el} of badges) {
        dot.getWorldPosition(world).project(camera);
        el.hidden=!layers.itinerary || !route.visible || Math.abs(world.z)>1;
        el.style.left=(50+world.x*50)+'%';
        el.style.top=(50-world.y*50)+'%';
      }
      for(const {p,floor,anchor,local,button} of buttons) {
        button.hidden=!layers[p.layer] || (cutaway && p.floor!==selected);
        if(button.hidden) continue;
        if(anchor) anchor.getWorldPosition(world);
        else floor.localToWorld(world.copy(local));
        world.project(camera);
        button.hidden=Math.abs(world.x)>1 || Math.abs(world.y)>1 || Math.abs(world.z)>1;
        button.style.left=(50+world.x*50)+'%';
        button.style.top=(50-world.y*50)+'%';
      }
    },
    dispose() { projection.remove(); buttons.forEach(item=>item.button.remove()); badges.forEach(item=>item.el.remove()); }
  };
}
