/* =====================================================================
   中央三维视口：楼层选择 / 视图切换 / 缩放平移 / 热点 / 工具栏
   ===================================================================== */
import { hydrateIcons, icon } from './icons.js';
import { $, $$, h, modal, drawer, toast, ringSet } from './ui.js';
import { FLOORS, CAMERAS, PEOPLE, ROBOTS } from './data.js';
import { BUILDING } from './building.js';

export const scene = {state:null};

export function initScene(state, api) {
  scene.state = state;
  scene.api = api;

  const card = $('#cardScene');
  let routeForFloor;
  let viewer;
  const floorNode = id => 'FLOOR_' + id.slice(1).padStart(2, '0');

  let requestedInterior = false;
  const points = [
    ...CAMERAS.map((c,i)=>({
      id:c.id, short:c.id.split('-')[0], label:c.name, layer:'cameras', icon:icon('cctv'),
      floor:floorNode(c.floor), node:['CAM_F01_01','CAM_F03_02','ROOM_F03_R02','CAM_F04_01'][i]
    })),
    ...ROBOTS.map(r=>({id:r.id, short:r.id, label:r.model+' '+r.id, layer:'robots',
      icon:icon('robot2'), floor:floorNode(r.floor), x:r.pose.x,y:r.pose.y})),
    ...PEOPLE.map((p,i)=>({id:p.id,short:p.name,label:p.name+' · '+p.floor,layer:'guards',
      icon:icon('user'),floor:floorNode(p.floor),x:[55,6,-54][i],y:[0,-18,22][i]}))
  ];
  async function loadModel() {
    try {
      const [{createViewer},{patrolRoute}]=await Promise.all([import('./three-view.js'),import('./model-display.js')]);
      routeForFloor=patrolRoute;
      viewer = createViewer($('#modelStage'), {
        points,
        onOpen(p) {
          if (p.layer === 'cameras') api.openCamera(p.id);
          if (p.layer === 'robots') api.openRobot(p.id);
          if (p.layer === 'guards') api.openPerson(p.id);
        },
        onPick({ room, floor }) {
          const level = FLOORS.find(f => floorNode(f.id) === floor);
          if (level && (!room || !requestedInterior || level.id!==state.floor)) api.selectFloor(level.id);
          if (room && level) openRoomCard(roomOf(room.replace('ROOM_', '').replace('_', '-')));
        }
      });
      await viewer.ready;
      viewer.setSelected(floorNode(state.floor));
      viewer.setExplode(state.tools.explode);
      syncScene();
      if(requestedInterior) viewer.showInterior(floorNode(state.floor));
      $('#modelStatus').hidden = true;
    } catch (error) {
      viewer?.dispose();
      viewer = null;
      $('#modelStatus').innerHTML = '模型未能载入 <button type="button">重新加载</button>';
      $('#modelStatus button').onclick = () => {
        $('#modelStatus').textContent = '正在载入建筑模型…';
        loadModel();
      };
      console.warn('建筑模型载入失败', error);
    }
  }

  const single=$('#singleFloor');
  function syncScene() {
    const floor=FLOORS.find(f=>f.id===state.floor);
    const itinerary=state.view==='map';
    viewer?.setLayers({...state.tools,itinerary});
    single.classList.toggle('active',requestedInterior);
    single.setAttribute('aria-pressed',requestedInterior);
    $('#modelHint').textContent=requestedInterior ? floor.id+' 单层 · 悬停或点按房间' : floor.id+' 已选 · 整栋视图';
    const guide=$('#routeGuide');
    guide.hidden=!itinerary || !state.tools.route;
    if(!guide.hidden && routeForFloor) {
      const route=routeForFloor(floor.src);
      guide.innerHTML=`<strong>${floor.id} 巡检路线</strong><ol>${route.stops.map(t=>`<li>${t}</li>`).join('')}</ol>`;
    }
  }
  single.onclick=()=>{
    if (!['model','map'].includes(state.view)) setView('model');
    requestedInterior=!requestedInterior;
    if(requestedInterior) {
      if(state.tools.explode) setExploded(false);
      viewer?.showInterior(floorNode(state.floor));
    } else viewer?.resetCamera();
    syncScene();
  };
  scene.resetView=()=>{
    requestedInterior=false;
    viewer?.resetCamera();
    syncScene();
  };
  $('#zoomIn').onclick=()=>viewer?.zoom(0.85);
  $('#zoomOut').onclick=()=>viewer?.zoom(1.18);
  $('#viewReset').onclick=scene.resetView;

  /* ---------- 楼层面板 ---------- */
  const fpList = $('#fpList');
  fpList.innerHTML = FLOORS.map(f => `
    <button class="fp-item${f.id === state.floor ? ' active' : ''}" data-floor="${f.id}">
      <span class="fp-id">${f.id}</span><span class="fp-name">${f.zone}</span>
      <i class="fp-dot ${f.state !== 'clear' ? f.state : ''}"></i>
    </button>`).join('');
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
    if (requestedInterior) viewer?.showInterior(floorNode(id));
    else viewer?.setSelected(floorNode(id));
    syncScene();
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
    card.dataset.view = v;
    if (v==='map') {
      state.tools.route=true;
      $('[data-tool="route"]').classList.add('active');
      $('[data-tool="route"]').setAttribute('aria-pressed','true');
    }
    syncScene();
    viewer?.refresh();
    if (v === 'model' || v === 'map') {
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
    const fl = BUILDING.floors.find(f => f.id === FLOORS.find(level => level.id === floorId)?.src);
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
    const bounds = card.getBoundingClientRect();
    const anchor = anchorEl?.getBoundingClientRect();
    const leftEdge = anchor ? (anchor.right - bounds.left) * card.offsetWidth / bounds.width + 8 : (card.clientWidth - pop.offsetWidth) / 2;
    const topEdge = anchor ? (anchor.top - bounds.top) * card.offsetHeight / bounds.height - 20 : card.clientHeight * 0.54;
    const left = Math.max(6, Math.min(leftEdge, card.clientWidth - pop.offsetWidth - 6));
    const top = Math.max(6, Math.min(topEdge, card.clientHeight - pop.offsetHeight - 55));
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
    if (state.view !== 'map' && state.view !== 'model') setView('model');
    const on = !state.tools[key];
    btn.setAttribute('aria-pressed', on);

    btn.classList.toggle('active', on);
    state.tools[key] = on;
    syncScene();
    const names = { route: '巡检路线', cameras: '摄像头点位', robots: '机器人位置', guards: '巡检人员位置' };
    toast(`${names[key]} 已${on ? '显示' : '隐藏'}`, 'ok', 1400);
  }
  scene.toggleTool = toggleTool;
  scene.locateEntity = (layer, floor) => {
    setView('model');
    if (!state.tools[layer]) toggleTool($('[data-tool="'+layer+'"]'),layer);
    api.selectFloor(floor);
  };

  function setExploded(on) {
    state.tools.explode=on;
    viewer?.setExplode(on);
    const button=$('[data-tool="explode"]');
    button.classList.toggle('active',on);
    button.setAttribute('aria-pressed',on);
  }
  function openExplode() {
    requestedInterior=false;
    if (!['map','model'].includes(state.view)) setView('model');
    setExploded(!state.tools.explode);
    syncScene();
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

  loadModel();
  hydrateIcons(document);
}
