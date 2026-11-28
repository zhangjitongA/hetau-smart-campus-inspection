# 河套学院 · 智慧校园多模态巡检与协同管理平台

面向深圳河套学院教学科研综合楼的**人—机—摄协同巡检智能体**实训项目（三人团队 · 第四题）。

> 目标：摄像头发现 → 机器人复核 → 保安处置 → Agent 记录归档的完整闭环，
> 保留规则依据、工具调用与状态变化，可追溯、可复现。

---

## 一、分支约定

| 分支 | 内容 | 说明 |
|---|---|---|
| `main` | 仓库骨架（README / .gitignore） | 各模块合并的基线 |
| `frontend` | **监控大屏前端**（`webapp/`） | 1672×941 可视化大屏，全部按钮可交互 |
| `backend`（规划） | Agent 调度、SQLite、工单流转、`/api/*` | 由 Agent 与数据负责人维护 |
| `perception`（规划） | RGB–IR 检测工具封装与样例 | 由感知与场景负责人维护 |

三端共用的字段约定（先统一再并行开发）：
`event_id`、`task_id`、`camera_id`、`zone_id`、`resource_id`、
状态枚举 `PENDING_REVIEW / VERIFYING / PENDING_DISPATCH / PENDING_EVIDENCE / PENDING_CLOSE / CLOSED`。

---

## 二、前端快速开始

```bash
cd webapp
python -m http.server 8080 --bind 0.0.0.0
# 浏览器打开 http://127.0.0.1:8080
```

或直接双击 `webapp/start.bat`（Windows，自动起服务并打开浏览器）。

- 画布 1672×941，整页等比缩放，适配任意分辨率与手机横屏；
- 局域网访问：`http://<本机IP>:8080`（手机与电脑需同一网段，防火墙放行 8080）；
- 必须通过 http 访问，`file://` 下浏览器会拦截 ES Module 与 GLB 模型加载（页面会给出提示）。

详细说明见 [`webapp/README.md`](webapp/README.md)。

---

## 三、目录结构

```
webapp/                     监控大屏前端（见分支 frontend）
├─ index.html
├─ css/                     base / cards / panels / scene / overlays
├─ js/                      app · scene · pages · three-view · data · building · icons · ui
├─ assets/                  楼宇场景、四路监控、热成像、头像、机器人、校徽、GLB
├─ vendor/three/            本地 three.js（离线可用）
├─ preview/                 效果对比与截图
└─ start.bat
```

---

## 四、前端已实现的能力

- 1:1 复刻参考大屏：顶栏 + 七项导航 + 左四卡 + 中央三维视口 + 右三卡 + 底部时间轴；
- 三视图：`三维模型`（示意效果图 + 热点）、`楼层平面`（由 `building_manifest.json` 生成，房间可点）、`数据视图`（4 组图表）；
- 真实三维：**楼层展开 / 数字孪生** 进入 Three.js，加载 `hetau_teaching_building.glb`（439 网格 / 94k 面），可旋转缩放、楼层拆解、点选楼层；
- 全部控件可交互：楼层联动、人员/机器人抽屉、监控大图与 RGB/红外/低照度切换、派发工单（含资源忙碌校验）、标记处理、事件详情与 trace、时间轴筛选与 CSV 导出、全局搜索、全屏、快捷键。

---

## 五、能力边界（演示时必须说明）

- 中央默认视图为**示意效果图 + 交互热点**，真实三维为 GLB 体量模型；房间布局 `isSchematic=true`，**不代表真实楼层图纸**；
- 监控画面为**示例素材回放**，非实时流；其余 28 路标注「未接入」；
- 机器人与保安为**模拟端**，位姿为模拟上报，非 SLAM 定位；
- 看板数据来自 `webapp/js/data.js` 演示数据集，接入后端后替换为 `/api/*`。

接口契约（预留）：
`GET /api/dashboard/overview`、`/api/buildings`、`/api/floors/{id}/rooms`、`/api/cameras`、
`/api/patrol/personnel`、`/api/patrol/robots`、`/api/events`、`WS /ws/monitor`；
统一响应 `{ "code": 0, "message": "success", "data": {} }`，时间使用 ISO 8601。
