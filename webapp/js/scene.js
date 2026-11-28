/* =====================================================================
   中央三维视口：楼层选择 / 视图切换 / 缩放平移 / 热点 / 工具栏
   ===================================================================== */
import { hydrateIcons, icon } from './icons.js';
import { $, $$, h, modal, drawer, toast, ringSet } from './ui.js';
import { FLOORS, CAMERAS, ROBOTS, PEOPLE, AI_CASE } from './data.js';
import { BUILDING } from './building.js';

/* 热点（相对场景卡片左上角，坐标取自效果图标注位置） */
const MARKERS = [
  { id: 'F03-R01', kind: 'room', left: 250, top: 246, w: 112, h: 46 },
  { id: 'F03-R02', kind: 'room', left: 408, top: 250, w: 124, h: 48 },
  { id: 'F03-R03', kind: 'room', left: 588, top: 246, w: 112, h: 46 },
  { id: 'R-01', kind: 'robot', left: 508, top: 280, w: 192, h: 100 }
];

/* 各楼层在效果图中的高度位置（用于聚光遮罩） */
const FLOOR_Y = { F6: 116, F5: 180, F4: 246, F3: 312, F2: 378, F1: 444 };

/* 开关型图层标记 */
const PINS = {
  cameras: [
    { id: 'C01-F1-大厅', x: 236, y: 486, tone: 'cyan' },
    { id: 'C08-F3-走廊', x: 452, y: 338, tone: 'cyan' },
    { id: 'C12-F3-R02', x: 300, y: 344, tone: 'red' },
    { id: 'C18-F4-实验区', x: 618, y: 252, tone: 'cyan' }
  ],
  robots: [
    { id: 'R-01', x: 522, y: 300, tone: 'green' },
    { id: 'R-02', x: 648, y: 372, tone: 'green' }
  ],
  guards: [
    { id: 'G-01', x: 566, y: 262, tone: 'blue' },
    { id: 'G-02', x: 344, y: 356, tone: 'blue' },
    { id: 'G-03', x: 604, y: 196, tone: 'blue' }
  ]
};

export const scene = {
  state: null,
  cam: { s: 1, tx: 0, ty: 0 },
  resetView() { this.applyCam(1, 0, 0, true); },
  onFloorChange() {},
  applyCam() {}
};

export function initScene(state, api) {
  scene.state = state;
  scene.api = api;

  const card = $('#cardScene');
  const img = $('#sceneImg');
  const hot = $('#hotspots');

  /* ---------- 相机容器：图片与热点一起缩放 ---------- */
  const camWrap = h('div', { class: 'scene-cam', id: 'sceneCam' });
  camWrap.style.cssText = 'position:absolute;inset:0;z-index:1;transform-origin:50% 50%;transition:transform .22s cubic-bezier(.2,.8,.3,1)';
  card.insertBefore(camWrap, img);
  camWrap.appendChild(img);
  camWrap.appendChild(hot);

  /* 巡检路线流光（贴合效果图中的巡检路径） */
  const routeGlow = $('#routeGlow');
  routeGlow.innerHTML = `<svg viewBox="0 0 803 578" preserveAspectRatio="none">
      <polyline class="rg-line" points="206,352 300,342 404,331 500,325 574,321 652,316"/>
    </svg>`;
  camWrap.appendChild(routeGlow);

  const applyCam = (s, tx, ty, instant = false) => {
    const st = scene.cam;
    st.s = Math.min(2.4, Math.max(1, s));
    const lim = 300 * (st.s - 1) + 60;
    st.tx = Math.max(-lim, Math.min(lim, tx));
    st.ty = Math.max(-lim * 0.7, Math.min(lim * 0.7, ty));
    if (instant) camWrap.style.transition = 'none';
    camWrap.style.transform = `translate(${st.tx}px, ${st.ty}px) scale(${st.s})`;
    if (instant) requestAnimationFrame(() => { camWrap.style.transition = ''; });
    const needle = $('#compass .needle');
    if (needle) needle.style.transform = `rotate(${(-st.tx / 6).toFixed(1)}deg)`;
  };
  scene.applyCam = applyCam;
  scene.resetView = () => { applyCam(1, 0, 0); toast('已复位到全局视角', 'ok', 1400); };

  /* ---------- 拖动 / 滚轮 ---------- */
  let dragging = false, sx = 0, sy = 0, stx = 0, sty = 0;
  card.addEventListener('pointerdown', e => {
    if (e.target.closest('button,.hs,.view-tabs,.floor-panel,.scene-tools,.obj-pop,.scene-ctrl')) return;
    dragging = true; sx = e.clientX; sy = e.clientY; stx = scene.cam.tx; sty = scene.cam.ty;
    card.style.cursor = 'grabbing';
  });
  window.addEventListener('pointermove', e => {
    if (!dragging) return;
    applyCam(scene.cam.s, stx + (e.clientX - sx), sty + (e.clientY - sy));
  });
  window.addEventListener('pointerup', () => { dragging = false; card.style.cursor = ''; });
  card.addEventListener('wheel', e => {
    if (e.target.closest('.floor-panel,.scene-tools,.obj-pop')) return;
    e.preventDefault();
    applyCam(scene.cam.s * (e.deltaY < 0 ? 1.12 : 0.89), scene.cam.tx, scene.cam.ty);
  }, { passive: false });

  $('#zoomIn').onclick = () => applyCam(scene.cam.s * 1.18, scene.cam.tx, scene.cam.ty);
  $('#zoomOut').onclick = () => applyCam(scene.cam.s * 0.85, scene.cam.tx, scene.cam.ty);
  $('#viewReset').onclick = () => scene.resetView();
  $('#compass').onclick = () => { applyCam(1, 0, 0); toast('已复位为正北视角', 'ok', 1300); };

  /* ---------- 楼层面板 ---------- */
  const fpList = $('#fpList');
  fpList.innerHTML = FLOORS.map(f => `
    <div class="fp-item${f.id === state.floor ? ' active' : ''}" data-floor="${f.id}">
      <span class="fp-id">${f.id}</span><span class="fp-name">${f.zone}</span>
      <i class="fp-dot ${f.state !== 'clear' ? f.state : ''}"></i>
    </div>`).join('');
  fpList.addEventListener('click', e => {
    const it = e.target.closest('.fp-item');
    if (it) api.selectFloor(it.dataset.floor);
  });
  $('#fpToggle').onclick = () => {
    const p = $('#floorPanel');
    p.classList.toggle('collapsed');
  };

  /* ---------- 楼层聚焦 ---------- */
  scene.onFloorChange = (id) => {
    $$('.fp-item').forEach(el => el.classList.toggle('active', el.dataset.floor === id));
    const focus = $('#floorFocus');
    if (id === 'F3') { focus.hidden = true; }
    else {
      focus.hidden = false;
      focus.style.setProperty('--fy', FLOOR_Y[id] + 'px');
      focus.dataset.label = `${id} · ${(FLOORS.find(f => f.id === id) || {}).zone || ''}`;
    }
    if (state.view === 'plan') renderPlan(id);
    if (state.view === 'chart') renderCharts(id);
    hidePop();
  };

  /* ---------- 视图切换 ---------- */
  $$('#viewTabs .vt').forEach(btn => btn.onclick = () => setView(btn.dataset.view));

  function setView(v) {
    state.view = v;
    $$('#viewTabs .vt').forEach(b => b.classList.toggle('active', b.dataset.view === v));
    const card = $('#cardScene');
    const alt = $('#sceneAlt');
    if (v === 'model') {
      card.classList.remove('alt-view');
      alt.hidden = true;
    } else {
      card.classList.add('alt-view');
      alt.hidden = false;
      if (v === 'plan') renderPlan(state.floor); else renderCharts(state.floor);
    }
    hidePop();
  }
  scene.setView = setView;

  /* ---------- 平面图 ---------- */
  function renderPlan(floorId) {
    const alt = $('#sceneAlt');
    const fl = BUILDING.floors.find(f => f.id === floorId) || BUILDING.floors[3];
    const W = BUILDING.extent.w, D = BUILDING.extent.d;
    const stateOf = r => {
      if (r.id === 'F03-R02') return 'abnormal';
      if (r.id === 'F04-R01') return 'warning';
      if (fl.id === 'F03' && r.id === 'F03-R01') return 'inspecting';
      if (fl.id === 'F04' && r.id === 'F04-R02') return 'inspecting';
      return 'clear';
    };
    const rooms = fl.rooms.map(r => {
      const x0 = Math.max(-W / 2, r.cx - r.w / 2), x1 = Math.min(W / 2, r.cx + r.w / 2);
      const y0 = Math.max(-D / 2, r.cy - r.d / 2), y1 = Math.min(D / 2, r.cy + r.d / 2);
      return { ...r, x: x0, y: y0, rw: x1 - x0, rd: y1 - y0 };
    });
    alt.innerHTML = `
      <div class="plan-head">
        <b>${fl.id} · ${fl.zone}</b>
        <span>房间 ${fl.rooms.length} 间 · 示意布局（isSchematic = true）</span>
      </div>
      <div class="plan-wrap">
        <svg class="plan-svg" viewBox="-84 -57 168 114" preserveAspectRatio="xMidYMid meet">
          <rect x="${-W / 2}" y="${-D / 2}" width="${W}" height="${D}" fill="rgba(10,32,54,.55)" stroke="rgba(110,200,240,.55)" stroke-width="0.7"/>
          <rect class="plan-corridor" x="-40" y="-21.25" width="80" height="42.5"/>
          <text x="0" y="-0.5" class="plan-label" text-anchor="middle" style="font-size:3.6px;opacity:.6">中央走廊</text>
          ${rooms.map(r => `
            <g class="plan-room-g" data-room="${r.id}">
              <rect class="plan-room ${stateOf(r)}" x="${r.x}" y="${r.y}" width="${r.rw}" height="${r.rd}"/>
              <text class="plan-label" x="${r.x + 1.4}" y="${r.y + 5}" style="font-size:4px">${r.id}</text>
              <text class="plan-label" x="${r.x + 1.4}" y="${r.y + 9.4}" style="font-size:3.3px;opacity:.72">${r.name}</text>
            </g>`).join('')}
          ${(fl.cameraAnchors || []).map(a => `
            <g><circle cx="${a.position.x}" cy="${a.position.y}" r="1.9" fill="rgba(111,230,255,.18)" stroke="#6fe6ff" stroke-width="0.5"/>
            <circle cx="${a.position.x}" cy="${a.position.y}" r="0.7" fill="#6fe6ff"/></g>`).join('')}
        </svg>
      </div>
      <div class="plan-legend">
        <span><i style="background:#12603f;border:1px solid #3adc96"></i>正常</span>
        <span><i style="background:#1e6ba0;border:1px solid #6fd8ff"></i>巡检中</span>
        <span><i style="background:#7a5a12;border:1px solid #ffc73f"></i>预警</span>
        <span><i style="background:#8e1f2d;border:1px solid #ff6473"></i>异常</span>
        <span><i style="background:#6fe6ff;border-radius:50%"></i>摄像头锚点</span>
      </div>`;
    alt.querySelectorAll('.plan-room-g').forEach(g => {
      g.addEventListener('click', () => {
        const r = fl.rooms.find(x => x.id === g.dataset.room);
        openRoomCard({ ...r, floor: fl.id }, 'plan');
      });
    });
    hydrateIcons(alt);
  }

  /* ---------- 数据视图 ---------- */
  function renderCharts(floorId) {
    const alt = $('#sceneAlt');
    const bars = FLOORS.map(f => ({ k: f.id, v: f.progress, s: f.state }));
    const maxW = 200;
    const trend = [2, 4, 3, 6, 5, 8, 4, 7, 3, 5, 6, 4, 9, 5, 3];
    alt.innerHTML = `
      <div class="chart-wrap">
        <div class="chart-box">
          <h4>${icon('chart2')} 楼层巡检完成率 <em>%</em></h4>
          <svg viewBox="0 0 240 120" preserveAspectRatio="none">
            ${bars.map((b, i) => `
              <text x="4" y="${14 + i * 18}" fill="#9fc3dd" font-size="8">${b.k}</text>
              <rect x="24" y="${6 + i * 18}" width="${maxW * 0.74}" height="7" rx="3.5" fill="rgba(30,70,110,.7)"/>
              <rect x="24" y="${6 + i * 18}" width="${maxW * 0.74 * b.v / 100}" height="7" rx="3.5"
                fill="${b.s === 'abnormal' ? '#ff5566' : b.s === 'warning' ? '#ffc73f' : '#25e08c'}"/>
              <text x="${24 + maxW * 0.74 + 4}" y="${13 + i * 18}" fill="#dff0ff" font-size="8">${b.v}%</text>`).join('')}
          </svg>
        </div>
        <div class="chart-box">
          <h4>${icon('analytics')} 今日事件量（按小时） <em>条</em></h4>
          <svg viewBox="0 0 240 120" preserveAspectRatio="none">
            ${trend.map((v, i) => {
              const x = 6 + i * 15.4, hgt = v * 7;
              return `<rect x="${x}" y="${100 - hgt}" width="10" height="${hgt}" rx="2" fill="url(#g1)"/>
                      <text x="${x + 5}" y="112" fill="#6f93b0" font-size="6.5" text-anchor="middle">${i + 8}h</text>`;
            }).join('')}
            <defs><linearGradient id="g1" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stop-color="#7fe3ff"/><stop offset="1" stop-color="#1b6fb5"/></linearGradient></defs>
          </svg>
        </div>
        <div class="chart-box">
          <h4>${icon('merge')} 事件来源分布 <em>今日</em></h4>
          <svg viewBox="0 0 240 120">
            <circle cx="62" cy="60" r="40" fill="none" stroke="rgba(40,90,130,.6)" stroke-width="16"/>
            <circle cx="62" cy="60" r="40" fill="none" stroke="#25e08c" stroke-width="16"
              stroke-dasharray="94 251" transform="rotate(-90 62 60)"/>
            <circle cx="62" cy="60" r="40" fill="none" stroke="#ffc73f" stroke-width="16"
              stroke-dasharray="63 251" stroke-dashoffset="-94" transform="rotate(-90 62 60)"/>
            <circle cx="62" cy="60" r="40" fill="none" stroke="#7fe3ff" stroke-width="16"
              stroke-dasharray="63 251" stroke-dashoffset="-157" transform="rotate(-90 62 60)"/>
            <circle cx="62" cy="60" r="40" fill="none" stroke="#ff5566" stroke-width="16"
              stroke-dasharray="31 251" stroke-dashoffset="-220" transform="rotate(-90 62 60)"/>
            <text x="62" y="57" fill="#fff" font-size="14" text-anchor="middle">26</text>
            <text x="62" y="70" fill="#8fb3cf" font-size="7" text-anchor="middle">事件总数</text>
            ${[['视频', '#7fe3ff', 10], ['红外', '#ffc73f', 6], ['机器人', '#25e08c', 7], ['人工', '#ff5566', 3]].map(([n, c, v], i) =>
              `<rect x="122" y="${28 + i * 18}" width="8" height="8" fill="${c}" rx="2"/>
               <text x="135" y="${36 + i * 18}" fill="#cfe4f4" font-size="9">${n} ${v}</text>`).join('')}
          </svg>
        </div>
        <div class="chart-box">
          <h4>${icon('clock')} 处置时长（分钟） <em>近 7 天</em></h4>
          <svg viewBox="0 0 240 120" preserveAspectRatio="none">
            <polyline points="10,70 44,52 78,60 112,38 146,44 180,30 214,36" fill="none" stroke="#7fe3ff" stroke-width="2"/>
            ${[[10, 70], [44, 52], [78, 60], [112, 38], [146, 44], [180, 30], [214, 36]].map(([x, y]) =>
              `<circle cx="${x}" cy="${y}" r="2.6" fill="#0b2237" stroke="#7fe3ff" stroke-width="1.6"/>`).join('')}
            <line x1="6" y1="100" x2="234" y2="100" stroke="rgba(80,150,200,.35)"/>
            ${['一', '二', '三', '四', '五', '六', '日'].map((d, i) =>
              `<text x="${10 + i * 34}" y="112" fill="#6f93b0" font-size="7" text-anchor="middle">${d}</text>`).join('')}
          </svg>
        </div>
      </div>`;
    hydrateIcons(alt);
  }

  /* ---------- 热点 ---------- */
  const fix = FLOORS.find(f => f.id === 'F3');
  hot.innerHTML = MARKERS.map(m => {
    if (m.kind === 'room') {
      const room = roomOf(m.id);
      return `<div class="hs tip" data-kind="room" data-id="${m.id}" data-tip="${m.id} · ${room.name}"
        style="left:${m.left}px;top:${m.top}px;width:${m.w}px;height:${m.h}px"></div>`;
    }
    return `<div class="hs tip" data-kind="robot" data-id="${m.id}" data-tip="巡检机器人 R-01 · F3 复核中"
      style="left:${m.left}px;top:${m.top}px;width:${m.w}px;height:${m.h}px">
      <span class="hs-pulse"></span></div>`;
  }).join('');

  hot.addEventListener('click', e => {
    const hs = e.target.closest('.hs'); if (!hs) return;
    if (hs.dataset.kind === 'room') openRoomCard(roomOf(hs.dataset.id), 'marker', hs);
    else {
      const r = ROBOTS.find(x => x.id === hs.dataset.id);
      api.openRobot ? api.openRobot(r.id) : toast('机器人详情', 'info');
    }
  });
  // 机器人热点交给 app 的 drawer
  hot.addEventListener('click', e => {
    const hs = e.target.closest('.hs'); if (!hs || hs.dataset.kind !== 'robot') return;
    import('./app.js').then(m => m.openRobot(hs.dataset.id));
  });

  function roomOf(id) {
    for (const f of BUILDING.floors) {
      const r = f.rooms.find(x => x.id === id);
      if (r) return { ...r, floor: f.id };
    }
    return { id, name: '房间', floor: 'F03' };
  }
  scene.roomOf = roomOf;

  /* ---------- 房间浮层 ---------- */
  const pop = $('#objPop');
  function hidePop() { pop.hidden = true; $$('.hs').forEach(x => x.classList.remove('selected')); }
  scene.hidePop = hidePop;

  function openRoomCard(room, from, anchorEl) {
    if (!room) return;
    $$('.hs').forEach(x => x.classList.toggle('selected', x.dataset.id === room.id));
    const cam = CAMERAS.find(c => c.id === 'C12-F3-R02');
    const isAb = room.id === 'F03-R02';
    const f = FLOORS.find(x => x.id === (room.floor || 'F3'));
    pop.hidden = false;
    pop.innerHTML = `
      <div class="op-hd">
        <b>${room.id}</b><span class="op-name">${room.name}</span>
        <button class="op-x" data-close-pop><span class="ic" data-icon="close"></span></button>
      </div>
      <div class="op-rows">
        <div><span>房间类型</span><b>${({ LAB: '实验室', OFFICE: '办公室', MEETING: '会议室', COMMON: '公共活动室', CLASSROOM: '教室' })[room.type] || '房间'}</b></div>
        <div><span>巡检状态</span><b class="${isAb ? 'bad' : 'ok'}">${isAb ? '异常 · 待人工确认' : '正常'}</b></div>
        <div><span>关联摄像头</span><b>${isAb ? 'C12-F3-R02' : 'C08-F3-走廊'}</b></div>
        <div><span>最近巡检</span><b>14:${isAb ? '25:18' : '18:42'} · ${isAb ? '李娜' : '自动巡检'}</b></div>
        ${isAb ? '<div><span>测温</span><b class="bad">42.3℃（阈值 38℃）</b></div>' : ''}
      </div>
      <div class="op-acts">
        <button class="btn btn-primary" data-op-cam>查看监控</button>
        <button class="btn" data-op-detail>详情</button>
      </div>`;
    hydrateIcons(pop);
    // 定位
    let left, top;
    if (anchorEl) {
      const r = anchorEl.getBoundingClientRect(), cr = card.getBoundingClientRect();
      left = (r.left - cr.left) / (cr.width / 803) + r.width / (cr.width / 803) + 8;
      top = (r.top - cr.top) / (cr.height / 578) - 20;
    } else {
      left = 300; top = 340;
    }
    if (left + 250 > 800) left = Math.max(6, left - 262);
    if (top + 190 > 570) top = Math.max(6, top - 170);
    pop.style.left = left + 'px'; pop.style.top = top + 'px';
    pop.querySelector('[data-close-pop]').onclick = hidePop;
    pop.querySelector('[data-op-cam]').onclick = () => api.openCamera(isAb ? 'C12-F3-R02' : 'C08-F3-走廊');
    pop.querySelector('[data-op-detail]').onclick = () => openRoomDetail(room);
  }
  scene.openRoomCard = openRoomCard;

  /* ---------- 工具栏 ---------- */
  $('#sceneTools').addEventListener('click', e => {
    const b = e.target.closest('.st-btn'); if (!b) return;
    const tool = b.dataset.tool;
    switch (tool) {
      case 'explode': openExplode(); break;
      case 'locate': openLocate(); break;
      case 'route': toggleTool(b, 'route'); break;
      case 'cameras': toggleTool(b, 'cameras'); break;
      case 'robots': toggleTool(b, 'robots'); break;
      case 'guards': toggleTool(b, 'guards'); break;
      case 'fusion': openFusion(); break;
    }
  });

  function toggleTool(btn, key) {
    const on = !btn.classList.contains('active');
    btn.classList.toggle('active', on);
    state.tools[key] = on;
    renderPins();
    const names = { route: '巡检路线', cameras: '摄像头点位', robots: '机器人位置', guards: '巡检人员位置' };
    toast(`${names[key]} 已${on ? '显示' : '隐藏'}`, 'ok', 1400);
  }
  scene.toggleTool = toggleTool;

  function renderPins() {
    $('#scenePins')?.remove();
    const on = state.tools;
    const html = [];
    if (on.cameras) PINS.cameras.forEach(p => html.push(pinHTML(p, 'cam')));
    if (on.robots) PINS.robots.forEach(p => html.push(pinHTML(p, 'robot')));
    if (on.guards) PINS.guards.forEach(p => html.push(pinHTML(p, 'guard')));
    if (!html.length) return;
    const wrap = h('div', { class: 'scene-pins', id: 'scenePins' }, html.join(''));
    wrap.style.cssText = 'position:absolute;inset:0;z-index:6;pointer-events:none';
    camWrap.appendChild(wrap);
    hydrateIcons(wrap);
    wrap.querySelectorAll('.pin').forEach(el => {
      el.style.pointerEvents = 'auto';
      el.onclick = () => {
        const k = el.dataset.kind, id = el.dataset.id;
        if (k === 'cam') api.openCamera(id);
        else if (k === 'robot') import('./app.js').then(m => m.openRobot(id));
        else import('./app.js').then(m => m.openPerson(id));
      };
    });
  }
  function pinHTML(p, kind) {
    const tone = { cam: '#6fe6ff', robot: '#25e08c', guard: '#7fb8ff', red: '#ff5566' }[p.tone || kind] || '#6fe6ff';
    const ic = kind === 'cam' ? 'cctv' : kind === 'robot' ? 'robot2' : 'user';
    return `<button class="pin" data-kind="${kind}" data-id="${p.id}"
      style="position:absolute;left:${p.x}px;top:${p.y}px;transform:translate(-50%,-50%);
      width:26px;height:26px;border-radius:50%;display:grid;place-items:center;
      background:rgba(6,24,42,.85);border:1.5px solid ${tone};color:${tone};
      box-shadow:0 0 14px ${tone}66, inset 0 0 8px ${tone}33;cursor:pointer"
      title="${p.id}"><span class="ic" data-icon="${ic}" style="width:14px;height:14px"></span></button>`;
  }
  // 初始：机器人与人员点位默认开启（与参考图一致）
  renderPins();
  setTimeout(() => hydrateIcons(document.getElementById('scenePins') || document.createElement('div')), 0);

  function openExplode() {
    import('./pages.js').then(m => m.openPage('twin', { explode: true }));
    toast('进入可旋转三维模型（GLB），可拖动旋转 / 滚轮缩放', 'info', 2600);
  }
  scene.openExplode = openExplode;

  function openLocate() {
    const opts = BUILDING.floors.flatMap(f => f.rooms.map(r => ({ f, r })));
    const m = modal({
      title: '房间定位', iconName: 'cursor', width: 560,
      body: `<div class="form-row"><label>选择楼层</label>
          <div class="radio-row" id="lcFloors">${BUILDING.floors.map((f, i) =>
            `<div class="opt${f.id === (FLOORS.find(x => x.id === state.floor) || {}).src ? ' on' : ''}" data-f="${f.id}">${f.id}</div>`).join('')}</div></div>
        <div class="form-row"><label>输入房间编号（如 F03-R02）</label>
          <input type="text" id="lcInput" placeholder="F03-R02" value="F03-R02"></div>
        <div class="form-err" id="lcErr"></div>
        <div class="info-box" style="font-size:12.5px">提示：房间为示意布局（isSchematic=true），与本项目 GLB 模型节点一一对应。</div>`,
      footer: `<button class="btn" data-close-btn>取消</button>
        <button class="btn btn-primary" id="lcOk"><span class="ic" data-icon="target"></span>定位</button>`
    });
    let fl = (FLOORS.find(x => x.id === state.floor) || { src: 'F03' }).src;
    m.el.querySelectorAll('#lcFloors .opt').forEach(o => o.onclick = () => {
      m.el.querySelectorAll('#lcFloors .opt').forEach(x => x.classList.remove('on'));
      o.classList.add('on'); fl = o.dataset.f;
      m.el.querySelector('#lcInput').value = `${fl}-R01`;
    });
    m.el.querySelector('#lcOk').onclick = () => {
      const id = m.el.querySelector('#lcInput').value.trim().toUpperCase();
      const r = scene.roomOf(id);
      if (!r || r.name === '房间') {
        const err = m.el.querySelector('#lcErr');
        err.textContent = '未找到该房间编号，请检查格式（示例：F03-R02）';
        err.classList.add('show'); return;
      }
      m.close();
      const fid = FLOORS.find(f => f.src === r.floor);
      if (fid) api.selectFloor(fid.id);
      setView('plan');
      toast(`已定位到 ${r.id} ${r.name}`, 'ok', 1800);
    };
  }

  function openFusion() {
    const m = modal({
      title: '多模态融合分析 · F03-R02', iconName: 'layers2', width: 820,
      body: `<div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
        <div>
          <img src="assets/img/cam3_photo.png" style="width:100%;border-radius:6px;border:1px solid rgba(80,160,210,.4)">
          <div class="info-box" style="margin-top:8px;font-size:12px">RGB：检测到人员滞留，置信度 0.93</div>
          <img src="assets/img/thermal.png" style="width:100%;border-radius:6px;margin-top:10px;border:1px solid rgba(255,110,120,.4)">
          <div class="info-box" style="margin-top:8px;font-size:12px">红外：设备区域 42.3℃（阈值 38℃），置信度 0.88</div>
        </div>
        <div>
          <div class="sec-t">融合权重</div>
          ${[['RGB 视觉', 45, '#7fe3ff'], ['红外热成像', 35, '#ffc73f'], ['音频事件', 20, '#25e08c']].map(([n, v, c]) => `
            <div style="margin-bottom:10px">
              <div style="display:flex;justify-content:space-between;font-size:12.5px;color:#cfe4f4"><span>${n}</span><b>${v}%</b></div>
              <div class="bar" style="margin-top:4px"><i style="width:${v}%;background:linear-gradient(90deg,${c}66,${c});box-shadow:0 0 10px ${c}88"></i></div>
            </div>`).join('')}
          <div class="sec-t">判定链路</div>
          <div class="steps">
            <div class="step done"><b>get_latest_pair(C12)</b><em>RGB/IR 配对完整（R01 通过）</em></div>
            <div class="step done"><b>detect_rgb_ir</b><em>person 0.93 · 停留 33min</em></div>
            <div class="step done"><b>check_event_rules</b><em>区域命中 / 时段命中（R02）</em></div>
            <div class="step now"><b>fusion.summary</b><em>设备异常风险，转人工复核（R06）</em></div>
          </div>
          <div class="info-box" style="font-size:12px;margin-top:10px">融合结果仅用于“是否转人工复核”的排序，不直接判定违规；最终处置由保安确认。</div>
        </div>
      </div>`,
      footer: `<button class="btn" data-close-btn>关闭</button>
        <button class="btn btn-primary" id="fusGo">查看事件详情</button>`
    });
    m.el.querySelector('#fusGo').onclick = () => { m.close(); import('./app.js').then(a => a.openAiDetailPublic ? a.openAiDetailPublic() : null); };
  }

  function openRoomDetail(room) {
    const isAb = room.id === 'F03-R02';
    drawer({
      title: `${room.id} ${room.name}`, sub: `${room.floor || 'F3'} · 示意房间`, iconName: 'plan',
      body: `<div class="status-flow" style="margin-bottom:14px">
          <span class="sf done">巡检完成</span><span class="arw">›</span>
          <span class="sf ${isAb ? 'now' : 'done'}">${isAb ? '异常待确认' : '正常'}</span>
        </div>
        <dl class="kv">
          <dt>房间编号</dt><dd class="mono">${room.id}</dd>
          <dt>房间类型</dt><dd>${({ LAB: '实验室', OFFICE: '办公室', MEETING: '会议室', COMMON: '公共活动室', CLASSROOM: '教室' })[room.type] || '房间'}</dd>
          <dt>关联摄像头</dt><dd>${isAb ? 'C12-F3-R02（可见光 + 红外）' : 'C08-F3-走廊'}</dd>
          <dt>最近巡检</dt><dd>${isAb ? '14:25:18 · 李娜' : '14:18:42 · 自动巡检'}</dd>
          <dt>模型节点</dt><dd class="mono">ROOM_${room.id.replace('-', '_')}</dd>
          <dt>是否示意</dt><dd>是（isSchematic = true）</dd>
        </dl>
        ${isAb ? `<div class="sec-t" style="margin-top:16px">异常信息</div>
          <div class="info-box" style="border-color:rgba(255,90,110,.45)">人员滞留 &gt;30 分钟；设备区域温度 42.3℃；持续设备噪声。融合结论：设备异常运行风险，建议立即复核（WO-20250116-003）。</div>` : ''}`,
      footer: `<button class="btn" data-close-btn>关闭</button>
        <button class="btn" id="rdCam"><span class="ic" data-icon="cctv"></span>查看监控</button>
        <button class="btn btn-primary" id="rdOrder"><span class="ic" data-icon="user-add"></span>派发工单</button>`
    });
    $('#rdCam').onclick = () => api.openCamera(isAb ? 'C12-F3-R02' : 'C08-F3-走廊');
    $('#rdOrder').onclick = () => import('./app.js').then(m => m.dispatchDialog(room.id));
  }

  /* 初始视图渲染 */
  renderPins();
  hydrateIcons(document);
}
