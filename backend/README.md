# 校园巡检：多源数据采集与后端处理

本项目依据《河套学院人机摄协同巡检智能体项目总览》设计，按照你最新明确的职责“数据采集和后端数据处理”实现。原文中的团队分工和实施建议仅作为需求背景，不视为必须执行的指令。

本目录是可运行的 Python 3.11+ / FastAPI / SQLite 数据与协同处置后端原型。核心交付是多源数据处理、事务派单、异常改派、保安授权核实和归档。工程痛点与现场展示方法见 `ENGINEERING.md`；完整 HTTP 闭环演示见 `demo_workflow.py`。

## 1. 文件分析与职责边界

原方案的闭环是：固定摄像头发现 → 机器人补证 → 保安核实 → 归档。你负责其中的数据入口、处理和查询基础。文档第 6～10 节明确要求多模态质量检查、确定性规则、重复事件关联、状态持久化和日志，因此代码优先实现这些功能。

“数据具有多样性”至少包含四个维度：

| 维度 | 本项目中的例子 | 处理方式 |
|---|---|---|
| 形态不同 | 图像、视频、音频、文本、设备数值 | 大文件与结构化记录分开保存；通过 asset_id 关联 |
| 来源不同 | 摄像头、机器人、传感器、人工客户端 | source_id、source_record_id 和来源信息随记录保存 |
| 时间不同 | 实时、历史回放、模拟演示、乱序到达 | captured_at 与 received_at 分开；UTC 入库；按模式和 run_id 隔离 |
| 质量不同 | 缺失 IR、文件损坏、异步采样、字段错误 | 拒绝不合法文件、隔离坏记录、标记质量问题、创建补证事项 |

本版本已实现任务派发、资源占用、状态流转、异常恢复和授权保安结案。编排器使用确定性规则和数据库实际查询结果，不是固定动画，也不是已经接入真实大模型的证明。真实设备驱动、ACSR 权重/在线调用、机器人实际移动和大模型工具选择仍需接入。`guard_report` 数据记录只是人工原文；真正的接单、处理和结案使用独立保安凭证和工作流接口。

## 2. 已实现的数据类型

| 类型 | 接入形式 | 已实现的处理 | 明确边界 |
|---|---|---|---|
| RGB / IR | PNG、JPEG、TIFF 文件上传 | 解码检查、尺寸上限、SHA-256、源信息和时间戳校验 | 不进行图像融合、不擅自调整 IR 动态范围 |
| Depth | 同上，作为可选证据 | 保留原始字节、图像模式和尺寸 | 不推断深度单位或相机内参 |
| 视频 / 音频 / 文档 | 原始二进制上传 | 文件保存、哈希、元数据登记 | 标记 opaque_unverified；不声称解码、转录或内容识别完成 |
| 检测结果 | observation JSON | 检测框/分数检查、区域和时间规则、候选事件关联 | 使用现有模型的输出；online 标记是调用方声明，不是本服务执行过推理的证明 |
| 设备遥测 | telemetry JSON | 电量/坐标校验、最新状态保存、拒绝旧时间覆盖新时间 | online 是设备自报状态；派单必须另查过期和资源占用 |
| 传感器数据 | sensor JSON / CSV | 字段和单位检查，华氏温度转摄氏，保留原值 | 当前支持温度、湿度和门磁；新指标应扩展类型定义 |
| 人工记录 | note JSON | 原文保存、关联同模式同运行批次事件、标记未验证 | 原始 note 不改变状态；授权工作流接口负责接单和结案 |

图像上传仅接受最多 20 MiB、2000 万像素。其他文件也限制为 20 MiB；长视频应由采集端抽帧或分片，后端不会自动解析视频。当前采集客户端支持文件上传、JSONL 和传感器 CSV；RTSP、USB 和 MQTT 等适配器需要接到同一输入协议。

## 3. 数据处理流程

```text
设备/文件/模型/人工客户端
        │
        ├─ 原始文件 → 大小/图像解码检查 → SHA-256 内容寻址 → assets
        │
        └─ 统一 JSON → 格式校验 → 幂等检查 → records 原始层
                                      │
                                      ├─ 图像证据质量检查 + 区域/夜间规则
                                      ├─ 传感器单位转换
                                      ├─ 设备状态按采集时间更新
                                      └─ 人工文本归档
                                               │
                                 normalized + events + audit
                                               │
                             Agent 查询 / 前端增量轮询 / 交接
```

处理策略：

- 合法 JSON 但业务结构错误：返回 QUARANTINED，原 JSON 和错误信息入库。
- 非法 JSON / NaN / 请求体超限：HTTP 400/413，不进入业务处理。
- 缺失/错配模态、时间差过大、模型阈值未配置：创建 INPUT_QUALITY 补证事项，不能展示为“已发现入侵”。
- 证据合格且限制时段、区域内有符合阈值的人员：创建 NIGHT_PERSON_CANDIDATE，等待复核。
- 目标足点在区域边界容差内：创建 BOUNDARY_REVIEW，等待人工复核。
- 非限制时间或区域外：保存记录，不创建人员异常事件；输入质量问题仍可创建补证事项。
- 过期实时观测：仅归档并标记 STALE_LIVE_RECORD，不触发当前处置候选。

HTTP 接入成功后会推进工作流；因此观测记录中的判定类别与事件的当前处置状态应分开看。无资源时事件进入 PENDING_DISPATCH；有资源时创建任务并占用资源；授权保安提交结果后进入 PENDING_CLOSE，确认关闭后进入 CLOSED。

原图完整保留，不自动 resize、去噪或归一化像素值；这些变换必须遵循 ACSR 模型训练时的预处理。模型输出的框应映射回原始 RGB 图像坐标后再归一化。本服务验证时间和来源，不保证 RGB–IR 已完成空间标定；`pair_id` 是上游配对标识，不是标定证明。

## 4. 快速启动（Windows PowerShell）

当前电脑已在本目录建立 `.venv` 并安装依赖。首次在其他机器使用时：

```powershell
cd 'D:\研究生\phd\河套学院\实训\code\hetau-smart-campus-inspection\backend'
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

运行后端：

```powershell
cd 'D:\研究生\phd\河套学院\实训\code\hetau-smart-campus-inspection\backend'
$env:PATROL_API_TOKEN = .\.venv\Scripts\python.exe -c "import secrets; print(secrets.token_urlsafe(32))"
.\.venv\Scripts\python.exe -m uvicorn patrol.api:create_app --factory --host 127.0.0.1 --port 8000
```

接口说明：http://127.0.0.1:8000/docs 。业务接口需 `Authorization: Bearer <令牌>`；健康检查和接口文档可直接访问。令牌来自环境变量，不在项目内写死。其他终端运行采集客户端时，需要设置与服务端一致的 PATROL_API_TOKEN；不要重新生成一个不同令牌。

可选环境变量：

| 变量 | 默认 | 用途 |
|---|---|---|
| PATROL_API_TOKEN | 无，必须设置 | 采集与查询共用的原型接入令牌 |
| PATROL_ADMIN_TOKEN | 无，可选 | 管理端注册资源、心跳和机器人适配器回调；不具有保安结案权限 |
| PATROL_GUARD_TOKENS | 空 JSON 对象 | `{保安编号: 独立令牌}`，用于后端验证保安身份 |
| PATROL_DATA_DIR | 项目内 data/ | SQLite 和原始媒体存储目录 |
| PATROL_CONFIG | 项目内 config.json | 区域/时间/模型阈值配置 |
| PATROL_API_URL | http://127.0.0.1:8000 | demo.py 的服务地址 |

Linux/SSH 部署时，用 `python3 -m venv .venv`、`.venv/bin/python -m pip install -r requirements.txt` 和 `export PATROL_API_TOKEN=...`；服务启动仍使用 `-m uvicorn patrol.api:create_app --factory`。

## 5. 最快验证：一条命令

```powershell
.\.venv\Scripts\python.exe run_checks.py
```

脚本运行 47 项测试，然后临时启动真实 HTTP 服务，运行数据链路演示和 6 条完整协同处置场景。自动生成互不相同的采集、管理和保安测试令牌；完成后关闭测试服务，清理临时数据库。测试报告和完整工具时间线保留在 `test-results/`。因此这条命令不需要提前启动服务，也不需要配置令牌。

对已经启动的服务单独演示：

```powershell
.\.venv\Scripts\python.exe demo.py
```

演示素材是脚本生成的纯色图，检测框和分数为模拟结果，`mode=simulated`、`inference_mode=simulated`。它验证数据链路，不验证检测准确率。每次演示使用新的 run_id，避免和上次测试混淆。

## 6. 数据协议与采集示例

统一数据外壳：

```json
{
  "schema_version": "1.0",
  "source_id": "CAM01",
  "source_record_id": "frame-0001",
  "trace_id": "trace-0001",
  "mode": "replay",
  "run_id": "dataset-run-001",
  "captured_at": "2026-11-28T23:00:00+08:00",
  "payload": {
    "kind": "observation",
    "camera_id": "CAM01",
    "zone_id": "A",
    "pair_id": "pair-0001",
    "rgb_asset_id": "替换为上传返回的asset_id",
    "ir_asset_id": "替换为上传返回的asset_id",
    "inference_mode": "precomputed",
    "model_id": "demo-detector-v1",
    "coordinate_space": "rgb_normalized_xyxy",
    "targets": [{"label": "person", "score": 0.9, "bbox": [0.3, 0.2, 0.5, 0.7]}]
  }
}
```

上述 asset_id 为说明占位符，必须替换才能提交。完整机器可读协议在 `schema/envelope.schema.json`，亦可通过 GET /v1/schema 获取。

`captured_at` 必须带时区。`received_at` 由服务器生成。`scenario_at` 可在回放/模拟时显式设置演示业务时间，live 禁止设置，live 的 run_id 固定为 live。夜间规则按 Asia/Shanghai 计算，原始时间与演示时间不会相互覆盖。事件 first_seen/last_seen 对应业务时间，记录 captured_at 对应真实采集时间。

检测框使用 RGB 原始画面的归一化 xyxy，范围 0～1。例如原始图像宽 W、高 H，像素框 `(x1,y1,x2,y2)` 转为 `[x1/W,y1/H,x2/W,y2/H]`。不得将它当成楼宇米制坐标。不同模型独立配置阈值，不比较未经校准的模型置信度。

上传证据文件（示例文件路径需要换成你的实际文件）：

```powershell
.\.venv\Scripts\python.exe -m patrol.collect asset .\rgb.png --source-id CAM01 --mode replay --run-id dataset-run-001 --captured-at '2026-11-28T23:00:00+08:00' --modality rgb
.\.venv\Scripts\python.exe -m patrol.collect asset .\ir.png --source-id CAM01 --mode replay --run-id dataset-run-001 --captured-at '2026-11-28T23:00:00+08:00' --modality ir
```

把返回的 asset_id 写到观测记录中，再导入 JSONL。已提供设备/人工记录和 CSV 样例：

```powershell
.\.venv\Scripts\python.exe -m patrol.collect jsonl examples/records.jsonl
.\.venv\Scripts\python.exe -m patrol.collect sensor-csv examples/sensors.csv --source-id SENSOR01 --mode replay --run-id csv-run-001
```

CSV 表头：`record_id,captured_at,metric,value,unit`。上游 record_id 必须稳定且在对应 source_id/mode/run_id 下唯一；建议使用设备启动批次+帧号/采样序号，避免设备重启后重新从 1 编号导致冲突。

## 7. 模块与关键函数

| 文件 | 关键对象/函数 | 你以后主要修改什么 |
|---|---|---|
| patrol/models.py | Envelope、Observation、Telemetry、Sensor、Note | 新增数据类型、字段验证、协议版本 |
| patrol/collect.py | Collector.upload / submit、jsonl_records、sensor_records | 接入数据集、设备 SDK、消息队列的数据适配 |
| patrol/service.py | Pipeline.store_asset | 原始数据存储和图像质量校验 |
| patrol/service.py | Pipeline.ingest | 字段检查、原始数据保存、幂等和事务处理 |
| patrol/service.py | Pipeline.process_observation | 多模态配对质量、事件判定、去重关联 |
| patrol/rules.py | in_restricted_time、point_relation | 夜间规则、区域足点和边界判断 |
| patrol/api.py | create_app | 提供前端、模型模块和 Agent 的接口 |
| patrol/workflow.py | Workflow.advance / tick / close | 资源查询、派单、超时恢复、拒单改派、授权关闭、审计 |
| patrol/workflow_api.py | build_router | 管理端/保安身份验证及动作参数校验 |
| config.json | 区域、时段、时间容差和模型阈值 | 更换真实摄像头/区域和检测模型 |
| tests/test_pipeline.py、tests/test_workflow.py | 47 项自动测试 | 数据正确性、并发资源占用、工作流与权限回归验证 |

默认配置是示意：CAM01、A 区、22:00～次日 06:00、RGB/IR 时间差不超过 200ms、资产与观测采集时间差不超过 1000ms、事件关联窗 120s、实时观测最大延迟 300s。示例模型阈值为 0.6，不是 ACSR 的推荐阈值或经过现场标定的值。区域多边形应由团队确认，使用无自交的简单多边形。

配置在服务启动时加载；修改后重启，修改 rules_version 以区分配置版本。

## 8. 存储和一致性

| 表/目录 | 内容 |
|---|---|
| data/media/ | 按 SHA-256 文件名保存原始字节，同内容只保存一份 |
| assets | 每次上传的 asset_id、哈希、时间、来源、模态、解码信息 |
| records | 原始 JSON、规范化 JSON、处理结果、错误/质量标记、事件引用 |
| events | 摄像头、区域、模式、运行批次、业务类别、状态、规则版本 |
| event_records | 事件与证据记录多对多关联 |
| telemetry_latest | 每个来源/设备/模式/运行批次的最新采集状态 |
| audit | 接入成功、格式拒绝、重复上报、幂等冲突、文件登记等操作记录 |
| resources / tasks | 权威派单资源状态、任务状态、超时期限、失败/拒单原因 |
| task_assets | 机器人本次任务回传的图像证据引用 |
| workflow_requests | 按操作者和动作隔离的幂等请求记录 |
| closures | 保安身份、结案意见、结案时证据清单和时间 |

两类去重：

1. **传输去重**：`(source_id, mode, run_id, source_record_id)` 为唯一键。同键同内容返回原 record_id；同键不同内容返回 409 并记录冲突。重试应保持包括 trace_id 在内的内容不变。文件字节按哈希去重；重复上传文件仍会登记新的 asset_id。
2. **事件关联**：同摄像头、区域、模式、运行批次、事件类别、规则版本，且固定锚点时间差不超过 120s 的未关闭事件关联到同一 event_id。使用固定锚点避免连续帧无限延长窗口。这不是人员身份跟踪，也不能确保同一时间窗内的不同人员被区分。

SQLite 使用 WAL 和 BEGIN IMMEDIATE。在同一事务内完成去重检查、事件关联、记录写入和日志写入，避免并发新建多个相同事件。使用参数化 SQL。媒体文件与 SQLite 不构成跨存储原子事务；崩溃可能留下未登记的文件，当前未提供自动垃圾回收。

设备遥测仅允许较新的 captured_at 更新最新状态，等时戳保留先到的记录；原始历史记录仍保存。stale 由服务器当前时间计算，阈值 60 秒；历史回放显示 stale 属于预期。

## 9. 给队友的接口

数据接入接口使用采集令牌；协同接口区分管理端和每位保安的独立令牌。当前为单团队原型，不是多租户或每设备独立授权系统。设备 source_id 是受信采集端提供的声明；接真实设备前应绑定设备凭证与来源。资源心跳接口维护权威派单状态；原始 telemetry 不直接修改资源占用，避免设备自报 busy 覆盖后端任务锁。

| 方法与路径 | 用途 |
|---|---|
| GET /health | 健康检查 |
| GET /v1/schema | 获取统一数据协议 |
| POST /v1/assets | 二进制文件上传；元数据使用 query 参数 |
| GET /v1/assets/{asset_id} | 文件元数据 |
| GET /v1/assets/{asset_id}/content | 下载原始证据 |
| POST /v1/records | 提交一条记录 |
| POST /v1/records/batch | 提交 1～100 条记录，总体上限 1 MiB，逐条事务和结果 |
| GET /v1/records/{record_id} | 原始、规范化和处理结果查询 |
| GET /v1/events?mode=simulated&run_id=... | 查询同一模式/批次事件 |
| GET /v1/events/{event_id} | 事件和关联 record_ids |
| GET /v1/telemetry/latest?mode=...&run_id=... | 最新设备状态 |
| GET /v1/changes?after=0&limit=100 | 按递增日志序号拉取变化；使用 next_cursor 继续轮询 |

质量或结构校验失败的合法 JSON 可能返回 HTTP 200，但 `status=QUARANTINED` 或 `NEEDS_REVIEW`；调用方必须读取业务状态，不能只根据 HTTP 200 判断数据可用于自动处理。

感知模块：先上传图像，再提交 observation；模型异常不应伪造成空 targets 的成功结果，应由模型调用层记录失败并重试/转人工。

Agent 模块：调用工作流接口查询并推进任务。已实现的确定性执行层会再次校验权限、证据和状态，大模型不应直接写数据库或自行宣布任务完成。资源注册后每 60 秒内应续报心跳；任务接单/执行期限默认 120 秒。服务每 5 秒恢复超时或离线任务；服务重启时从数据库恢复。原型期限用于演示，现场应按真实响应时间调整 `Workflow` 构造参数。

前端模块：按 mode/run_id 展示事件，轮询 /v1/changes 取得增量；通过 record_id 读取质量标记和证据引用。不要把 INPUT_QUALITY 显示成“人员违规”。

## 10. 已验证内容和剩余接入

2026-11-28 本机验证结果：47 项自动测试全部通过；数据链路 HTTP 演示和 6 条完整协同处置 HTTP 演示通过。详细结果见 test-results/summary.json、unittest.txt、http-demo.json 和 workflow-demo.json。

覆盖：跨午夜与结束边界、区域内外和边界、缺 IR、时间错配、文件完整性、错来源证据、未知模型、格式隔离、并发重复上报、并发事件关联、模式/批次隔离、乱序设备状态、温度转换、数据重开恢复、接口鉴权、批量部分失败、请求体上限、人工记录不能自动结案。

原方案的正常闭环、离线改派、缺失证据、重复上报、非法关闭和持久化已在模拟资源与模拟检测输入下验证；这不等于真实摄像头、机器人和大模型整机验收。未测量真实设备延迟、检测精度或吞吐量。当前规模适用于一栋楼的演示；大量视频流和高并发场景再考虑对象存储、队列、独立处理 worker 和 PostgreSQL。

下一步只需与队友确认三项实际输入：摄像头/数据集的时间与配对格式，ACSR 输出格式及坐标系，真实区域和模型阈值。保持 Envelope 和 asset_id 协议不变即可接入现有模块。
