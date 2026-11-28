/* =====================================================================
   Three.js GLB 查看器（真实三维：旋转 / 缩放 / 分层 / 拆解）
   模型：hetau_teaching_building.glb（地上 6 层，楼层与房间为独立节点）
   ===================================================================== */
import * as THREE from 'three';
import { OrbitControls } from '../vendor/three/jsm/controls/OrbitControls.js';
import { GLTFLoader } from '../vendor/three/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from '../vendor/three/jsm/environments/RoomEnvironment.js';

import { finishArchitecture, createPatrolLayers } from './model-display.js';
import { BUILDING } from './building.js';

const roomNames = new Map(BUILDING.floors.flatMap(f=>f.rooms.map(r=>[r.id,r.name])));
const FLOOR_KEYS = ['FLOOR_B1', 'FLOOR_01', 'FLOOR_02', 'FLOOR_03', 'FLOOR_04', 'FLOOR_05', 'FLOOR_06'];

export function createViewer(container, opts = {}) {
  let raf = 0, alive = true;
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x061626, 0.0019);

  const camera = new THREE.PerspectiveCamera(42, 1, 1, 4000);
  camera.position.set(150, 120, 190);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);

  // 程序化环境光照（PBR 反射，让玻璃与金属有质感）
  const pmrem = new THREE.PMREMGenerator(renderer);
  const studio = new RoomEnvironment();
  const environment = pmrem.fromScene(studio, 0.04);
  scene.environment = environment.texture;
  studio.dispose();
  pmrem.dispose();

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.minDistance = 40;
  controls.maxDistance = 900;
  controls.target.set(0, 20, 0);

  /* ---------------- 光照 ---------------- */
  const hemi = new THREE.HemisphereLight(0xbfe6ff, 0x0a1626, 1.4);
  scene.add(hemi);
  scene.add(new THREE.AmbientLight(0x9fd0ee, 0.55));

  const key = new THREE.DirectionalLight(0xfff5e8, 2.5);
  key.position.set(120, 220, 140);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 10;
  key.shadow.camera.far = 900;
  const d = 260;
  key.shadow.camera.left = -d; key.shadow.camera.right = d;
  key.shadow.camera.top = d; key.shadow.camera.bottom = -d;
  scene.add(key);

  const rim = new THREE.DirectionalLight(0x5fc0ff, 1.9);
  rim.position.set(-180, 90, -160);
  scene.add(rim);

  const fill = new THREE.PointLight(0x8fe6ff, 1.1, 1200);
  fill.position.set(0, 40, 0);
  scene.add(fill);

  /* ---------------- 地面 ---------------- */
  const groundMat = new THREE.MeshStandardMaterial({ color: 0x061421, roughness: 1, metalness: 0, envMapIntensity: 0.08 });
  const ground = new THREE.Mesh(new THREE.CircleGeometry(600, 64), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -5;
  ground.receiveShadow = true;
  scene.add(ground);

  const grid = new THREE.GridHelper(900, 60, 0x1d5b86, 0x10314a);
  grid.position.y = -4.9;
  grid.material.transparent = true;
  grid.material.opacity = 0.45;
  scene.add(grid);

  // 楼宇轮廓光带（示意）
  const ringGeo = new THREE.RingGeometry(150, 152, 96);
  const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0x2ad1e8, transparent: true, opacity: 0.28, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = -4.8;
  scene.add(ring);

  /* ---------------- 加载模型 ---------------- */
  const state = {
    floors: {},           // name -> Object3D
    floorIndex: {},       // name -> 0..6
    selected: 'FLOOR_03',
    explode: opts.explode ? 1 : 0,
    explodeAmount: 0,
    meshes: 0, tris: 0,
    loaded: false,
    originalPos: new Map()
  };
  const highlighted = new Map();
  const originals = new Map();

  let patrol, cutaway = false;
  const layers = {};
  const tooltip = document.createElement('div');
  tooltip.className = 'model-room-tip';
  tooltip.hidden = true;
  container.append(tooltip);
  const hoverPlate = new THREE.Mesh(new THREE.PlaneGeometry(1,1),
    new THREE.MeshBasicMaterial({color:0x23e3d3,transparent:true,opacity:0.34,depthWrite:false}));
  hoverPlate.rotation.x=-Math.PI/2;
  hoverPlate.visible=false;
  scene.add(hoverPlate);
  let hovered=null;
  const loader = new GLTFLoader();
  const ready = new Promise((resolve, reject) => {
    loader.load('assets/hetau_teaching_building.glb', gltf => {
      const root = gltf.scene;
      if (!alive) {
        releaseObjects(root);
        reject(new Error('查看器已关闭'));
        return;
      }
      root.traverse(o => {
        if (o.isMesh) {
          state.meshes++;
          const g = o.geometry;
          if (g && g.index) state.tris += g.index.count / 3;
          else if (g && g.attributes.position) state.tris += g.attributes.position.count / 3;
          o.castShadow = true; o.receiveShadow = true;
          if (o.material) {
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            mats.forEach(m => { m.envMapIntensity = 0.86;
              if (m.name === 'Glazing') {
                m.color.setHex(0x275778); m.metalness=0.57; m.roughness=0.16;
              }
              if (m.name === 'PV') m.color.setHex(0x193956);
              if (m.name === 'Roof') m.color.setHex(0x718996);
              if (m.name === 'Spandrel') m.color.setHex(0x284455); });
          }
        }
        if (FLOOR_KEYS.includes(o.name)) {
          state.floors[o.name] = o;
          state.floorIndex[o.name] = FLOOR_KEYS.indexOf(o.name);
          state.originalPos.set(o, o.position.clone());
        }
      });
      finishArchitecture(root,state.floors);
      if (opts.points) patrol=createPatrolLayers(container,state.floors,opts.points,opts.onOpen);
      const box = new THREE.Box3().setFromObject(root);
      const c = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      root.position.sub(new THREE.Vector3(c.x, box.min.y, c.z));
      scene.add(root);
      camera.position.set(size.x * 1.05, size.y * 1.15, size.z * 1.5);
      controls.target.set(0, size.y * 0.42, 0);
      controls.update();
      state.root = root;
      state.size = size;
      state.loaded = true;
      renderer.shadowMap.needsUpdate = true;
      frame();
      resolve({ tris: Math.round(state.tris), meshes: state.meshes, size });
    }, undefined, err => reject(err));
  });

  /* ---------------- 交互 ---------------- */
  const ray = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let downXY = null;
  renderer.domElement.addEventListener('pointerdown', e => { downXY = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', e => {
    if (!downXY) return;
    const moved = Math.hypot(e.clientX - downXY[0], e.clientY - downXY[1]);
    downXY = null;
    if (moved > 5) return;
    const {room,floor}=pick(e);
    if (floor) setSelected(floor.name);
    if (opts.onPick) opts.onPick({ room: room ? room.name : null, floor: floor ? floor.name : null });
  });

  function pick(e) {
    const r = renderer.domElement.getBoundingClientRect();
    pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    pointer.y = -((e.clientY - r.top) / r.height) * 2 + 1;
    ray.setFromCamera(pointer, camera);
    const candidates = cutaway ? state.floors[state.selected].children.filter(o=>o.userData.roomId) : state.root?.children || [];
    const hits = ray.intersectObjects(candidates, true);
    if (!hits.length) return {};
    let node = hits[0].object;
    let room = null, floor = null;
    while (node) {
      if (!room && node.userData.roomId) room = node;
      if (!floor && FLOOR_KEYS.includes(node.name)) floor = node;
      node = node.parent;
    }
    // 在外立面上按该层房间的水平范围定位，避免误选后方或相邻楼层。
    if (!room && floor?.name===state.selected && Math.abs(hits[0].face?.normal.y || 0)<0.45) {
      const local=floor.worldToLocal(hits[0].point.clone());
      const level=BUILDING.floors.find(f=>f.id===floor.userData.floorId);
      const match=level?.rooms.find(r=>Math.abs(local.x-r.cx)<=r.w/2+1.4 && Math.abs(local.z+r.cy)<=r.d/2+1.4);
      if(match) room=floor.getObjectByName('ROOM_'+match.id.replace('-','_'));
    }
    return {room,floor};
  }

  function clearHover() {
    hovered=null;
    tooltip.hidden=true;
    hoverPlate.visible=false;
    refresh();
  }
  renderer.domElement.addEventListener('pointermove', e=>{
    if (!state.loaded || e.buttons || e.pointerType==='touch') { if(hovered) clearHover(); return; }
    const {room,floor}=pick(e);
    if (!room || floor?.name!==state.selected) { if(hovered) clearHover(); return; }
    if (hovered!==room) {
      hovered=room;
      const id=room.userData.roomId;
      const category={LAB:'实验室',CLASSROOM:'教室',OFFICE:'办公室',MEETING:'会议室',COMMON:'公共活动室'};
      tooltip.textContent=id+' · '+(roomNames.get(id)||category[room.userData.roomType]||'房间');
      const bounds=new THREE.Box3().setFromObject(room);
      bounds.getCenter(hoverPlate.position);
      hoverPlate.position.y=bounds.min.y+0.12;
      hoverPlate.scale.set(bounds.max.x-bounds.min.x,bounds.max.z-bounds.min.z,1);
      hoverPlate.visible=true;
      tooltip.hidden=false;
      refresh();
    }
    const rect=container.getBoundingClientRect();
    const x=(e.clientX-rect.left)*container.clientWidth/rect.width;
    const y=(e.clientY-rect.top)*container.clientHeight/rect.height;
    tooltip.style.left=Math.max(4,Math.min(x+12,container.clientWidth-tooltip.offsetWidth-4))+'px';
    tooltip.style.top=Math.max(4,y-tooltip.offsetHeight-6)+'px';
  });
  renderer.domElement.addEventListener('pointerleave',clearHover);
  renderer.domElement.addEventListener('pointercancel',()=>{downXY=null;clearHover();});

  function showInterior(floorName) {
    if(!state.loaded) return;
    setSelected(floorName);
    cutaway=true;
    for(const [name,floor] of Object.entries(state.floors)) {
      floor.visible=name===floorName;
      floor.getObjectByName('EXTERIOR_'+floor.userData.floorId).visible=false;
    }
    state.root.getObjectByName('SITE_BASE').visible=false;
    const floor=state.floors[floorName];
    floor.getWorldPosition(controls.target);
    const k=Math.max(1,1.38/camera.aspect);
    camera.position.copy(controls.target).add(new THREE.Vector3(22,165,98).multiplyScalar(k));
    controls.update();
    clearHover();
    renderer.shadowMap.needsUpdate=true;
    container.dataset.floor=floor.userData.floorId;
  }

  function showExterior() {
    if(!state.loaded) return;
    cutaway=false;
    for(const floor of Object.values(state.floors)) {
      floor.visible=true;
      floor.getObjectByName('EXTERIOR_'+floor.userData.floorId).visible=true;
    }
    state.root.getObjectByName('SITE_BASE').visible=true;
    delete container.dataset.floor;
    renderer.shadowMap.needsUpdate=true;
    clearHover();
  }

  function setSelected(floorName) {
    const floor = state.floors[floorName];
    if (!floor) return;
    if(hovered) clearHover();
    for (const [mesh, material] of originals) mesh.material = material;
    originals.clear();
    floor.traverse(mesh => {
      if (!mesh.isMesh) return;
      originals.set(mesh, mesh.material);
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(accent) : accent(mesh.material);
    });
    state.selected = floorName;
    refresh();
    if (opts.onSelect) opts.onSelect(floorName);
  }

  function accent(material) {
    if (!highlighted.has(material)) {
      const copy = material.clone();
      copy.emissive?.setHex(0x126787);
      highlighted.set(material, copy);
    }
    return highlighted.get(material);
  }

  function frame() {
    if (!state.root) return;
    const box = new THREE.Box3().setFromObject(state.root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    const dist = maxDim / (2 * Math.tan((Math.PI * camera.fov) / 360)) * 1.16 / Math.min(1, camera.aspect);
    camera.position.set(center.x + dist * 0.44, center.y + dist * 0.40, center.z + dist * 0.70);
    controls.target.copy(center);
    refresh();
    controls.update();
  }

  function setExplode(on) {
    showExterior();
    state.explode = on;
    state.explodeAmount = on ? 7.5 : 0;
    Object.entries(state.floors).forEach(([name, obj]) => {
      const base = state.originalPos.get(obj);
      if (base) obj.position.y = base.y + state.floorIndex[name] * state.explodeAmount;
    });
    renderer.shadowMap.needsUpdate = true;
    frame();
  }

  /* ---------------- 渲染循环 ---------------- */
  const resize = () => {
    const w = container.clientWidth || 1, h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    refresh();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  function refresh() {
    if (!alive || raf || document.hidden) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!container.clientWidth || !container.clientHeight) return;
      controls.update();
      patrol?.update(camera,layers,state.selected,cutaway);
      renderer.render(scene, camera);
      if (controls.autoRotate) refresh();
    });
  }
  controls.addEventListener('change', refresh);
  document.addEventListener('visibilitychange', refresh);

  function releaseObjects(group) {
    const materials = new Set();
    const geometries = new Set();
    group.traverse(o => {
      if (o.geometry) geometries.add(o.geometry);
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => materials.add(m));
    });
    geometries.forEach(g => g.dispose());
    materials.forEach(m => m.dispose());
  }

  return {
    ready,
    state,
    setSelected,
    showInterior,
    setLayers(values) {Object.assign(layers,values);refresh();},
    setExplode,
    refresh,
    zoom(factor) {
      const offset = camera.position.clone().sub(controls.target);
      offset.setLength(THREE.MathUtils.clamp(offset.length() * factor, controls.minDistance, controls.maxDistance));
      camera.position.copy(controls.target).add(offset);
      controls.update();
    },
    dispose() {
      alive = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      document.removeEventListener('visibilitychange', refresh);
      for (const [mesh, original] of originals) mesh.material = original;
      highlighted.forEach(material => material.dispose());
      releaseObjects(scene);
      scene.traverse(o=>{ if(o.userData.signTexture) o.userData.signTexture.dispose(); });
      environment.dispose();
      key.shadow.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      patrol?.dispose();
      tooltip.remove();
      renderer.domElement.remove();
    },
    resetCamera() { showExterior(); frame(); },
    setAutoRotate(on) { controls.autoRotate = !!on; controls.autoRotateSpeed = 0.8; refresh(); },
    frame,
    lookAtFloor(floorName) {
      const idx = state.floorIndex[floorName];
      const s = state.size || { y: 32 };
      const y = (idx / 6) * s.y + state.floorIndex[floorName] * (state.explode ? state.explodeAmount : 0);
      controls.target.set(0, y, 0);
      controls.update();
    }
  };
}
