/* =====================================================================
   Three.js GLB 查看器（真实三维：旋转 / 缩放 / 分层 / 拆解）
   模型：hetau_teaching_building.glb（地上 6 层，楼层与房间为独立节点）
   ===================================================================== */
import * as THREE from 'three';
import { OrbitControls } from '../vendor/three/jsm/controls/OrbitControls.js';
import { GLTFLoader } from '../vendor/three/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from '../vendor/three/jsm/environments/RoomEnvironment.js';

const FLOOR_KEYS = ['FLOOR_B1', 'FLOOR_01', 'FLOOR_02', 'FLOOR_03', 'FLOOR_04', 'FLOOR_05', 'FLOOR_06'];

export function createViewer(container, opts = {}) {
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x061423, 0.0007);

  const camera = new THREE.PerspectiveCamera(42, 1, 1, 4000);
  camera.position.set(150, 120, 190);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);

  // 程序化环境光照（PBR 反射，让玻璃与金属有质感）
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.minDistance = 40;
  controls.maxDistance = 900;
  controls.target.set(0, 20, 0);

  /* ---------------- 光照 ---------------- */
  const hemi = new THREE.HemisphereLight(0xbfe6ff, 0x0a1626, 2.0);
  scene.add(hemi);
  scene.add(new THREE.AmbientLight(0x9fd0ee, 0.55));

  const key = new THREE.DirectionalLight(0xffffff, 3.4);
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
  const groundMat = new THREE.MeshStandardMaterial({ color: 0x0d2233, roughness: 0.9, metalness: 0.08 });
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
  window.__sceneState = state;

  const loader = new GLTFLoader();
  const ready = new Promise((resolve, reject) => {
    loader.load('assets/hetau_teaching_building.glb', gltf => {
      const root = gltf.scene;
      root.traverse(o => {
        if (o.isMesh) {
          state.meshes++;
          const g = o.geometry;
          if (g && g.index) state.tris += g.index.count / 3;
          else if (g && g.attributes.position) state.tris += g.attributes.position.count / 3;
          o.castShadow = true; o.receiveShadow = true;
          if (o.material) {
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            mats.forEach(m => { m.envMapIntensity = 0.8; });
          }
        }
        if (FLOOR_KEYS.includes(o.name)) {
          state.floors[o.name] = o;
          state.floorIndex[o.name] = FLOOR_KEYS.indexOf(o.name);
          state.originalPos.set(o, o.position.clone());
        }
      });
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
    const r = renderer.domElement.getBoundingClientRect();
    pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    pointer.y = -((e.clientY - r.top) / r.height) * 2 + 1;
    ray.setFromCamera(pointer, camera);
    const hits = ray.intersectObjects(state.root ? state.root.children : [], true);
    if (!hits.length) return;
    let node = hits[0].object;
    let room = null, floor = null;
    while (node) {
      if (!room && /^ROOM_/.test(node.name)) room = node;
      if (!floor && FLOOR_KEYS.includes(node.name)) floor = node;
      node = node.parent;
    }
    if (floor) setSelected(floor.name);
    if (opts.onPick) opts.onPick({ room: room ? room.name : null, floor: floor ? floor.name : null });
  });

  function setSelected(floorName) {
    state.selected = floorName;
    Object.entries(state.floors).forEach(([name, obj]) => {
      const on = name === floorName;
      obj.traverse(o => {
        if (!o.isMesh || !o.material) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach(m => {
          if (!m.userData.__baseEmissive) {
            m.userData.__baseEmissive = m.emissive ? m.emissive.clone() : null;
            m.userData.__baseColor = m.color ? m.color.clone() : null;
          }
          if (m.emissive) {
            if (on) m.emissive.setHex(0x1c6f9a);
            else if (m.userData.__baseEmissive) m.emissive.copy(m.userData.__baseEmissive);
          }
        });
      });
      const lift = state.explode ? state.explodeAmount : 0;
      const base = state.originalPos.get(obj);
      if (base) {
        obj.position.y = base.y + state.floorIndex[name] * lift + (on && lift === 0 ? 1.2 : 0);
      }
    });
    if (opts.onSelect) opts.onSelect(floorName);
  }

  function frame() {
    if (!state.root) return;
    const box = new THREE.Box3().setFromObject(state.root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    const dist = maxDim / (2 * Math.tan((Math.PI * camera.fov) / 360)) * 1.16;
    camera.position.set(center.x + dist * 0.44, center.y + dist * 0.40, center.z + dist * 0.70);
    controls.target.copy(center);
    controls.update();
  }

  function setExplode(on) {
    state.explode = on;
    state.explodeAmount = on ? 7.5 : 0;
    Object.entries(state.floors).forEach(([name, obj]) => {
      const base = state.originalPos.get(obj);
      if (base) obj.position.y = base.y + state.floorIndex[name] * state.explodeAmount;
    });
    frame();
  }

  /* ---------------- 渲染循环 ---------------- */
  let raf = 0, alive = true;
  const resize = () => {
    const w = container.clientWidth || 1, h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  const clock = new THREE.Clock();
  const tick = () => {
    if (!alive) return;
    raf = requestAnimationFrame(tick);
    const t = clock.getElapsedTime();
    ring.material.opacity = 0.18 + Math.sin(t * 1.2) * 0.08;
    fill.intensity = 0.45 + Math.sin(t * 0.9) * 0.12;
    controls.update();
    renderer.render(scene, camera);
  };
  tick();

  return {
    ready,
    state,
    setSelected,
    setExplode,
    dispose() {
      alive = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      scene.traverse(o => {
        if (o.isMesh) {
          o.geometry?.dispose?.();
          const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
          mats.forEach(m => { Object.values(m).forEach(v => v?.isTexture && v.dispose?.()); m.dispose?.(); });
        }
      });
      renderer.domElement.remove();
    },
    resetCamera() { frame(); },
    setAutoRotate(on) { controls.autoRotate = !!on; controls.autoRotateSpeed = 0.8; },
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
