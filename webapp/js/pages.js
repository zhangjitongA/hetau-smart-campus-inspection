/* =====================================================================
   全屏工作台页面：数字孪生 / 实时监控 / 异常事件 / 工单 / 分析 / 设置 / 调度
   ===================================================================== */
import { hydrateIcons, icon } from './icons.js';
import { $, $$, h, modal, drawer, toast, confirmBox } from './ui.js';
import { FLOORS, PEOPLE, ROBOTS, CAMERAS, WORK_ORDERS, RESOURCES, SUMMARY, SITE, AI_CASE } from './data.js';
import { BUILDING } from './building.js';

let api = {};
let current = null;
let viewer = null;

const PAGE_META = {
  twin: { t: '数字孪生 · 教学科研综合楼', s: 'GLB 体量模型（地上 6 层，楼层/房间独立节点）', icon: 'diamond' },
  monitor: { t: '实时监控中心', s: '4 路在屏 / 共 32 路接入 · 回放模式', icon: 'cctv' },
  events: { t: '异常事件', s: '按规则生成、可追溯的待复核事件', icon: 'alert-box' },
  orders: { t: '工单管理', s: '派单 / 接单 / 处理意见 / 关闭校验', icon: 'clipboard-list' },
  analytics: { t: '统计分析', s: '巡检效率、事件分布与处置时长', icon: 'analytics' },
  settings: { t: '系统设置', s: '运行模式、规则阈值与接口配置', icon: 'gear' },
  resources: { t: '资源调度', s: '机器人与保安的在线 / 占用状态', icon: 'users' }
};

export function initPages(a) { api = a; }

export function openPage(key, opts = {}) {
  if (viewer) { viewer.dispose(); viewer = null; }
  if (!PAGE_META[key]) key = 'twin';
  const root = $('#pageRoot');
  root.hidden = false;
  const meta = PAGE_META[key];
  root.innerHTML = `
    <div class="page-hd">
      <button class="icon-btn" id="pgBack" title="返回大屏 (Esc)"><span class="ic" data-icon="arrow-left"></span></button>
      <span class="ic ic-34" data-icon="${meta.icon}" style="color:#8fd4f5"></span>
      <div><h2>${meta.t}</h2><div class="p-sub">${meta.s}</div></div>
      <div class="p-right" id="pgActions"></div>
    </div>
    <div class="page-body" id="pgBody"></div>`;
  hydrateIcons(root);
  $('#pgBack').onclick = closePage;

  const body = $('#pgBody');
  current = key;
  if (key === 'twin') pageTwin(body, opts);
  else if (key === 'monitor') pageMonitor(body);
  else if (key === 'events') pageEvents(body);
  else if (key === 'orders') pageOrders(body);
  else if (key === 'analytics') pageAnalytics(body);
  else if (key === 'settings') pageSettings(body);
  else if (key === 'resources') pageResources(body);
}

export function closePage() {
  const root = $('#pageRoot');
  if (!root.hidden) {
    if (viewer) { viewer.dispose(); viewer = null; }
    root.hidden = true;
    root.innerHTML = '';
    current = null;
  }
}

/* ============================ 数字孪生 / 3D ============================ */
async function pageTwin(body, opts) {
  body.style.padding = '0';
  body.innerHTML = `
    <div class="three-wrap" id="twWrap">
      <div class="loading" id="twLoading"><div><div class="spin"></div>正在加载 GLB 模型…</div></div>
      <div class="three-hud">
        <span class="tag tag-cyan">真实 GLB · 可旋转 / 缩放 / 点选楼层</span>
        <span class="tag" id="twStat">模型信息加载中…</span>
      </div>
      <div class="three-side">
        <h4>楼层（点击定位 / 高亮）</h4>
        <div class="ts-row" id="twFloors"></div>
        <h4 style="margin-top:14px">视图</h4>
        <div class="ts-row">
          <button class="chip" id="twSingle" aria-pressed="false">仅看本层</button>
          <button class="chip" id="twExplode">楼层拆解</button>
          <button class="chip" id="twReset">复位视角</button>
          <button class="chip" id="twAuto">自动旋转</button>
        </div>
        <h4 style="margin-top:14px">当前点选</h4>
        <div class="info-box" id="twPick" style="font-size:12px">点击模型中的楼层或房间查看节点信息。</div>
        <h4 style="margin-top:14px">说明</h4>
        <div class="info-box" style="font-size:11.5px">模型为示意数字孪生：外观参照公开资料建模，房间布局为模拟（isSchematic=true），不代表真实楼层图纸。</div>
      </div>
      <div class="three-legend">
        <span><i style="background:#3adc96"></i>正常楼层</span>
        <span><i style="background:#1c6f9a"></i>当前选中</span>
        <span><i style="background:#ffc73f"></i>预警</span>
        <span><i style="background:#ff5566"></i>异常</span>
      </div>
    </div>`;
  hydrateIcons(body);
  const actions = $('#pgActions');
  actions.innerHTML = `<span class="tag tag-green">载入中</span>`;

  const floorsBox = $('#twFloors');
  floorsBox.innerHTML = FLOORS.map(f => `<button class="chip" data-f="${f.id}">${f.id}</button>`).join('') +
    `<button class="chip" data-f="B1">B1</button>`;

  const wrap = $('#twWrap');
  try {
    const mod = await import('./three-view.js');
    if (!wrap.isConnected) return;
    viewer = mod.createViewer(wrap, {
      explode: !!opts.explode,
      onSelect: (name) => {
        const map = { FLOOR_01: 'F1', FLOOR_02: 'F2', FLOOR_03: 'F3', FLOOR_04: 'F4', FLOOR_05: 'F5', FLOOR_06: 'F6', FLOOR_B1: 'B1' };
        const fid = map[name] || 'F3';
        $$('#twFloors .chip').forEach(c => c.classList.toggle('active', c.dataset.f === fid));
        const fl = BUILDING.floors.find(f => f.id === fid.replace('F', 'F0'));
        $('#twPick').innerHTML = `<b>${fid}</b> · ${(FLOORS.find(f => f.id === fid) || {}).zone || ''}<br>
          节点：<span class="mono">${name}</span><br>
          房间数：${fl ? fl.rooms.length : '—'}（示意）`;
      },
      onPick: ({ room, floor }) => {
        if (room) {
          const rid = room.replace('ROOM_', '').replace(/_/g, '-');
          $('#twPick').innerHTML = `<b>${rid}</b><br>节点：<span class="mono">${room}</span><br>
            <span class="muted">示意房间，可返回大屏查看该房间的巡检状态。</span>`;
        }
      }
    });
    const info = await viewer.ready;
    if (!wrap.isConnected) return;
    actions.innerHTML = '<span class="tag tag-green">模型已就绪</span>';
    $('#twLoading').remove();
    $('#twStat').textContent = `网格 ${info.meshes} · 三角面 ${(info.tris / 1000).toFixed(0)}k · 尺寸 ${info.size.x.toFixed(0)}×${info.size.z.toFixed(0)}×${info.size.y.toFixed(0)} m`;
    viewer.setSelected('FLOOR_03');
    viewer.setExplode(!!opts.explode);
    if (opts.explode) { $('#twExplode').classList.add('active'); }
  } catch (err) {
    if (!wrap.isConnected) return;
    viewer?.dispose(); viewer = null;
    actions.textContent = '加载失败';
    console.error(err);
    const l = $('#twLoading');
    if (l) l.innerHTML = `<div style="text-align:center;max-width:420px">
      <div style="font-size:15px;color:#ffc8ce;margin-bottom:8px">3D 模型加载失败</div>
      <div style="font-size:12.5px;line-height:1.6">${String(err.message || err)}<br><br>
      请确认通过 http 服务访问（不要直接双击 index.html），并检查
      <span class="mono">assets/hetau_teaching_building.glb</span> 是否存在。</div></div>`;
    $('#twStat').textContent = '模型未加载';
    return;
  }

  floorsBox.addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b || !viewer) return;
    const map = { F1: 'FLOOR_01', F2: 'FLOOR_02', F3: 'FLOOR_03', F4: 'FLOOR_04', F5: 'FLOOR_05', F6: 'FLOOR_06', B1: 'FLOOR_B1' };
    $$('#twFloors .chip').forEach(c => c.classList.toggle('active', c === b));
    if (single.getAttribute('aria-pressed')==='true') viewer.showInterior(map[b.dataset.f]);
    else viewer.setSelected(map[b.dataset.f]);
  });
  const single=$('#twSingle');
  function markSingle(on) {
    single.classList.toggle('active',on);
    single.setAttribute('aria-pressed',on);
  }
  single.onclick=()=>{
    const on=single.getAttribute('aria-pressed')!=='true';
    markSingle(on);
    if(on) {
      if(viewer.state.explode) viewer.setExplode(false);
      $('#twExplode').classList.remove('active');
      viewer.showInterior(viewer.state.selected);
    } else viewer.resetCamera();
  };
  $('#twExplode').onclick = (e) => {
    markSingle(false);
    const on = !e.currentTarget.classList.contains('active');
    e.currentTarget.classList.toggle('active', on);
    viewer && viewer.setExplode(on);
    toast(`楼层${on ? '拆解' : '合并'}视图`, 'ok', 1400);
  };
  $('#twReset').onclick = () => { markSingle(false); viewer.resetCamera(); };
  $('#twAuto').onclick = (e) => {
    const on = !e.currentTarget.classList.contains('active');
    e.currentTarget.classList.toggle('active', on);
    viewer && viewer.setAutoRotate(on);
    toast(on ? '已开启自动旋转' : '已暂停自动旋转', 'ok', 1400);
  };
}

/* ============================ 实时监控 ============================ */
function pageMonitor(body) {
  const extra = [
    { id: 'C21-F6-机房', zone: '六层机房', state: 'off' },
    { id: 'C24-F2-阅览区', zone: '二层阅览区', state: 'off' },
    { id: 'C27-F5-办公区', zone: '五层办公区', state: 'off' },
    { id: 'C30-B1-设备间', zone: '地下一层', state: 'off' }
  ];
  body.innerHTML = `
    <div class="grid-4" style="margin-bottom:16px">
      ${kpi('在屏画面', 4, '路', '4 路实时回放 · 其余 28 路待上墙')}
      ${kpi('在线设备', 32, '台', '摄像头 32 / 32 在线', 'ok')}
      ${kpi('异常关注', 1, '路', 'C12-F3-R02 视频 + 红外', 'bad')}
      ${kpi('最近更新', '14:28:37', '', '抽帧间隔 5s · 回放模式')}
    </div>
    <div class="panel" style="margin-bottom:16px">
      <div class="panel-hd"><h3>监控画面墙</h3><div class="ph-right">
        <span class="tag tag-yellow">回放模式（示例素材，非实时流）</span></div></div>
      <div class="wall">${CAMERAS.map(camTile).join('')}${extra.map(e => `
        <div class="cam" style="border-style:dashed;opacity:.65" data-off="${e.id}">
          <div class="cam-hd"><b>${e.id}</b><span class="cam-on off"><i class="g"></i>未接入</span></div>
          <div style="position:absolute;inset:24px 0 0;display:grid;place-items:center;color:#5f819c;font-size:12px;background:
            repeating-linear-gradient(45deg,rgba(30,70,110,.12) 0 10px,transparent 10px 20px)">
            ${e.zone} · 无信号</div>
        </div>`).join('')}</div>
    </div>
    <div class="panel">
      <div class="panel-hd"><h3>设备清单</h3><div class="ph-right"><span class="tag">共 ${32} 路</span></div></div>
      <table class="dtable"><thead><tr><th>编号</th><th>位置</th><th>模式</th><th>状态</th><th>最近更新</th><th>操作</th></tr></thead>
      <tbody>${CAMERAS.map(c => `<tr data-cam="${c.id}">
        <td class="mono">${c.name}</td><td>${c.zone}</td><td>${c.mode === 'IR' ? '热成像' : '可见光'}</td>
        <td><span class="tag ${c.alarm ? 'tag-red' : 'tag-green'}">${c.alarm ? '异常关注' : '在线'}</span></td>
        <td class="mono">${c.updated}</td><td><span class="tag tag-cyan">查看画面</span></td></tr>`).join('')}
      </tbody></table>
    </div>`;
  body.addEventListener('click', e => {
    const cam = e.target.closest('[data-cam]');
    if (cam) api.openCamera(cam.dataset.cam);
    const off = e.target.closest('[data-off]');
    if (off) toast(`${off.dataset.off} 未接入视频流（演示环境仅 4 路示例素材）`, 'warn');
  });
}

function camTile(c) {
  return `<div class="cam${c.alarm ? ' alarm' : ''}" data-cam="${c.id}">
    <div class="cam-hd"><b>${c.alarm ? c.name + '（异常）' : c.name}</b>
      <span class="cam-on"><i class="g"></i>在线</span><span class="hd-tag">${c.quality}</span></div>
    <img src="${c.photo}" alt="${c.name}">
    <div class="cam-rec"><i></i>REC ${c.updated}</div>
  </div>`;
}

/* ============================ 异常事件 ============================ */
function pageEvents(body) {
  const list = api.state.events;
  body.innerHTML = `
    <div class="grid-4" style="margin-bottom:16px">
      ${kpi('异常事件', SUMMARY.abnormal, '项', '其中 1 项待人工确认', 'bad')}
      ${kpi('预警事件', SUMMARY.warning, '项', '温度/电量阈值触发', 'warn')}
      ${kpi('已处理', SUMMARY.handled, '项', '含自动闭环 9 项', 'ok')}
      ${kpi('闭环率', SUMMARY.closedLoop, '%', '目标 ≥ 90%', 'ok')}
    </div>
    <div class="panel">
      <div class="panel-hd"><h3>事件列表</h3><div class="ph-right">
        <span class="tag tag-cyan">全部规则编号可追溯</span></div></div>
      <table class="dtable"><thead><tr><th>时间</th><th>类型</th><th>事件描述</th><th>来源</th><th>状态</th><th>详情</th></tr></thead>
      <tbody>${list.map((e, i) => `<tr data-ev="${i}">
        <td class="mono">${e.time}</td>
        <td>${e.type}</td>
        <td style="white-space:normal;max-width:620px">${e.desc}</td>
        <td>${e.src}</td>
        <td><span class="tag ${e.tone === 'red' ? 'tag-red' : e.tone === 'yellow' ? 'tag-yellow' : e.tone === 'green' ? 'tag-green' : 'tag-cyan'}">${e.status}</span></td>
        <td><span class="tag tag-cyan">查看</span></td></tr>`).join('')}
      </tbody></table>
    </div>`;
  body.addEventListener('click', e => {
    const tr = e.target.closest('[data-ev]');
    if (tr) {
      const ev = api.state.events[+tr.dataset.ev];
      modal({
        title: `${ev.type} · ${ev.time}`, iconName: ev.icon, width: 640,
        body: `<dl class="kv"><dt>事件描述</dt><dd>${ev.desc}</dd><dt>来源</dt><dd>${ev.src}</dd>
          <dt>详情</dt><dd>${ev.detail || '—'}</dd><dt>状态</dt><dd>${ev.status}</dd></dl>
          <div class="info-box" style="margin-top:12px;font-size:12px">trace_id=TR-20250116-${ev.time.replace(/:/g, '')} · 工具链与规则编号记录在本地日志中。</div>`,
        footer: `<button class="btn" data-close-btn>关闭</button>`
      });
    }
  });
}

/* ============================ 工单管理 ============================ */
export function refreshWorkOrders() {
  if (current==='orders') pageOrders($('#pgBody'));
  if (current==='resources') pageResources($('#pgBody'));
}
function pageOrders(body) {
  body.innerHTML = `
    <div class="grid-4" style="margin-bottom:16px">
      ${kpi('工单总数', WORK_ORDERS.length, '单', `含已取消 ${WORK_ORDERS.filter(w=>w.state==='已取消').length} 单`)}
      ${kpi('执行中', WORK_ORDERS.filter(w => w.state === '执行中').length, '单', '机器人与保安协同', 'warn')}
      ${kpi('待处理', WORK_ORDERS.filter(w => w.state === '待处理').length, '单', '资源不足自动转待处理', 'bad')}
      ${kpi('已关闭', WORK_ORDERS.filter(w => w.state === '已关闭').length, '单', '均含处理意见', 'ok')}
    </div>
    <div class="panel" style="margin-bottom:16px">
      <div class="panel-hd"><h3>工单列表</h3><div class="ph-right">
        <button class="btn btn-sm btn-primary" id="pgNewOrder"><span class="ic" data-icon="user-add"></span>新建派单</button></div></div>
      <table class="dtable"><thead><tr><th>工单号</th><th>位置</th><th>类型</th><th>派发对象</th><th>规则</th><th>状态</th><th>创建时间</th></tr></thead>
      <tbody>${WORK_ORDERS.map(w => `<tr data-wo="${w.id}">
        <td class="mono">${w.id}</td><td>${w.floor} · ${w.room}</td><td>${w.type}</td><td>${w.owner}</td>
        <td class="mono">${w.rule}</td>
        <td><span class="tag ${w.state === '已关闭' ? 'tag-green' : w.state === '待处理' ? 'tag-red' : 'tag-yellow'}">${w.state}</span></td>
        <td class="mono">${w.created}</td></tr>`).join('')}</tbody></table>
    </div>
    <div class="grid-2">
      <div class="panel"><div class="panel-hd"><h3>状态机流转（后端校验）</h3></div>
        <div style="padding:16px" class="status-flow">
          <span class="sf done">PENDING_REVIEW</span><span class="arw">›</span>
          <span class="sf done">VERIFYING</span><span class="arw">›</span>
          <span class="sf now">PENDING_CLOSE</span><span class="arw">›</span>
          <span class="sf">CLOSED</span>
        </div>
        <div style="padding:0 16px 16px" class="info-box">
          资源不足 → <b>PENDING_DISPATCH</b>；证据不足 → <b>PENDING_EVIDENCE</b>。
          所有迁移由后端校验，前端只展示结果；关单需要授权保安 + 处理意见（R07）。
        </div></div>
      <div class="panel"><div class="panel-hd"><h3>派单幂等与校验</h3></div>
        <div style="padding:16px;font-size:13px;line-height:1.9;color:#cfe4f4">
          ① 派单前查询资源在线 + 空闲（R04 / R05）<br>
          ② 相同 event_id + resource_id 重复提交只建一单<br>
          ③ 机器人拒单 / 失败时记录原因并释放资源<br>
          ④ 前端传入的身份不被信任，角色由会话校验<br>
          ⑤ 工具超时返回明确失败状态，不显示为完成
        </div></div>
    </div>`;
  hydrateIcons(body);
  $('#pgNewOrder').onclick = () => api.dispatchDialog();
  body.onclick = e => {
    const tr = e.target.closest('[data-wo]');
    if (tr) api.openWorkOrder(tr.dataset.wo);
  };
}

/* ============================ 统计分析 ============================ */
function pageAnalytics(body) {
  const hours = [2, 3, 1, 4, 6, 5, 8, 4, 7, 3, 5, 6, 4, 9, 5];
  const maxH = Math.max(...hours);
  body.innerHTML = `
    <div class="grid-4" style="margin-bottom:16px">
      ${kpi('巡检完成率', SUMMARY.completion, '%', '较昨日 +2.1%', 'ok')}
      ${kpi('平均处置时长', 12.4, '分钟', '近 7 天均值')}
      ${kpi('自动闭环率', 69, '%', '9 / 13 无需人工介入', 'ok')}
      ${kpi('人工复核', 4, '次', '均为证据不足场景', 'warn')}
    </div>
    <div class="grid-2" style="margin-bottom:16px">
      <div class="panel" style="height:300px"><div class="panel-hd"><h3>今日事件量（按小时）</h3><div class="ph-right"><span class="tag">合计 ${hours.reduce((a, b) => a + b, 0)} 条</span></div></div>
        <div style="padding:14px 16px"><svg viewBox="0 0 600 210" style="width:100%;height:220px">
          ${hours.map((v, i) => {
            const x = 24 + i * 38, hgt = (v / maxH) * 150;
            return `<rect x="${x}" y="${172 - hgt}" width="20" height="${hgt}" rx="3" fill="url(#ga)"/>
              <text x="${x + 10}" y="190" fill="#6f93b0" font-size="10" text-anchor="middle">${i + 8}h</text>
              <text x="${x + 10}" y="${166 - hgt}" fill="#9fc3dd" font-size="10" text-anchor="middle">${v}</text>`;
          }).join('')}
          <defs><linearGradient id="ga" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#7fe3ff"/><stop offset="1" stop-color="#1b6fb5"/></linearGradient></defs>
          <line x1="16" y1="172" x2="588" y2="172" stroke="rgba(80,150,200,.4)"/>
        </svg></div></div>
      <div class="panel" style="height:300px"><div class="panel-hd"><h3>各楼层巡检进度</h3></div>
        <div style="padding:18px 20px">
          ${FLOORS.map(f => `<div style="margin-bottom:14px">
            <div style="display:flex;justify-content:space-between;font-size:13px;color:#cfe4f4">
              <span>${f.id} · ${f.zone}</span><b>${f.progress}%</b></div>
            <div class="bar ${f.state === 'abnormal' ? 'bad' : f.state === 'warning' ? 'warn' : ''}" style="margin-top:6px;height:9px">
              <i style="width:${f.progress}%"></i></div></div>`).join('')}
        </div></div>
    </div>
    <div class="panel"><div class="panel-hd"><h3>能力边界与数据说明</h3></div>
      <div style="padding:16px;font-size:13px;line-height:2;color:#cfe4f4">
        · 本页统计来自演示数据集，不代表真实设备长期运行指标；<br>
        · 摄像头为示例素材回放，非实时流；机器人位姿为模拟上报；<br>
        · 三维房间布局为示意（isSchematic=true），不含真实楼层图纸信息；<br>
        · 接入真实后端后，只需将 <span class="mono">/api/dashboard/overview</span> 数据替换本页数据源。
      </div></div>`;
}

/* ============================ 系统设置 ============================ */
function pageSettings(body) {
  body.innerHTML = `
    <div class="grid-2" style="margin-bottom:16px">
      <div class="panel"><div class="panel-hd"><h3>运行模式</h3></div>
        <div style="padding:16px">
          ${[['视频源', '示例素材回放（4 路）', '回放'],
             ['感知推理', '预计算检测结果 + 本地归一化', '预计算'],
             ['机器人与保安', '模拟端（不接真实设备）', '模拟'],
             ['大模型 Agent', '本地规则 + 可替换为在线模型', '规则']].map(([a, b, c]) => `
            <div class="list-row" style="cursor:default">
              <div class="lr-main"><b>${a}</b><em>${b}</em></div>
              <span class="tag tag-yellow">${c}</span></div>`).join('')}
          <div class="info-box" style="margin-top:12px;font-size:12px">${SITE.sourceNote}</div>
        </div></div>
      <div class="panel"><div class="panel-hd"><h3>规则阈值</h3></div>
        <div style="padding:16px">
          <div class="form-row"><label>夜间限制时段</label><input type="text" value="22:00 – 06:00"></div>
          <div class="form-row"><label>红外温度阈值（℃）</label><input type="text" value="38"></div>
          <div class="form-row"><label>重复事件关联窗口（分钟）</label><input type="text" value="10"></div>
          <div class="form-row"><label>边界容差（像素）</label><input type="text" value="12"></div>
          <button class="btn btn-primary" id="pgSaveCfg"><span class="ic" data-icon="check"></span>保存配置</button>
        </div></div>
    </div>
    <div class="grid-2">
      <div class="panel"><div class="panel-hd"><h3>接口契约</h3></div>
        <table class="dtable"><thead><tr><th>方法</th><th>路径</th><th>说明</th></tr></thead><tbody>
          ${[['GET', '/api/dashboard/overview', '全局指标'],
             ['GET', '/api/buildings', '楼栋与楼层'],
             ['GET', '/api/floors/{id}/rooms', '房间状态'],
             ['GET', '/api/cameras', '摄像头与画面地址'],
             ['GET', '/api/patrol/personnel', '巡检人员'],
             ['GET', '/api/patrol/robots', '机器人状态'],
             ['GET', '/api/events', '异常事件'],
             ['WS', '/ws/monitor', '实时状态推送']].map(r =>
            `<tr style="cursor:default"><td class="mono">${r[0]}</td><td class="mono">${r[1]}</td><td>${r[2]}</td></tr>`).join('')}
        </tbody></table></div>
      <div class="panel"><div class="panel-hd"><h3>部署与访问</h3></div>
        <div style="padding:16px;font-size:13px;line-height:2;color:#cfe4f4">
          · 启动：双击 <span class="mono">start.bat</span>，或 <span class="mono">python -m http.server 8080</span><br>
          · 本机：<span class="mono">http://127.0.0.1:8080</span><br>
          · 局域网：<span class="mono">http://&lt;本机IP&gt;:8080</span>（手机与电脑需同一网段）<br>
          · 检查：防火墙端口放行、跨域配置、GLB 与图片资源可访问<br>
          · 自适应：画布 1672×941 等比缩放，适配任意分辨率
        </div></div>
    </div>`;
  hydrateIcons(body);
  $('#pgSaveCfg').onclick = () => toast('规则配置已保存（演示环境写入 localStorage）', 'ok');
}

/* ============================ 资源调度 ============================ */
function pageResources(body) {
  body.innerHTML = `
    <div class="grid-2" style="margin-bottom:16px">
      <div class="panel"><div class="panel-hd"><h3>可用资源</h3>
        <div class="ph-right"><span class="tag tag-green">${RESOURCES.filter(r=>r.online && !r.busy).length} 个空闲</span></div></div>
        <div style="padding:12px">
          ${RESOURCES.map(r => `<div class="list-row" style="cursor:default">
            <span class="ic" data-icon="${r.kind === 'robot' ? 'robot2' : 'user'}"></span>
            <div class="lr-main"><b>${r.name}</b><em>${r.pos} · ${r.extra}</em></div>
            <span class="tag ${r.busy ? 'tag-yellow' : 'tag-green'}">${!r.online ? '离线' : r.busy ? '占用中' : '空闲'}</span>
          </div>`).join('')}
        </div></div>
      <div class="panel"><div class="panel-hd"><h3>调度决策逻辑</h3></div>
        <div style="padding:16px">
          <div class="steps">
            <div class="step done"><b>query_available_resources(zone, taskType)</b><em>返回在线且空闲的机器人 / 保安</em></div>
            <div class="step done"><b>R04 优先机器人复核</b><em>创建任务并占用资源（一次写入）</em></div>
            <div class="step now"><b>R05 机器人不可用 → 改派保安</b><em>无人可用则进入 PENDING_DISPATCH</em></div>
            <div class="step"><b>任务完成释放资源</b><em>失败/拒单记录原因后释放</em></div>
          </div>
          <button class="btn btn-primary" id="pgDispatch" style="margin-top:12px"><span class="ic" data-icon="send"></span>模拟派单</button>
        </div></div>
    </div>
    <div class="panel"><div class="panel-hd"><h3>最近调度记录</h3></div>
      <table class="dtable"><thead><tr><th>时间</th><th>事件</th><th>动作</th><th>结果</th></tr></thead><tbody>
        ${api.state.events.filter(e => ['order', 'robot', 'agent'].includes(e.cat)).slice(0, 6).map(e =>
          `<tr style="cursor:default"><td class="mono">${e.time}</td><td>${e.type}</td><td>${e.desc}</td>
           <td><span class="tag tag-cyan">${e.status}</span></td></tr>`).join('')}
      </tbody></table></div>`;
  hydrateIcons(body);
  $('#pgDispatch').onclick = () => api.dispatchDialog();
}

function kpi(label, val, unit, foot, cls = '') {
  return `<div class="kpi ${cls}"><em>${label}</em><strong>${val}<small>${unit}</small></strong>
    <div class="kpi-foot">${foot}</div></div>`;
}
