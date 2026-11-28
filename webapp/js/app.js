/* =====================================================================
   主应用：渲染面板 + 交互装配
   ===================================================================== */
import { hydrateIcons, icon } from './icons.js';
import { $, $$, h, toast, modal, drawer, closeTopModal, confirmBox, ringSet } from './ui.js';
import { SITE, FLOORS, PEOPLE, ROBOTS, RESOURCES, CAMERAS, STAT_ITEMS, EVENTS, AI_CASE, SUMMARY, WORK_ORDERS } from './data.js';
import { BUILDING } from './building.js';
import { initScene, scene } from './scene.js';
import { initPages, openPage, refreshWorkOrders } from './pages.js';

/* ------------------------------ 全局状态 ------------------------------ */
export const state = {
  nav: 'overview',
  floor: 'F3',                    // 当前聚焦楼层（与参考大屏一致，默认 F3）
  view: 'model',                  // model | plan | chart
  tools: { explode: false, locate: false, route: true, cameras: false, robots: false, guards: false, fusion: false },
  tlFilter: 'all',
  events: EVENTS.map(e => ({ ...e })),
  aiMarked: false,
  selectedRoom: 'F03-R02'
};

const NAV_ITEMS = [
  { key: 'overview', label: '巡检总览', icon: 'home' },
  { key: 'twin', label: '数字孪生', icon: 'diamond' },
  { key: 'monitor', label: '实时监控', icon: 'cctv' },
  { key: 'events', label: '异常事件', icon: 'alert-box', badge: 3 },
  { key: 'orders', label: '工单管理', icon: 'clipboard-list' },
  { key: 'analytics', label: '统计分析', icon: 'analytics' },
  { key: 'settings', label: '系统设置', icon: 'gear' }
];

/* ------------------------------ 舞台缩放 ------------------------------ */
function scaleStage() {
  const stage = $('#stage');
  stage.style.setProperty('--map-scale', Math.min(window.innerWidth - 18, 562) / 803);
  const s = Math.min(window.innerWidth / 1672, window.innerHeight / 941);
  $('#stage').style.transform = `scale(${s})`;
}
window.addEventListener('resize', scaleStage);

/* ------------------------------ 顶部 ------------------------------ */
function initHeader() {
  const tick = () => {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    const wd = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][d.getDay()];
    $('#dateTxt').textContent = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    $('#timeTxt').textContent = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    $('#weekTxt').textContent = wd;
  };
  tick(); setInterval(tick, 1000);

  $('#sysStatus').addEventListener('click', () => openSysStatus());
  $('#weather').addEventListener('click', () => {
    modal({
      title: '环境信息（模拟数据）', iconName: 'info', width: 460,
      body: `<dl class="kv">
        <dt>位置</dt><dd>深圳市福田区 · 深圳河套学院教学科研综合楼</dd>
        <dt>天气</dt><dd>多云 18 ~ 28℃，当前 26℃</dd>
        <dt>光照</dt><dd>日间可见光充足，楼内走廊为人工照明</dd>
        <dt>说明</dt><dd>天气为演示用模拟数据，不接入外部气象接口</dd>
      </dl>`
    });
  });
}

function openSysStatus() {
  const rows = [
    ['视觉推理服务', '在线', '最后调用 14:28:31 · ACSR RGB-IR', 'ok'],
    ['Agent 调度服务', '在线', '工具调用 128 次 / 失败 2 次', 'ok'],
    ['本地数据库', '在线', 'SQLite · 事件 26 / 工单 4 / 日志 512', 'ok'],
    ['设备网关', '在线', '摄像头 32 路 · 机器人 2 台', 'ok'],
    ['机器人 R-02 电量', '关注', '电量 67%，低于 70% 提醒阈值', 'warn'],
    ['人工复核队列', '关注', '1 个事件等待保安提交处理意见', 'warn']
  ];
  modal({
    title: '系统运行状态', iconName: 'shield', width: 640,
    body: `<div class="info-box" style="margin-bottom:12px">${SITE.sourceNote}</div>
      <table class="dtable"><thead><tr><th>模块</th><th>状态</th><th>说明</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td>${r[0]}</td><td><span class="tag ${r[3] === 'ok' ? 'tag-green' : 'tag-yellow'}">${r[1]}</span></td><td class="muted">${r[2]}</td></tr>`).join('')}
      </tbody></table>`,
    footer: `<button class="btn" data-close-btn>关闭</button>`,
    iconName: 'shield'
  });
}

/* ------------------------------ 导航 ------------------------------ */
function initNav() {
  const nav = $('#nav');
  nav.innerHTML = '';
  NAV_ITEMS.forEach((it, i) => {
    if (i > 0) nav.appendChild(h('i', { class: 'nav-sep' }));
    const el = h('button', {
      class: `nav-item${it.key === state.nav ? ' active' : ''}`,
      dataset: { nav: it.key }
    }, `<span class="ic" data-icon="${it.icon}"></span>${it.label}${it.badge ? `<i class="nav-badge">${it.badge}</i>` : ''}`);
    nav.appendChild(el);
  });
  nav.appendChild(h('div', { class: 'nav-spacer' }));
  const acts = h('div', { class: 'nav-actions' },
    `<button class="icon-btn" id="navSearch" title="全局搜索（/）"><span class="ic" data-icon="search"></span></button>
     <button class="icon-btn" id="navFull" title="全屏显示（F）"><span class="ic" data-icon="fullscreen"></span></button>
     <button class="icon-btn" id="navHelp" title="帮助与数据说明"><span class="ic" data-icon="info"></span></button>`);
  nav.appendChild(acts);

  nav.addEventListener('click', e => {
    const item = e.target.closest('.nav-item');
    if (item) {
      const key = item.dataset.nav;
      if (key === 'overview') {
        setNav('overview');
        toast('已回到巡检总览', 'ok', 1400);
      } else {
        openPage(key);
      }
      return;
    }
    if (e.target.closest('#navSearch')) openSearch();
    if (e.target.closest('#navFull')) toggleFullscreen();
    if (e.target.closest('#navHelp')) openHelp();
  });
}

export function setNav(key) {
  state.nav = key;
  $$('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.nav === key));
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().then(() => toast('已进入全屏，按 Esc 退出', 'ok', 1600))
      .catch(() => toast('浏览器拒绝了全屏请求', 'warn'));
  } else document.exitFullscreen?.();
}

function openHelp() {
  modal({
    title: '帮助 · 数据说明', iconName: 'info', width: 700,
    body: `<div class="info-box" style="margin-bottom:12px">
      <b>能力边界：</b>本页所有设备、人员、事件均为<b>演示数据</b>；首页加载教学科研综合楼 GLB 模型，楼层与房间布局为实训示意。「巡检示意」展示模拟路线和设备点位。
    </div>
    <dl class="kv">
      <dt>实时/回放</dt><dd>摄像头画面为示例素材回放，非实时流</dd>
      <dt>三维模型</dt><dd>hetau_teaching_building.glb（地上 6 层，独立楼层与房间节点）</dd>
      <dt>快捷键</dt><dd>R 复位视图 · F 全屏 · Esc 关闭浮层 · 1~6 切换楼层 · ←/→ 切换视图</dd>
      <dt>接口</dt><dd>预留 /api/dashboard/overview、/api/buildings、/api/events、/ws/monitor</dd>
    </dl>`,
    footer: `<button class="btn btn-primary" data-close-btn>知道了</button>`
  });
}

function openSearch() {
  const items = [
    ...FLOORS.map(f => ({ t: '楼层', n: `${f.id} ${f.zone}`, act: () => { selectFloor(f.id); } })),
    ...PEOPLE.map(p => ({ t: '人员', n: `${p.name} · ${p.role} · ${p.floor}`, act: () => openPerson(p.id) })),
    ...ROBOTS.map(r => ({ t: '机器人', n: `${r.id} · ${r.floor} · 电量${r.battery}%`, act: () => openRobot(r.id) })),
    ...CAMERAS.map(c => ({ t: '摄像头', n: `${c.name} · ${c.zone}`, act: () => openCamera(c.id) })),
    ...BUILDING.floors.flatMap(f => f.rooms.map(r => ({
      t: '房间', n: `${r.id} · ${r.name} · ${f.id}`,
      act: () => {
        const fl = FLOORS.find(x => x.src === f.id);
        if (fl) selectFloor(fl.id);
        scene.setView('plan');
        toast(`已定位 ${r.id} ${r.name}`, 'ok', 1600);
      }
    }))),
    ...state.events.map(e => ({ t: '事件', n: `${e.time} ${e.type} ${e.desc.slice(0, 18)}…`, act: () => openEventDetail(e) }))
  ];
  const m = modal({
    title: '全局搜索', iconName: 'search', width: 620,
    body: `<input id="q" class="q-input" placeholder="输入楼层 / 人员 / 设备 / 事件关键词…" autocomplete="off" />
      <div id="qr" style="margin-top:10px;max-height:380px;overflow:auto"></div>`,
    footer: `<button class="btn" data-close-btn>关闭</button>`
  });
  const q = m.el.querySelector('#q'), qr = m.el.querySelector('#qr');
  const draw = () => {
    const kw = q.value.trim();
    const list = items.filter(i => !kw || i.n.includes(kw)).slice(0, 14);
    qr.innerHTML = list.length
      ? list.map((i, idx) => `<div class="list-row" data-i="${idx}"><div class="lr-main"><b>${i.n}</b><em>${i.t}</em></div><span class="ic" data-icon="arrow-right"></span></div>`).join('')
      : `<div class="muted" style="padding:20px;text-align:center">没有匹配结果</div>`;
    hydrateIcons(qr);
    qr.querySelectorAll('.list-row').forEach(row => {
      row.onclick = () => { m.close(); list[+row.dataset.i].act(); };
    });
  };
  q.addEventListener('input', draw); draw();
  q.style.cssText = 'width:100%;background:rgba(6,22,40,.9);border:1px solid rgba(70,160,210,.4);border-radius:6px;color:#e6f6ff;font-family:inherit;font-size:14px;padding:11px 13px;outline:none';
  setTimeout(() => q.focus(), 80);
}

/* ------------------------------ 巡检总览 ------------------------------ */
function initOverview() {
  $('#ovTasks').textContent = SUMMARY.tasksToday;
  $('#ovAlerts').textContent = SUMMARY.alertsPending;
  ringSet($('#ovRing'), SUMMARY.completion);

  $('#cardOverview').addEventListener('click', e => {
    const t = e.target.closest('.ov-tile');
    if (!t) return;
    const act = t.dataset.act;
    if (act === 'tasks') openTasks();
    if (act === 'rate') openCompletion();
    if (act === 'alerts') openAlerts();
  });
}

function openTasks() {
  drawer({
    title: '今日巡检任务', sub: `共 ${SUMMARY.tasksToday} 项 · 已完成 ${SUMMARY.tasksDone} 项`, iconName: 'clipboard',
    body: `<div class="grid-3" style="margin-bottom:14px">
        ${kpi('任务总数', SUMMARY.tasksToday, '项', '含重点点位 12 项')}
        ${kpi('已完成', SUMMARY.tasksDone, '项', '完成率 93%', 'ok')}
        ${kpi('执行中', 6, '项', '人员 3 / 机器人 2', 'warn')}
      </div>
      <div class="sec-t">任务清单（按楼层）</div>
      ${FLOORS.map(f => `<div class="list-row" data-floor="${f.id}">
        <span class="ic" data-icon="layers"></span>
        <div class="lr-main"><b>${f.id} · ${f.zone}</b>
          <em>进度 ${f.progress}% · ${f.alerts ? `${f.alerts} 项告警待处理` : '无告警'}</em></div>
        <span class="tag ${f.state === 'abnormal' ? 'tag-red' : f.state === 'warning' ? 'tag-yellow' : 'tag-green'}">${f.stateText}</span>
      </div>`).join('')}`,
    footer: `<button class="btn" data-close-btn>关闭</button>
      <button class="btn btn-primary" id="taskNew"><span class="ic" data-icon="send"></span>立即下发新一轮</button>`
  });
  $$('#drawerRoot .list-row').forEach(r => r.onclick = () => { selectFloor(r.dataset.floor); });
  $('#taskNew') && ($('#taskNew').onclick = () => {
    addEvent({
      time: nowTime(), type: '任务分发', icon: 'send', cat: 'system',
      desc: `值班人员手动下发新一轮巡检任务（共 ${SUMMARY.tasksToday} 项）`, src: '值班人员',
      status: '已下发', tone: 'cyan', detail: '由巡检总览面板触发；接口 POST /api/tasks/dispatch 预留。'
    });
    toast('新一轮巡检任务已下发', 'ok');
  });
}

function openCompletion() {
  const done = SUMMARY.tasksDone, all = SUMMARY.tasksToday;
  drawer({
    title: '巡检完成率', sub: `${SUMMARY.completion}% · ${done}/${all}`, iconName: 'chart2',
    body: `<div class="grid-2" style="margin-bottom:16px">
        ${kpi('完成率', SUMMARY.completion, '%', '目标 ≥ 90%', 'ok')}
        ${kpi('未完成', all - done, '项', '1 项等待人工确认', 'warn')}
      </div>
      <div class="sec-t">分层完成情况</div>
      ${FLOORS.map(f => `<div class="list-row" style="cursor:default">
        <div class="lr-main"><b>${f.id} ${f.zone}</b><em>${f.progress}%${f.alerts ? ` · ${f.alerts} 项告警` : ''}</em>
        <div class="bar ${f.state === 'abnormal' ? 'bad' : f.state === 'warning' ? 'warn' : ''}" style="margin-top:6px"><i style="width:${f.progress}%"></i></div></div>
        <b class="num" style="font-size:15px">${f.progress}%</b>
      </div>`).join('')}`,
    footer: `<button class="btn" data-close-btn>关闭</button>`
  });
}

function openAlerts() {
  const list = [
    { id: 'WO-20250116-003', t: 'F03-R02 设备异常', s: '已转人工复核', tone: 'red', t2: '14:25' },
    { id: 'WO-20250116-002', t: 'F04-R01 温度偏高预警', s: '执行中', tone: 'yellow', t2: '13:58' },
    { id: 'WO-20250115-014', t: 'F05-R02 设备离线补证', s: '待处理', tone: 'yellow', t2: '昨日' }
  ];
  drawer({
    title: '待处理告警', sub: `${list.length} 项`, iconName: 'alert-tri',
    body: list.map(a => `<div class="list-row" data-wo="${a.id}">
        <span class="ic" data-icon="alert-tri"></span>
        <div class="lr-main"><b>${a.t}</b><em>${a.id} · ${a.t2}</em></div>
        <span class="tag ${a.tone === 'red' ? 'tag-red' : 'tag-yellow'}">${a.s}</span>
      </div>`).join(''),
    footer: `<button class="btn" data-close-btn>关闭</button>
      <button class="btn btn-primary" id="alertDispatch">批量派发</button>`
  });
  $$('#drawerRoot .list-row').forEach(r => r.onclick = () => { openWorkOrder(r.dataset.wo); });
  const b = $('#alertDispatch'); if (b) b.onclick = () => dispatchDialog();
}

function kpi(label, val, unit, foot, cls = '') {
  return `<div class="kpi ${cls}"><em>${label}</em><strong>${val}<small>${unit}</small></strong>
    <div class="kpi-foot">${foot}</div></div>`;
}

/* ------------------------------ 楼层表 ------------------------------ */
function initFloors() {
  const box = $('#floorRows');
  box.innerHTML = FLOORS.map(f => `
    <div class="ft-row${f.id === state.floor ? ' active' : ''}" data-floor="${f.id}">
      <span class="f-id">${f.id}</span>
      <span class="f-st"><i class="pill pill-${f.state}">${f.state}</i><em>${f.stateText}</em></span>
      <span class="f-pr"><span class="bar ${f.state === 'warning' ? 'warn' : f.state === 'abnormal' ? 'bad' : ''}"><i style="width:${f.progress}%"></i></span><b>${f.progress}%</b></span>
      <span class="f-al ${f.alerts ? (f.state === 'abnormal' ? 'bad' : 'warn') : ''}">${f.alerts ? `${f.alerts} 项` : '-'}</span>
    </div>`).join('');
  box.addEventListener('click', e => {
    const row = e.target.closest('.ft-row');
    if (row) selectFloor(row.dataset.floor);
  });
}

export function selectFloor(id) {
  if (!id) return;
  state.floor = id;
  $$('.ft-row').forEach(r => r.classList.toggle('active', r.dataset.floor === id));
  scene.onFloorChange(id);
  const f = FLOORS.find(x => x.id === id);
  if (f) toast(`已定位 ${f.id} ${f.zone}${f.alerts ? ` · ${f.alerts} 项告警` : ''}`, f.state === 'abnormal' ? 'warn' : 'ok', 1800);
}

/* ------------------------------ 人员 ------------------------------ */
function initPeople() {
  const box = $('#peopleList');
  box.innerHTML = PEOPLE.map(p => `
    <div class="person" data-person="${p.id}">
      <img class="av" src="${p.avatar}" alt="${p.name}" />
      <div class="p-main">
        <div class="p-name"><b>${p.name}</b><em>${p.role}</em></div>
        <div class="p-loc"><span class="ic" data-icon="pin" style="width:13px;height:13px"></span>${p.floor} 楼层巡检</div>
        <div class="p-state ${p.state === '已完成' ? 'done' : ''}">
          ${p.state === '已完成'
            ? '<i class="chk"><svg viewBox="0 0 24 24" fill="none" stroke="#04160d" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg></i>'
            : '<i class="dot"></i>'}${p.state}
        </div>
        <div class="p-bar"><span class="bar"><i style="width:${p.progress}%"></i></span><b>${p.progress}%</b></div>
      </div>
    </div>`).join('');
  box.addEventListener('click', e => {
    const p = e.target.closest('.person');
    if (p) openPerson(p.dataset.person);
  });
  const all = $('[data-act="people-all"]');
  if (all) all.onclick = () => drawer({
    title: '巡检人员', sub: `${PEOPLE.length} 人在线`, iconName: 'users',
    body: PEOPLE.map(p => `<div class="list-row" data-p="${p.id}">
      <img class="av" src="${p.avatar}" style="width:38px;height:38px;border-radius:4px;object-fit:cover" />
      <div class="lr-main"><b>${p.name} · ${p.role}</b><em>${p.floor} 楼层巡检 · 进度 ${p.progress}%</em></div>
      <span class="tag ${p.state === '已完成' ? 'tag-green' : 'tag-cyan'}">${p.state}</span></div>`).join(''),
    footer: `<button class="btn" data-close-btn>关闭</button>`
  });
}

export function openPerson(id) {
  const p = PEOPLE.find(x => x.id === id); if (!p) return;
  const panel=drawer({
    title: p.name, sub: `${p.role} · ${p.id}`, iconName: 'user',
    body: `<div class="profile">
      <img class="avatar-lg" src="${p.avatar}" alt="${p.name}">
      <div><div class="pf-name">${p.name}</div><div class="pf-role">${p.role} · ${p.floor} 楼层巡检</div>
        <div style="margin-top:8px"><span class="tag ${p.state === '已完成' ? 'tag-green' : 'tag-cyan'}">${p.state}</span>
        <span class="tag" style="margin-left:6px">${p.progress}%</span></div></div>
    </div>
    <div class="sec-t">当前任务</div>
    <dl class="kv">
      <dt>巡检区域</dt><dd>${p.area}</dd>
      <dt>巡检进度</dt><dd>${p.progress}% ${p.since}</dd>
      <dt>最近回传</dt><dd>${p.lastCheck} · 图片 ${p.uploaded} 张 · 发现问题 ${p.found} 个</dd>
      <dt>班次</dt><dd>${p.shift} · ${p.phone}</dd>
      <dt>巡检路线</dt><dd>${p.route.join(' → ')}</dd>
    </dl>
    <div class="sec-t" style="margin-top:16px">今日上传（示例）</div>
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">
      ${[0, 1, 2].map(i => `<img src="assets/img/cam${(i % 4) + 1}_photo.png" style="width:100%;height:86px;object-fit:cover;border-radius:4px;border:1px solid rgba(80,160,210,.35)">`).join('')}
    </div>`,
    footer: `<button class="btn" data-close-btn>关闭</button>
      <button class="btn" id="pLocate"><span class="ic" data-icon="pin"></span>在模型中定位</button>
      <button class="btn btn-primary" id="pCall"><span class="ic" data-icon="send"></span>发送呼叫</button>`
  });
  const loc = $('#pLocate'); if (loc) loc.onclick = () => { panel.close(); scene.locateEntity('guards',p.floor); };
  const call = $('#pCall'); if (call) call.onclick = () => {
    addEvent({ time: nowTime(), type: '人员调度', icon: 'users3', cat: 'robot', desc: `值班中心向 ${p.name} 发送现场呼叫`, src: '值班人员', status: '已发送', tone: 'cyan', detail: `对象 ${p.id}；通道：对讲（模拟）。` });
    toast(`已向 ${p.name} 发送呼叫`, 'ok');
  };
}

/* ------------------------------ 机器人 ------------------------------ */
function toggleRobotConnection(r) {
    r.online=!r.online;
    r.state=r.online?'运行正常':'离线';
    r.busy=WORK_ORDERS.some(w=>w.state==='执行中' && w.resourceIds?.includes(r.id));
    Object.assign(RESOURCES.find(item=>item.id===r.id),{online:r.online,busy:r.busy});
    addEvent({time:nowTime(),type:'设备状态',icon:'robot2',cat:'robot',desc:r.id+' '+r.state,
      src:'设备遥测', status:r.online?'已上线':'已离线',tone:r.online?'green':'yellow',detail:'实训模拟连接状态切换'});
    initRobots();
    hydrateIcons($('#robotList'));
    refreshWorkOrders();
}
function initRobots() {
  const box = $('#robotList');
  $('#cardRobots h2 em').textContent='('+ROBOTS.filter(r=>r.online).length+'台在线)';
  box.innerHTML = ROBOTS.map(r => `
    <div class="robot" data-robot="${r.id}">
      <img class="rb-img" src="${r.img}" alt="${r.id}">
      <div class="rb-main">
        <div class="rb-name"><b>${r.id}</b><em>${r.model}</em><button class="robot-connection" data-connect="${r.id}" aria-label="${r.id} ${r.online ? '下线' : '上线'}">${r.online ? '下线' : '上线'}</button></div>
        <div class="rb-row">
          <span class="batt"><i class="batt-ic ${r.battery < 20 ? 'lv3' : r.battery < 70 ? 'lv2' : ''}" style="--charge:${r.battery/100}"></i><b>${r.battery}%</b></span>
          <span class="rb-pin"><span class="ic" data-icon="pin" style="width:13px;height:13px"></span>${r.floor} · ${r.online ? (r.busy ? r.patrolState : '待命') : '离线'}</span>
          <span class="rb-state ${r.online ? '' : 'busy'}">${r.state}</span>
        </div>
      </div>
    </div>`).join('');
  box.onclick = e => {
    const toggle=e.target.closest('[data-connect]');
    if(toggle) return toggleRobotConnection(ROBOTS.find(r=>r.id===toggle.dataset.connect));
    const r = e.target.closest('.robot');
    if (r) openRobot(r.dataset.robot);
  };
  const all = $('[data-act="robots-all"]');
  if (all) all.onclick = () => openPage('resources');
}

export function openRobot(id) {
  const r = ROBOTS.find(x => x.id === id); if (!r) return;
  const assignment=WORK_ORDERS.find(w=>w.state==='执行中' && w.resourceIds?.includes(id));
  const panel=drawer({
    title: r.id, sub: `${r.model} · ${r.state}`, iconName: 'robot',
    body: `<div class="profile">
      <img src="${r.img}" style="width:110px;height:76px;object-fit:contain;filter:drop-shadow(0 6px 14px rgba(0,20,40,.6))">
      <div><div class="pf-name">${r.id}</div><div class="pf-role">${r.model} · 当前 ${r.floor} 层</div>
      <div style="margin-top:8px"><span class="tag ${r.online ? 'tag-green' : 'tag-yellow'}">${r.state}</span>
      <span class="tag ${r.battery < 70 ? 'tag-yellow' : 'tag-cyan'}" style="margin-left:6px">${r.online ? '电量' : '上次上报电量'} ${r.battery}%</span></div></div>
    </div>
    <div class="sec-t">实时遥测</div>
    <dl class="kv">
      <dt>当前任务</dt><dd>${assignment ? assignment.room+' · '+assignment.type+' · '+assignment.id : '暂无派单'}</dd>
      <dt>任务目标</dt><dd>${assignment?.room || '—'}</dd>
      <dt>速度</dt><dd>${r.speed} · 最近上报 ${r.lastReport}</dd>
      <dt>位姿</dt><dd>局部坐标 x=${r.pose.x.toFixed(1)} y=${r.pose.y.toFixed(1)} · ${r.pose.floor}</dd>
    </dl>
    <div class="sec-t" style="margin-top:16px">任务执行记录</div>
    <div class="steps">
      ${assignment ? `<div class="step done"><b>接收派单</b><em>${assignment.created} · ${assignment.id}</em></div>
      <div class="step now"><b>${r.online?'执行中':'等待恢复连接'}</b><em>${assignment.room} · ${assignment.type}</em></div>` : '<div class="step"><b>等待派单</b></div>'}
    </div>`,
    footer: `<button class="btn" data-close-btn>关闭</button>
      <button class="btn" id="rOffline"><span class="ic" data-icon="lock"></span>${r.online ? '模拟离线' : '恢复在线'}</button>
      <button class="btn btn-primary" id="rLocate"><span class="ic" data-icon="pin"></span>模型定位</button>`
  });
  panel.el.querySelector('#rLocate').onclick = () => {
    panel.close();
    scene.locateEntity('robots',r.floor);
  };
  panel.el.querySelector('#rOffline').onclick = () => {
    toggleRobotConnection(r);
    panel.close();
    openRobot(id);
  };
}

/* ------------------------------ 摄像头 ------------------------------ */
function initCameras() {
  const box = $('#camGrid');
  box.innerHTML = CAMERAS.map(c => `
    <div class="cam${c.alarm ? ' alarm' : ''}" data-cam="${c.id}">
      <div class="cam-hd">
        <b>${c.alarm ? `${c.name}（异常关注）` : c.name}</b>
        <span class="cam-on ${c.online ? '' : 'off'}"><i class="g"></i>${c.online ? '在线' : '离线'}</span>
        <span class="hd-tag">${c.quality}</span>
        <span class="hd-tag hd-icon" title="切换画面模式"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 5v6a3 3 0 0 1-3 3H6"/><path d="M10 10.5L6 14l4 3.5"/></svg></span>
      </div>
      <img src="${c.photo}" alt="${c.name}">
      <div class="cam-mode"><span data-mode="RGB" class="on">RGB</span><span data-mode="IR">红外</span><span data-mode="LOW">低照度</span></div>
    </div>`).join('');
  box.addEventListener('click', e => {
    const mode = e.target.closest('.cam-mode span');
    const cam = e.target.closest('.cam');
    if (!cam) return;
    const data = CAMERAS.find(x => x.id === cam.dataset.cam);
    if (mode) { e.stopPropagation(); openCamera(data.id, mode.dataset.mode); }
    else openCamera(data.id);
  });
  const wall = $('#camWallBtn'); if (wall) wall.onclick = () => openPage('monitor');
}

export function openCamera(id, mode = 'RGB') {
  const c = CAMERAS.find(x => x.id === id); if (!c) return;
  let cur = { ...c, mode };
  const idx = CAMERAS.findIndex(x => x.id === id);
  const m = modal({
    title: c.name, iconName: 'cctv', width: 900, cls: 'cam-modal',
    body: ``, footer: ``
  });
  const bd = m.el.querySelector('.modal-bd');
  bd.innerHTML = `
    <img id="cmImg" src="${c.photo}" alt="${c.name}">
    <div class="iris-sim" id="cmSim"></div>
    <div class="cm-badges">
      <span class="tag tag-red" id="cmLive"><i style="width:6px;height:6px;border-radius:50%;background:#ff5566;display:inline-block;margin-right:5px;box-shadow:0 0 8px #ff5566"></i>回放模式 ${c.fps}</span>
      <span class="tag" id="cmMode">${c.mode === 'IR' ? '热成像 IR' : '可见光 RGB'}</span>
      <span class="tag">${c.position}</span>
    </div>
    <div class="cm-tools">
      <button class="btn btn-sm" data-m="RGB">RGB</button>
      <button class="btn btn-sm" data-m="IR">红外</button>
      <button class="btn btn-sm" data-m="LOW">低照度</button>
      <button class="btn btn-sm" data-m="HD">HD</button>
    </div>
    <div class="cm-nav">
      <button class="btn btn-sm" data-prev><span class="ic" data-icon="arrow-left"></span>上一路</button>
      <span class="muted" style="font-size:12.5px">${c.zone} · 更新 ${c.updated}</span>
      <button class="btn btn-sm" data-next>下一路<span class="ic" data-icon="arrow-right"></span></button>
    </div>`;
  hydrateIcons(bd);
  m.el.querySelector('.modal-hd').insertAdjacentHTML('afterbegin', '');
  const apply = (mm) => {
    bd.className = 'modal-bd';
    bd.parentElement.classList.toggle('ir', mm === 'IR');
    bd.parentElement.classList.toggle('low', mm === 'LOW');
    bd.querySelector('#cmMode').textContent = mm === 'IR' ? '热成像 IR' : mm === 'LOW' ? '低照度增强' : '可见光 RGB';
    bd.querySelectorAll('.cm-tools .btn').forEach(b => b.classList.toggle('btn-primary', b.dataset.m === mm));
  };
  apply(mode);
  bd.querySelectorAll('.cm-tools .btn').forEach(b => b.onclick = () => apply(b.dataset.m));
  const step = (d) => {
    const n = (idx + d + CAMERAS.length) % CAMERAS.length;
    m.close(); openCamera(CAMERAS[n].id, cur.mode);
  };
  bd.querySelector('[data-prev]').onclick = () => step(-1);
  bd.querySelector('[data-next]').onclick = () => step(1);
  return m;
}

/* ------------------------------ AI 卡片 ------------------------------ */
function initAI() {
  const box = $('#aiFacts');
  box.innerHTML = AI_CASE.facts.map(f => `
    <li><span class="ic" data-icon="${f.icon}"></span><div><b>${f.label}</b>${f.text}</div></li>`).join('');

  $('#aiThumb').onclick = () => {
    modal({
      title: 'F03-R02 热成像证据', iconName: 'thermal', width: 620,
      body: `<img src="assets/img/thermal.png" style="width:100%;border-radius:6px;image-rendering:auto">
        <div class="info-box" style="margin-top:12px">证据来源：C12-F3-R02 热成像通道（示例素材回放）。<br>
        最高温 42.3℃（阈值 38℃），热点位置与 RGB 人员滞留区域重合。</div>`,
      footer: `<button class="btn" data-close-btn>关闭</button>
        <button class="btn btn-primary" id="thAppend"><span class="ic" data-icon="send"></span>追加为证据</button>`
    });
    const b = $('#thAppend'); if (b) b.onclick = () => { toast('热成像证据已追加至 WO-20250116-003', 'ok'); closeAll(); };
  };

  $('#cardAi').addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'ai-detail') openAiDetail();
    if (act === 'ai-dispatch') dispatchDialog();
    if (act === 'ai-mark') markHandled();
  });
}

function closeAll() { closeTopModal(); }

function openAiDetail() {
  modal({
    title: '异常事件详情 · F03-R02', iconName: 'ai', width: 860,
    body: `<div style="display:grid;grid-template-columns:300px 1fr;gap:16px">
      <div>
        <img src="assets/img/thermal.png" style="width:100%;border-radius:6px;border:1px solid rgba(255,110,120,.4)">
        <img src="assets/img/cam3_photo.png" style="width:100%;border-radius:6px;margin-top:10px;border:1px solid rgba(80,160,210,.4)">
        <div class="info-box" style="margin-top:10px;font-size:12px">RGB + 红外 + 音频三路证据，均来自示例素材回放。</div>
      </div>
      <div>
        <div class="status-flow" style="margin-bottom:12px">
          <span class="sf done">已触发</span><span class="arw">›</span>
          <span class="sf done">复核中</span><span class="arw">›</span>
          <span class="sf now">待人工确认</span><span class="arw">›</span>
          <span class="sf">已关闭</span>
        </div>
        <dl class="kv">
          <dt>事件编号</dt><dd class="mono">EV-20250116-003 / WO-20250116-003</dd>
          <dt>位置</dt><dd>F3 · F03-R02（教学教室区，示意房间）</dd>
          <dt>触发规则</dt><dd>R02 区域+时段命中 · R06 证据不足暂停自动结案</dd>
          <dt>多模态结论</dt><dd>设备异常运行风险（非人员违规）</dd>
          <dt>处置建议</dt><dd>机器人近景补拍 + 保安现场核实后提交处理意见</dd>
        </dl>
        <div class="sec-t" style="margin-top:14px">Agent 处理链路</div>
        <div class="steps">
          ${AI_CASE.timeline.map(s => `<div class="step ${s.done ? 'done' : ''} ${s.now ? 'now' : ''}"><b>${s.t}</b> ${s.s}</div>`).join('')}
        </div>
        <div class="sec-t">规则依据</div>
        <div class="info-box" style="font-size:12.5px">R02 行人进入限制区域且处于限制时段 → 生成待复核事件；
          R03 同摄像头同区域 10 分钟内去重；R06 证据不足不能自动结案；R07 关单须授权保安 + 处理意见。</div>
      </div>
    </div>`,
    footer: `<button class="btn" data-close-btn>关闭</button>
      <button class="btn" id="aiD1"><span class="ic" data-icon="lock"></span>尝试直接关闭（演示拦截）</button>
      <button class="btn btn-primary" id="aiD2"><span class="ic" data-icon="user-add"></span>派发工单</button>`,
    onClose: () => {}
  });
  const d1 = $('#aiD1'); if (d1) d1.onclick = () => {
    closeAll();
    toast('关闭被拦截：缺少授权保安角色与处理意见（规则 R07）', 'err', 3800);
    addEvent({ time: nowTime(), type: '规则拦截', icon: 'lock', cat: 'agent', desc: '未授权关闭请求被拦截，事件状态保持 PENDING_CLOSE', src: '后端校验', status: '已拦截', tone: 'red', detail: '规则 R07；事件状态未改变。' });
  };
  const d2 = $('#aiD2'); if (d2) d2.onclick = () => { closeAll(); dispatchDialog(); };
}

/* 派发工单对话框 */
export function dispatchDialog(presetRoom = 'F03-R02') {
  const available=RESOURCES.find(r=>r.online && !r.busy);
  const m = modal({
    native:true, title: '派发工单', iconName: 'user-add', width: 560,
    body: `
      <div class="form-row"><label>事件 / 房间</label>
        <select id="dwRoom">
          <option value="F03-R02"${presetRoom === 'F03-R02' ? ' selected' : ''}>F03-R02 · 设备异常（待复核）</option>
          <option value="F04-R01">F04-R01 · 温度偏高预警</option>
          <option value="F05-R02">F05-R02 · 设备离线补证</option>
        </select></div>
      <div class="form-row"><label>派发对象（依据在线 + 空闲校验）</label>
        <div class="radio-row" id="dwRes">
          ${RESOURCES.map(r=>`<button class="opt ${r===available?'on':''}" data-r="${r.id}">${r.name}（${!r.online?'离线':r.busy?'占用中':'空闲'}）</button>`).join('')}
        </div></div>
      <div class="form-row"><label>任务说明</label>
        <textarea id="dwNote">现场核实异常情况，回传近景证据并提交处理意见。</textarea></div>
      <div class="form-row"><label>要求</label>
        <div class="radio-row" id="dwPri">
          <div class="opt on" data-p="normal">常规（15 分钟内响应）</div>
          <div class="opt" data-p="high">加急（5 分钟内响应）</div>
        </div></div>
      <div class="form-err" id="dwErr"></div>`,
    footer: `<button class="btn" data-close-btn>取消</button>
      <button class="btn btn-primary" id="dwOk"><span class="ic" data-icon="send"></span>确认派发</button>`
  });
  let res = available?.id, pri = 'normal';
  const roomSelect=m.el.querySelector('#dwRoom');
  if ([...roomSelect.options].some(o=>o.value===presetRoom)) roomSelect.value=presetRoom;
  m.el.querySelectorAll('#dwRes .opt').forEach(o => o.onclick = () => {
    m.el.querySelectorAll('#dwRes .opt').forEach(x => x.classList.remove('on'));
    o.classList.add('on'); res = o.dataset.r;
  });
  m.el.querySelectorAll('#dwPri .opt').forEach(o => o.onclick = () => {
    m.el.querySelectorAll('#dwPri .opt').forEach(x => x.classList.remove('on'));
    o.classList.add('on'); pri = o.dataset.p;
  });
  m.el.querySelector('#dwOk').onclick = () => {
    const resource=RESOURCES.find(r=>r.id===res);
    if (!resource?.online || resource.busy) {
      const err=m.el.querySelector('#dwErr');
      err.textContent=resource ? resource.name+' 当前'+(resource.online?'占用中':'已离线')+'，请选择空闲资源。' : '请选择在线且空闲的派发对象。';
      err.classList.add('show');
      return;
    }
    const room=roomSelect.value;
    const now=new Date();
    const day=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('');
    const prefix='WO-'+day+'-';
    const last=Math.max(0,...WORK_ORDERS.filter(w=>w.id.startsWith(prefix)).map(w=>Number(w.id.slice(prefix.length))));
    const taskNo=prefix+String(last+1).padStart(3,'0');
    const source=WORK_ORDERS.find(w=>w.room===room);
    WORK_ORDERS.unshift({id:taskNo,room,floor:'F'+Number(room.slice(1,3)),type:pri==='high'?'加急现场复核':'现场复核',
      state:'执行中',owner:resource.name,resourceIds:[res],event:source?.event || '现场派单',created:nowTime(),
      rule:'R04 / R05',note:m.el.querySelector('#dwNote').value.trim()});
    resource.busy=true;
    const robot=ROBOTS.find(r=>r.id===res);
    if(robot) { robot.busy=true; initRobots(); hydrateIcons($('#robotList')); }
    refreshWorkOrders();
    m.close();
    toast(`工单 ${taskNo} 已派发至 ${res}`, 'ok', 2600);
    addEvent({
      time: nowTime(), type: '工单生成', icon: 'clipboard-list', cat: 'order',
      desc: `已派发工单 #${taskNo}（${room}）至 ${res}，优先级 ${pri === 'high' ? '加急' : '常规'}`,
      src: '值班人员', status: '已生成', tone: 'cyan',
      detail: `派发对象 ${res}；资源占用已写入；幂等键 event_id+resource_id，重复提交不会重复建单。`
    });
  };
}

function markHandled() {
  if (state.aiMarked) { toast('该事件已标记处理', 'warn'); return; }
  confirmBox({
    title: '标记处理', okText: '提交处理意见',
    text: '提交后事件进入 <b>PENDING_CLOSE</b>，仍需授权保安填写处理意见后方可关闭（规则 R07）。<br><br>处理意见：现场已确认设备温度回落至 36.8℃，人员为授权维护人员。'
  }).then(ok => {
    if (!ok) return;
    state.aiMarked = true;
    $('#aiTag').textContent = '已标记处理';
    $('#aiTag').style.borderColor = 'rgba(60,220,150,.6)';
    $('#aiTag').style.color = '#a9ffd6';
    toast('已标记处理，等待授权保安关闭工单', 'ok', 3000);
    addEvent({
      time: nowTime(), type: '人工处理', icon: 'user', cat: 'order',
      desc: '保安提交处理意见：设备温度回落，人员为授权维护人员',
      src: '保安 李娜', status: '待关闭', tone: 'green',
      detail: '事件状态 PENDING_CLOSE；处理意见已写入，具备关单条件。'
    });
  });
}

/* ------------------------------ 统计 ------------------------------ */
function initStats() {
  const box = $('#statList');
  box.innerHTML = STAT_ITEMS.map(s => `
    <div class="stat-row ${s.cls}" data-stat="${s.key}">
      <span class="ic" data-icon="${s.icon}"></span>
      <span class="s-label">${s.label}</span>
      <span class="s-val"><b>${s.value}</b><i>项</i></span>
    </div>`).join('');
  ringSet($('#closeRing'), SUMMARY.closedLoop);
  box.addEventListener('click', e => {
    const row = e.target.closest('.stat-row');
    if (row) openStatDetail(row.dataset.stat);
  });
}

function openStatDetail(key) {
  const map = {
    abnormal: { t: '异常事件', list: state.events.filter(e => e.cat === 'alarm'), note: '检测到区域/设备异常并进入人工复核' },
    warning: { t: '预警事件', list: state.events.filter(e => e.tone === 'yellow'), note: '阈值触发但未构成违规' },
    handled: { t: '已处理事件', list: state.events.filter(e => e.cat === 'order'), note: '已生成工单并完成处置' },
    auto: { t: '自动闭环事件', list: state.events.filter(e => e.cat === 'system'), note: '规则命中后自动处理，无需人工介入' }
  };
  const cfg = map[key] || map.abnormal;
  drawer({
    title: cfg.t, sub: `${cfg.list.length} 条记录`, iconName: 'chart2',
    body: `<div class="info-box" style="margin-bottom:12px">${cfg.note}</div>
      ${cfg.list.map(e => `<div class="list-row" data-t="${e.time}">
        <span class="ic" data-icon="${e.icon}"></span>
        <div class="lr-main"><b>${e.type} · ${e.time}</b><em>${e.desc}</em></div>
        <span class="tag tag-cyan">${e.status}</span></div>`).join('') || '<div class="muted">暂无记录</div>'}`,
    footer: `<button class="btn" data-close-btn>关闭</button>`
  });
  $$('#drawerRoot .list-row').forEach(r => r.onclick = () => {
    const ev = state.events.find(e => e.time === r.dataset.t);
    if (ev) openEventDetail(ev);
  });
}

/* ------------------------------ 时间轴 ------------------------------ */
function renderTimeline() {
  const list = state.tlFilter === 'all' ? state.events : state.events.filter(e => e.cat === state.tlFilter);
  const box = $('#tlBody');
  box.innerHTML = list.map((e, i) => `
    <div class="tl-row" data-i="${i}" data-time="${e.time}">
      <span class="t-time">${e.time}</span>
      <span class="t-type"><span class="ic" data-icon="${e.icon}"></span>${e.type}</span>
      <span class="t-desc">${e.desc}</span>
      <span class="t-src">${e.src}</span>
      <span class="t-st"><i class="tag ${e.tone === 'red' ? 'tag-red' : e.tone === 'yellow' ? 'tag-yellow' : e.tone === 'green' ? 'tag-green' : 'tag-cyan'}">${e.status}</i></span>
    </div>`).join('');
  hydrateIcons(box);
}

function initTimeline() {
  renderTimeline();
  $('#tlFilters').addEventListener('click', e => {
    const c = e.target.closest('.chip'); if (!c) return;
    state.tlFilter = c.dataset.f;
    $$('#tlFilters .chip').forEach(x => x.classList.toggle('active', x === c));
    renderTimeline();
  });
  $('#tlBody').addEventListener('click', e => {
    const row = e.target.closest('.tl-row'); if (!row) return;
    const ev = state.events.find(x => x.time === row.dataset.time && x.desc === row.children[2].textContent) ||
      state.events[+row.dataset.i];
    if (ev) openEventDetail(ev);
  });
  $('#tlExport').addEventListener('click', () => {
    const rows = [['时间', '事件类型', '事件描述', '来源', '状态']]
      .concat(state.events.map(e => [e.time, e.type, e.desc, e.src, e.status]));
    const csv = '\uFEFF' + rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `巡检操作日志_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    toast('操作日志已导出 CSV', 'ok');
  });
}

function openEventDetail(ev) {
  modal({
    title: `${ev.type} · ${ev.time}`, iconName: ev.icon, width: 640,
    body: `<div class="status-flow" style="margin-bottom:12px">
        <span class="sf done">${ev.type}</span><span class="arw">›</span>
        <span class="sf now">${ev.status}</span>
      </div>
      <dl class="kv">
        <dt>事件描述</dt><dd>${ev.desc}</dd>
        <dt>来源</dt><dd>${ev.src}</dd>
        <dt>分类</dt><dd>${{ order: '工单', agent: 'Agent 融合分析', alarm: '异常识别', robot: '人机协同', system: '系统' }[ev.cat] || ev.cat}</dd>
        <dt>详情</dt><dd>${ev.detail || '—'}</dd>
      </dl>
      <div class="sec-t" style="margin-top:14px">工具调用记录（trace）</div>
      <div class="info-box mono" style="font-size:12px;line-height:1.8">
        trace_id=TR-20250116-${ev.time.replace(/:/g, '')}<br>
        tools: get_latest_pair → detect_rgb_ir → check_event_rules → query_available_resources → dispatch_task<br>
        result: ok · duration 842ms · rules: R02/R03/R06
      </div>`,
    footer: `<button class="btn" data-close-btn>关闭</button>
      <button class="btn btn-primary" id="evCopy"><span class="ic" data-icon="clipboard"></span>复制事件编号</button>`
  });
  const b = $('#evCopy'); if (b) b.onclick = () => {
    navigator.clipboard?.writeText(`EV-20250116-${ev.time.replace(/:/g, '')}`).catch(() => {});
    toast('事件编号已复制', 'ok', 1600);
  };
}

/* ------------------------------ 事件写入 ------------------------------ */
export function addEvent(ev) {
  state.events.unshift(ev);
  renderTimeline();
  const first = $('#tlBody .tl-row');
  if (first) first.classList.add('flash');
}

export function nowTime() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/* ------------------------------ 工单详情 ------------------------------ */
export function openWorkOrder(id) {
  const wo = WORK_ORDERS.find(w => w.id === id);
  if (!wo) return;
  const active=!['已关闭','已取消'].includes(wo.state);
  const panel=drawer({
    title: wo.id, sub: `${wo.type} · ${wo.state}`, iconName: 'clipboard-list',
    body: `<div class="status-flow" style="margin-bottom:14px">
        <span class="sf done">生成</span><span class="arw">›</span>
        <span class="sf ${active ? 'now' : 'done'}">${wo.state}</span>
      </div>
      <dl class="kv">
        <dt>关联事件</dt><dd class="mono">${wo.event}</dd>
        <dt>位置</dt><dd>${wo.floor} · ${wo.room}（示意房间）</dd>
        <dt>派发对象</dt><dd>${wo.owner}</dd>
        <dt>生成时间</dt><dd>${wo.created}</dd>
        <dt>规则依据</dt><dd>${wo.rule}</dd>
        <dt>说明</dt><dd data-order-note></dd>
      </dl>
      <div class="sec-t" style="margin-top:16px">执行记录</div>
      <div class="steps">
        <div class="step done"><b>事件生成</b><em>${wo.created} · Agent 工具链完成</em></div>
        <div class="step ${wo.state !== '待处理' ? 'done' : 'now'}"><b>资源派发</b><em>${wo.owner}</em></div>
        ${wo.state==='已取消' ? '<div class="step done"><b>派单已撤回</b><em>本次派单结束</em></div>' : `<div class="step ${wo.state === '已关闭' ? 'done' : ''}"><b>人工确认并关闭</b><em>${wo.state === '已关闭' ? '处理意见已写入' : '等待授权保安提交处理意见（R07）'}</em></div>`}
      </div>`,
    footer: `<button class="btn" data-close-btn>关闭</button>
      <button class="btn" id="woAppend"><span class="ic" data-icon="download"></span>导出证据包</button>
      ${active?'<button class="btn" id="woCancel">取消派单</button><button class="btn btn-primary" id="woClose">提交处理意见</button>':''}`
  });
  panel.el.querySelector('[data-order-note]').textContent=wo.note;
  function finishOrder(status) {
    wo.state=status;
    for(const id of wo.resourceIds || []) {
      const resource=RESOURCES.find(r=>r.id===id);
      resource.busy=WORK_ORDERS.some(w=>w.state==='执行中' && w.resourceIds?.includes(id));
      const robot=ROBOTS.find(r=>r.id===id);
      if(robot) robot.busy=resource.busy;
    }
    initRobots();
    hydrateIcons($('#robotList'));
    refreshWorkOrders();
    panel.close();
  }
  const cancel=panel.el.querySelector('#woCancel');
  if(cancel) cancel.onclick=async()=>{
    if (!await confirmBox({title:'取消派单',okText:'确认取消派单',cancelText:'保留派单',text:`取消工单 ${wo.id} 并释放本次派发占用的资源？`})) return;
    finishOrder('已取消');
    addEvent({time:nowTime(),type:'取消派单',icon:'clipboard-list',cat:'order',desc:`${wo.id} 已取消派单`,src:'值班人员',status:'已取消',tone:'yellow',detail:'本次派单已撤回。'});
    toast('已取消派单 '+wo.id,'ok');
  };
  const c = panel.el.querySelector('#woClose'); if (c) c.onclick = () => {
    confirmBox({ title: '提交处理意见', okText: '提交并关闭',
      text: `工单 <b>${wo.id}</b>：提交后将校验操作者角色与处理意见完整性（规则 R07）。<br><br>处理意见：已现场核实，设备温度恢复正常，人员为授权维护人员。` })
      .then(ok => {
        if (!ok) return;
        finishOrder('已关闭');
        toast(`工单 ${wo.id} 已关闭，证据与日志已归档`, 'ok', 3000);
        addEvent({ time: nowTime(), type: '工单关闭', icon: 'check-circle', cat: 'order', desc: `工单 #${wo.id} 已由保安提交处理意见并关闭`, src: '保安 李娜', status: '已关闭', tone: 'green', detail: '状态 PENDING_CLOSE → CLOSED；证据引用与日志已写入本地库。' });
      });
  };
  const a = $('#woAppend'); if (a) a.onclick = () => toast('证据包（图片 + JSON 日志）已打包下载', 'ok');
}

/* ------------------------------ 初始化 ------------------------------ */
function init() {
  scaleStage();
  hydrateIcons();
  initHeader();
  initNav();
  initOverview();
  initFloors();
  initPeople();
  initRobots();
  initCameras();
  initAI();
  initStats();
  initTimeline();
  initScene(state, { selectFloor, openCamera, openRobot, openPerson, toast, addEvent, nowTime });
  initPages({
    state, selectFloor, openCamera, openWorkOrder, dispatchDialog, toast, addEvent, nowTime,
    openPerson, openRobot
  });

  // 全局快捷键
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if ($('#modalRoot').childElementCount || $('#drawerRoot').childElementCount) import('./ui.js').then(m => m.closeTopModal());
      else if (!$('#pageRoot').hidden) import('./pages.js').then(m => m.closePage());
      return;
    }
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    if (!$('#pageRoot').hidden || $('#modalRoot').childElementCount || $('#drawerRoot').childElementCount) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const views = Array.from(document.querySelectorAll('#viewTabs button'), b => b.dataset.view);
      const step = e.key === 'ArrowRight' ? 1 : -1;
      scene.setView(views[(views.indexOf(state.view) + step + views.length) % views.length]);
      e.preventDefault();
    }
    if (e.key === 'f' || e.key === 'F') toggleFullscreen();
    if (e.key === 'r' || e.key === 'R') { scene.resetView(); toast('视图已复位', 'ok', 1200); }
    if (/^[1-6]$/.test(e.key)) { selectFloor('F' + e.key); }
  });

  // 数据回放：每 8 秒追加一条“回放”日志（可关闭）
  let n = 0;
  setInterval(() => {
    if (document.hidden) return;
    n++;
    if (n % 3 !== 0) return;
    const casual = [
      { type: '视频巡检', icon: 'cctv', cat: 'system', desc: '定时抽帧检测完成：32 路摄像头，未发现新增异常', src: '系统', status: '已完成', tone: 'green', detail: '抽帧间隔 5s；检测器 ACSR；本批次耗时 1.8s。' },
      { type: '定位上报', icon: 'robot2', cat: 'robot', desc: `巡检机器人 R-02 上报新位置（F4 西侧走廊）`, src: '机器人 R-02', status: '已上报', tone: 'cyan', detail: '局部坐标系 building-local；非真实 SLAM 定位。' }
    ];
    const e = ROBOTS[1].online ? casual[Math.floor(Math.random() * casual.length)] : casual[0];
    addEvent({ time: nowTime(), ...e });
  }, 8000);

  console.info('%c 河套学院智慧巡检指挥中心 · 前端演示已启动 ', 'background:#0b2d4c;color:#8fe9ff;padding:3px 8px;border-radius:3px');
}

document.addEventListener('DOMContentLoaded', init);

export function openAiDetailPublic() { openAiDetail(); }
export { state as appState };
