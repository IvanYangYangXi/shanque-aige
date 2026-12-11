# 07 MCP 接口

## 1. 设计原则

1. **粗粒度、数量少**：核心工具控制在 28 个左右，用批量操作代替很多个细碎的工具。
2. **文件优先**：策划文档、配表数据、脚本都让 agent 直接读写文件；MCP 只做文件做不到的事情（校验、运行、观察、导入、烘焙、编辑器视图）。
3. **结果自带引导**：每个返回结果都附带 `hints.next`，告诉 agent 下一步该做什么，降低对 agent 自身能力的依赖。
4. **一次写调用就是一个事务**，可以撤销。

## 2. 通用约定

成功返回：

```json
{ "ok": true, "data": { }, "warnings": ["..."], "hints": { "next": ["运行 run_start 验证", "当前阶段还缺：一种远程敌人"] }, "txn": "t_42" }
```

失败返回：

```json
{ "ok": false, "error": { "code": "VALIDATION_FAILED", "message": "...", "details": [{ "path": "entities[3].components.Health.max", "reason": "必须 ≥ 1" }] } }
```

| 错误码 | 含义 | agent 应该怎么做 |
|---|---|---|
| NOT_FOUND | ID 或路径不存在 | 先用查询工具确认 |
| VALIDATION_FAILED | 不符合 Schema 或引用无效 | 按 details 修正后重试 |
| CONFLICT | 文件被外部修改，和内存里的改动冲突 | 先调用 project_status 查看，再决定怎么处理 |
| BUSY | 正在烘焙、构建，或游戏正在运行时不允许这个操作 | 等任务结束，或者先调用 run_stop |
| EDITOR_UNAVAILABLE | Core 没有启动，并且自动拉起失败 | 告诉用户启动 AIGE |
| CONFIRM_REQUIRED | 破坏性操作缺少 `confirm: true` | 先向用户确认 |

- 路径都相对于项目根目录；ID 遵循 03 第 5 节的规则。
- 长任务（烘焙、构建、批量导入、无头模拟）返回 `job_id`，通过 `job_status` 查询，带进度百分比。
- 列表类结果统一分页：传入 `limit` 和 `cursor`。
- 破坏性操作（删除资产、删除场景、覆盖配表）必须带 `confirm: true`，并且支持 `dry_run`。

## 3. 工具清单（v0.1）

| 分组 | 工具 | 用途 | 写操作 |
|---|---|---|---|
| 项目 | project_create | 从模板或空白新建项目 | 是 |
| | project_open | 打开项目，返回编辑器 URL | 否 |
| | project_status | 当前阶段、检查清单、问题列表、下一步建议 | 否 |
| | project_validate | 全量校验：Schema、引用、脚本类型、资产规范 | 否 |
| | workflow_update | 推进或回退阶段，人工确认检查项 | 是 |
| 场景 | scene_query | 按名称、组件、区域、标签查询实体（可以选择返回哪些字段） | 否 |
| | scene_edit | 批量操作：create、update、delete、reparent、instantiate；作为一个事务提交 | 是 |
| | scene_manage | 新建、复制、切换场景；新建大场景 | 是 |
| | terrain_edit | 按区域执行雕刻或绘制操作，或导入高度图 | 是 |
| | foliage_scatter | 按区域、规则批量布置植被 | 是 |
| | navmesh_bake | 烘焙导航网格，返回覆盖统计（job） | 是 |
| 资产 | asset_search | 按类型、标签、文字、检查状态搜索 | 否 |
| | asset_update_meta | 改模型导入缩放、轴心、资源默认材质（materials.<槽名>）、标签（可撤销） | 是 |
| 材质 | material_create | 新建材质（可撤销） | 是 |
| | material_edit | 按点路径修改材质参数、贴图槽、透明模式、特性（校验后写入，可撤销） | 是 |
| | asset_import | 导入本地路径（可以指定预设和 source 信息）（job） | 是 |
| | asset_info | 查看 meta、检查结果、引用关系、缩略图路径 | 否 |
| | asset_manage | 资源目录：folders 列出文件夹、mkdir、move、rename、delete（先 dry_run 再 confirm，可撤销）。改预设、重新导入、导出资源包在 M2 | 是 |
| 配表 | table_query | 带条件查询配表行，返回 Schema 摘要 | 否 |
| | table_write | 批量 upsert 或删除行（校验后写入） | 是 |
| 脚本 | script_check | 类型检查和 lint，返回诊断信息 | 否 |
| | sdk_docs | 查询 SDK、组件、系统的文档和示例 | 否 |
| 运行 | run_start | 启动运行：视口内 / 独立窗口 / 浏览器；可以设置场景、种子、倍速 | 否 |
| | run_stop | 停止运行 | 否 |
| | run_observe | 截图、查询游戏状态、增量读取日志和报错、读取帧时间 | 否 |
| | run_input | 注入动作序列（例如移动到某点、按下技能），可以设置时长 | 否 |
| | run_eval | 在游戏沙箱中求值一个只读表达式 | 否 |
| | sim_run | 无头模拟：场景、种子、时长、Bot 策略、指标（job） | 否 |
| 性能 | perf_profile | 在指定档位（可以强制 T0～T3）下按相机路径或 Bot 运行，返回帧时间（平均和 P99）、Draw Call、三角形数、贴图内存、超预算项和造成超标的实体或材质（job） | 否 |
| 编辑器 | editor_view | 调整视口相机、选中或聚焦实体、截取编辑器截图 | 否 |
| | editor_undo | 按 txn 撤销或重做 | 是 |
| 通用 | job_status | 查询长任务的进度和结果 | 否 |

M1 已实现：project_create、project_open、project_status、project_resolve_conflict、scene_query、scene_edit、editor_undo、editor_view、run_start、run_stop、run_observe、asset_search、asset_import、asset_info、asset_update_meta、asset_manage、material_create、material_edit、sdk_docs（topic：components / scene_edit / materials），共 19 个。

## 4. 示例：scene_edit

```json
{
  "scene": "scenes/biome1/room_arena.scene.json",
  "label": "放置 3 个刷怪点",
  "ops": [
    { "op": "create", "ref": "sp1", "name": "Spawn_A", "components": { "Transform": { "pos": [4, 0, -6] }, "SpawnPoint": { "group": "wave1" } } },
    { "op": "instantiate", "prefab": "prefabs/props/pillar.prefab.json", "at": { "pos": [0, 0, 0], "rot": [0, 45, 0] }, "snap": "ground" },
    { "op": "update", "id": "e_01JF3K...", "set": { "components.Health.max": 120 } },
    { "op": "delete", "id": "e_01JF4Q..." }
  ]
}
```

## 5. 文件和工具的分工（写进 Skills，供 agent 遵守）

| 要做的事 | 方式 |
|---|---|
| 写或修改策划文档 | 直接编辑 `design/*.md` |
| 新增或修改表结构 | 编辑 `tables/*.schema.json`，然后调用 project_validate |
| 批量改配表数值 | table_write（推荐，有校验）或直接编辑 `*.table.json` |
| 写玩法逻辑 | 编辑 `scripts/*.ts`，然后调用 script_check，再用 run_start 验证 |
| 摆放场景、改场景 | scene_edit（**禁止**手写大段场景 JSON，以免 ID 和引用出错） |
| 导入资源 | 放进 `assets/_inbox/`，或者调用 asset_import |
| 验证能不能玩 | run_start → run_input → run_observe；数值平衡用 sim_run |
| 材质、灯光、性能 | 材质用 material_create / material_edit（有校验、可撤销）；天光和灯光用 scene_edit；`settings/rendering.json` 直接编辑；然后至少对 T0、T1、T3 调用 perf_profile |

## 6. MCP 资源（Resources）

`aige://docs/sdk`、`aige://docs/components`、`aige://project/summary`。宿主对 Resources 的支持程度不一，因此同样的内容也可以通过 `sdk_docs` 和 `project_status` 获取。

## 7. 安全

- Core 只监听 127.0.0.1，所有请求都要带 token。
- `run_eval` 只能在游戏沙箱中执行只读表达式，不能访问 Node 或文件系统。
- MCP **不提供**任意执行命令或读写项目目录以外文件的能力。