# 07 MCP 接口

## 通过 MCP 读取引擎技能

三个只读工具可在选定工程前使用。选定后按 Hub 的工程版本锁或默认构建解析，不会把宿主目录的同名技能当作工程版本。工程切换、启用或停用插件后重新查询。

| 工具 | 参数与结果 |
|---|---|
| `skill_list` | 可选 role、category、中英文精确筛选，offset 从 0 开始，limit 默认 50，最多 100。返回 version、total、items。 |
| `skill_search` | query 使用自然语言或技能名，可选 role、category、limit（默认 5，最多 20）。按名称、双语分类、描述、提示词和任务关键词匹配。 |
| `skill_read` | name 必填，file 默认 SKILL.md，section 为不带井号的完整标题。返回来源、版本、正文 text 和可读的 references。 |

`project_status` 的 agentLibrary 提供版本、推荐与告警，脚本或配表错误优先推荐 QA 与程序。推荐不直接执行操作，执行仍遵循宿主权限和用户要求。

支持 [MCP Skills 扩展](https://skills.extensions.modelcontextprotocol.io/specification/beta/skills) 的客户端可从 initialize 或 server/discover 发现 io.modelcontextprotocol/skills。用 skills/list 枚举、skills/get 传 uri 获取条目，resources/read 读取实际内容。使用返回的 URI，例如 `skill://shanque/aige-guide/SKILL.md`。按原始 UTF-8 字节核对 size 和 digest，勿跨项目缓存。目录读取为可选项，山雀只提供声明过的文件。

## 1. 设计原则

1. **粗粒度、数量少**：核心工具最初控制在 28 个左右，用批量操作代替很多个细碎的工具；到 2026-12-13 13:40 主线真实 listTools 为 **42 个**（新增工具按领域分节写在 tools/ 下，server.ts 只加一行注册；各节末尾的「工具总数 38 / 40 / 41」是该车道合并时点的历史数，当前值看第 16 节和 check-skills-tools）。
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
| SCRIPT_ERROR | run_start 时脚本有阻止运行的错误（语法、lint error、清单错误） | 按 details 修改，script_check 的 errors 为 0 后再 run_start（M2-1） |
| NOT_RUNNING | run_input、run_eval 需要游戏正在运行 | 先 run_start（M2-1） |
| EVAL_REJECTED | run_eval 的表达式用了不允许的写法 | 按 details 里的 reason 改写（M2-1） |
| EVAL_FAILED | run_eval 求值时抛出异常 | 检查实体名和字段名，或者用 run_observe 的 state 查看（M2-1） |
| INTERNAL | 引擎内部错误（未分类的异常、页面返回的数据格式错误） | 最多重试 1 次；仍失败就用 report_export 导出问题报告交给用户 |

- 路径都相对于项目根目录；ID 遵循 03 第 5 节的规则。
- 长任务（烘焙、构建、批量导入、无头模拟）返回 `job_id`，通过 `job_status` 查询，带进度百分比。
- 列表类结果统一分页：传入 `limit` 和 `cursor`。
- 破坏性操作（删除资产、删除场景、覆盖配表）必须带 `confirm: true`，并且支持 `dry_run`。

### 2.1 项目放在哪（2026-12-13）

项目目录由 agent 显式传入，MCP 不猜默认目录：

| 情况 | 规则 |
|---|---|
| Agent 里新建 | `project_create` 的 `dir` 必填，传当前会话的工作空间目录（绝对路径），项目建在 `<工作空间>/<name>`，在 Agent 工作空间里直接可见 |
| 用户指定了目录 | 用用户的目录 |
| 会话没有工作空间目录 | agent 先问用户选目录 |
| 不传 dir / 相对路径 / 引擎目录里面 | 拒绝（不传 dir 时 MCP 参数校验直接拒绝；后两种返回 VALIDATION_FAILED） |
| 打开已有项目 | `project_open` 的 `path` 用绝对路径；不是项目时，hints 列出这个目录里面和上一级的山雀项目 |
| 自动化测试、桌面版 | 启动 `aige mcp --projects-root <目录>`（或环境变量 `AIGE_PROJECTS_ROOT`）时，`dir` 变成可选、默认放在这个目录，`project_open` 也可以只写项目名。Agent 的连接器配置**不带**这个参数 |

自测：`node tools/e2e-projectdir.mjs`（按 Agent 的配置启动，11 项）。

### 2.2 启动器地址 launcherUrl（2026-12-13，launcher 车道）

| 工具 | 变化 |
|---|---|
| project_create、project_open | 返回里多了 `launcherUrl`（`http://127.0.0.1:7210/?project=<项目目录>`），并把项目登记到最近项目（`~/.aige/recent-projects.json`）；hints 提醒把它告诉用户：编辑器页面打不开或显示“后台已停止”时打开它，点“启动并打开编辑器”，不需要终端 |
| project_status | 返回里多了 `launcherUrl`；没有编辑器页面连着（`editors` = 0）时 hints 第二条给出启动器地址 |

- 启动器由 `aige mcp` 进程顺带托管（多个 MCP 进程只有一个托管，托管者退出后其他的接手），设计见 02 第 2.1 节。
- 用户在启动器或编辑器里点了“停止后台”后，MCP 的 5 秒守护不再自动拉起 Core；agent 的下一次工具调用会按需拉起。

## 3. 工具清单（v0.1）

| 分组 | 工具 | 用途 | 写操作 |
|---|---|---|---|
| 项目 | project_create | 从模板或空白新建项目；`dir`（父目录，绝对路径）必填，Agent 里传当前会话的工作空间目录（见第 2.1 节） | 是 |
| | project_open | 打开项目，返回编辑器 URL；`path` 用项目目录的绝对路径 | 否 |
| | project_status | 当前阶段、检查清单、问题列表、下一步建议 | 否 |
| | project_validate | 全量校验：Schema、引用、脚本类型、资产规范 | 否 |
| | workflow_update | 推进或回退阶段，人工确认检查项 | 是 |
| 场景 | scene_query | 按名称、组件、区域、标签查询实体（可以选择返回哪些字段） | 否 |
| | scene_edit | 批量操作：create、update、delete、reparent、instantiate；作为一个事务提交 | 是 |
| | scene_manage | 新建、复制、切换场景；新建大场景 | 是 |
| 界面 | ui_query | 列出游戏界面，或读取一个界面的控件树、绑定和指定分辨率下的布局（第 13 节） | 否 |
| | ui_edit | 批量 create / update / delete / reparent / move / duplicate / screen，校验后写 `ui/<名字>.ui.json`，一次调用一个事务（第 13 节） | 是 |
| | terrain_edit | 按区域执行雕刻或绘制操作，或导入高度图 | 是 |
| | foliage_scatter | 按区域、规则批量布置植被 | 是 |
| | navmesh_bake | 烘焙导航网格，返回覆盖统计（job） | 是 |
| 资产 | asset_search | 按类型、标签、来源、预设、检查状态（pass/warn/fail/unchecked）筛选，全文搜索名称、标签、生成提示词；unused=true 只返回未使用的资产 | 否 |
| | asset_update_meta | 改预设、导入设置（scale、pivot、rotationY、normalize、lod、texture.*）、资源默认材质（materials.<槽名>）、标签（可撤销；导入设置变了产物自动重新生成） | 是 |
| 材质 | material_create | 新建材质（可撤销） | 是 |
| | material_edit | 按点路径修改材质参数、贴图槽、透明模式、特性（校验后写入，可撤销） | 是 |
| | asset_import | 导入本地路径（可以指定 preset、dir 和 source 信息；wait=true 等规范检查和产物生成完再返回）。没有用 job：导入本身很快，检查和产物在后台做 | 是 |
| | asset_info | 查看 meta、检查结果（含修复建议）、动画片段、音频信息、产物、被谁引用（usedBy）和引用了谁（uses） | 否 |
| | asset_manage | 资源目录：folders、mkdir、move、rename、delete（先 dry_run 再 confirm，可撤销）；reimport（重新检查和生成产物）、preset（改预设并重新导入，dry_run + confirm，可撤销）、tag（add/remove/set，可撤销）、export（导出处理后的 glb、png、ktx2）、pack_export / pack_import（.aigepack，冲突 keep-both / overwrite（需 confirm）/ skip，导入可撤销）、presets（查看预设和规则）、validate（汇总检查结果） | 是 |
| 配表 | table_query | 带条件查询配表行，返回 Schema 摘要 | 否 |
| | table_write | 批量 upsert 或删除行（校验后写入） | 是 |
| 脚本 | script_check | 构建、lint、类型检查，返回带文件和行列的诊断（M2-1，第 8.1 节） | 否 |
| | sdk_docs | 查询 SDK、组件、系统的文档和示例（M2-1 增加 topic=sdk，components 包含项目组件，第 8.6 节） | 否 |
| 运行 | run_start | 启动运行：视口内 / 独立窗口 / 浏览器；可以设置场景、种子、倍速（M2-1 变更见第 8.4 节） | 否 |
| | run_stop | 停止运行 | 否 |
| | run_observe | 截图、查询游戏状态、增量读取日志和报错（脚本报错带文件和行号，第 8.5 节）、读取帧时间（运行中返回 frameTime，第 9 节） | 否 |
| | run_control | 运行调试：暂停、单步、倍速、碰撞体和触发区可视化、切换性能档位（第 9 节） | 否 |
| | run_input | 注入动作序列（例如移动到某点、按下技能），可以设置时长（M2-1，第 8.2 节） | 否 |
| | run_eval | 在游戏沙箱中求值一个只读表达式（M2-1，第 8.3 节） | 否 |
| | sim_run | 无头模拟：场景、种子、时长、Bot 策略、指标（job） | 否 |
| 性能 | perf_profile | 在指定档位（可以强制 T0～T3）下按相机路径或 Bot 运行，返回帧时间（平均和 P99）、Draw Call、三角形数、贴图内存、超预算项和造成超标的实体或材质（job） | 否 |
| 编辑器 | editor_view | 调整视口相机、选中或聚焦实体、截取编辑器截图；`ui` 参数切到界面模式并截界面画布（第 13 节）；`device` / `orientation` 切换设备预览（手机竖屏、横屏、平板，第 15 节） | 否 |
| | editor_undo | 按 txn 撤销或重做 | 是 |
| 发布 | project_build | 构建 Web 版静态站点到 build/web/（M4，第 9.2 节） | 否 |
| | report_export | 导出问题报告 zip：日志、环境、项目摘要，不含资产（M4，第 9.3 节） | 否 |
| 通用 | job_status | 查询长任务的进度和结果 | 否 |

M1 已实现：project_create、project_open、project_status、project_resolve_conflict、scene_query、scene_edit、editor_undo、editor_view、run_start、run_stop、run_observe、asset_search、asset_import、asset_info、asset_update_meta、asset_manage、material_create、material_edit、sdk_docs（topic：components / scene_edit / materials），共 19 个。

M2-1 已实现（2026-12-13）：新增 script_check、run_input、run_eval（共 22 个），并修改 run_start、run_observe、sdk_docs、project_status，见第 8 节。新工具写在 packages/mcp/src/tools/scripts.ts，Core 侧在 packages/editor-core/src/handlers/scripts.ts。

配表车道（2026-12-13）新增 table_query、table_write、project_validate、workflow_update、scene_manage，见第 9 节。

### 3.1 大场景、地形、植被、导航和长任务（2026-12-13，world 车道）

新增 5 个工具：world_manage、terrain_edit、foliage_scatter、navmesh_bake、job_status。“新建大场景”原计划放在 scene_manage 里，scene_manage 由 tables 车道实现，所以先单独提供 world_manage（合并时 scene_manage 的新建大场景可以直接调用 Core 的 world.create）。

| 工具 | 参数要点 | 返回 |
|---|---|---|
| world_manage | action：create（name、chunks=[x,z]、chunkSize、baseHeight、noise）/ info / configure（set: { layers, foliage, streaming, nav }，可撤销） | 区块数、世界范围、高度范围、材质图层（paint 用序号）、heightLayers（雕刻用 id）、植被类型和数量、导航状态（是否过期） |
| terrain_edit | ops：raise / lower（amount 米）、smooth / flatten（strength，flatten 的 height）、set、noise（amount、scale、seed）、paint（layer、strength）、import（file、range、region）；可选顶层 heightLayer 指定可见非道路雕刻层 ID，省略写入基础高度；笔刷位置用 center、points（一笔，点之间自动插值）或 region | 修改的区块、高度范围、贴回地面的植被区块；txn |
| foliage_scatter | types（定义或修改植被类型）；rules：type、density（株/m²）、region / polygon、slope、height、layer { index, min }、minSpacing、scale、seed；action：add / replace / erase（erase: region、polygon、polygons、types） | 每条规则的候选数、放下数、按原因的拒绝数；总株数；txn |
| navmesh_bake | scene、nav（临时覆盖参数）、wait | job（job_id、状态）；完成后 result 带覆盖统计和缓存路径 |
| job_status | job_id、wait_ms（最多等这么久）、cancel；不传 job_id 列出最近的任务 | status：running / done / failed / cancelled，progress（0～100）、message、result、error |

- JobManager 在 `packages/editor-core/src/jobs.ts`（CoreServer.jobs），接口：start(kind, label, fn(ctx), { key })、get、list、cancel、wait；ctx.progress(百分比, 说明)、ctx.check()（取消后抛出）、ctx.signal。同一个 key 同时只能有一个运行中的任务，重复发起返回 BUSY。sim_run、perf_profile、asset_import 直接复用。任务变化广播 `job.changed` 事件。
- 地形、植被、大场景设置的修改都是一个事务（Core 的 history 新增 `custom` 事务类型），editor_undo 可以撤销；地形改动后自动把该区域植被贴回地面。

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
| 写玩法逻辑 | 编辑 `scripts/**/*.ts` → script_check（errors 为 0）→ scene_edit 把组件加到实体上 → run_start → run_input → run_observe / run_eval；运行中改脚本会自动热重载，不需要重启 |
| 摆放场景、改场景 | scene_edit（**禁止**手写大段场景 JSON，以免 ID 和引用出错） |
| 游戏界面（HUD、菜单、对话框） | ui_edit 搭 `ui/<名字>.ui.json`（**禁止**手写大段界面 JSON），ui_query 查结构和布局，editor_view(ui=…) 截图；脚本只 `ui.screen(名字).set / show / hide` 和读 `aige.ui.click` 事件 |
| 导入资源 | 放进 `assets/_inbox/`，或者调用 asset_import |
| 验证能不能玩 | run_start → run_input → run_observe；数值平衡用 sim_run |
| 材质、灯光、性能 | 材质用 material_create / material_edit（有校验、可撤销）；天光和灯光用 scene_edit；`settings/rendering.json` 直接编辑；然后至少对 T0、T1、T3 调用 perf_profile |

## 6. MCP 资源（Resources）

`aige://docs/sdk`、`aige://docs/components`、`aige://project/summary`。宿主对 Resources 的支持程度不一，因此同样的内容也可以通过 `sdk_docs` 和 `project_status` 获取。

## 7. 安全

- Core 只监听 127.0.0.1，所有请求都要带 token。
- `run_eval` 只能在游戏沙箱中执行只读表达式，不能访问 Node 或文件系统：只接受单个表达式，静态检查拒绝赋值、自增、delete、new、带花括号的函数体、this 和没有列出的名字；能调用的函数只有白名单里的；拿到的都是数据副本，所以不会改变游戏状态，也不会消耗随机数（第 8.3 节）。
- MCP **不提供**任意执行命令或读写项目目录以外文件的能力。

## 8. M2-1 新增和变更的工具（2026-12-13 已实现）

引擎侧的设计见 04 第 13 节。所有返回值都套在第 2 节的通用格式里（`ok / data / warnings / hints / txn`），下面只写 `data`。行号和列号都从 1 开始，文件路径相对于项目根目录。

### 8.1 script_check（只读）

| 参数 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| files | string[] | 全部 | 只返回这些文件的诊断（构建总是针对整个 scripts/） |
| typecheck | boolean | true | 是否等类型检查的结果；false 时 300ms 内返回 |

行为：先比对磁盘文件的内容哈希，有还没构建的改动就立即构建，等构建（和类型检查）结束后返回。不写项目文件，只写 `.aige/` 缓存。

```json
{
  "build": { "id": 12, "status": "failed", "durationMs": 86, "appliedToRun": 11 },
  "errors": 1,
  "warnings": 0,
  "diagnostics": [
    {
      "file": "scripts/pickup.ts", "line": 1, "col": 1, "endLine": 1, "endCol": 32,
      "severity": "error", "source": "lint", "code": "aige/no-restricted-import",
      "message": "脚本只能从 @aige/sdk 导入，不能导入 three",
      "hint": "距离直接用数学计算：Math.hypot(dx, dz)",
      "snippet": "import * as THREE from 'three';"
    }
  ],
  "components": ["PlayerMove", "Score", "Coin"],
  "systems": [{ "name": "PlayerMove", "phase": "logic", "file": "scripts/player.ts", "line": 12 }],
  "stale": true,
  "truncated": false
}
```

| 字段 | 说明 |
|---|---|
| build.status | ok：已发布；failed：有阻止发布的错误，游戏和校验仍用上一个成功的版本 |
| build.appliedToRun | 运行中的游戏正在用的 build id；没有运行时为 null |
| diagnostics | severity：error / warning；source：build（语法）、lint、manifest（清单：重名、phase 不合法等）、ts（类型）。error 排在前面，再按文件和行排序；最多 50 条，超出时 truncated = true |
| components / systems | 当前有效版本里的项目组件和系统；status = failed 时是上一个成功版本，同时 stale = true。组件的完整字段用 `sdk_docs(topic=components)` 查 |
| typecheckNote | 只在类型检查没能运行时出现（例如找不到引擎自带的 TypeScript） |

- 同一行已经有 build 或 lint 错误时，不再报告这一行的类型错误（导入 three 时 TS 还会报“找不到模块”，重复了）。

hints.next：

| 情况 | 提示 |
|---|---|
| errors > 0 | 按 diagnostics 修改 <文件>:<行>，再调用 script_check |
| errors = 0，没有运行 | 当前场景里还没有实体使用的组件：<列表>，用 scene_edit 加上后再 run_start |
| errors = 0，正在运行 | 已热重载到运行中的游戏（build N），用 run_input / run_eval 验证 |

### 8.2 run_input

| 参数 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| steps | Step[] | 必填 | 1～100 步，按顺序执行 |
| realtime | boolean | true | true：按真实时间推进，画面同步；false：不等真实时间，连续执行固定步（编辑器页面在后台也能跑），结束时刷新一帧画面 |
| wait | boolean | true | 等整段序列执行完再返回；false 时立即返回 |

| do | 字段 | 含义 |
|---|---|---|
| hold | action、value?、seconds、also? | 按住按钮类动作（不写 value），或者让轴保持某个值（axis2 写 [x, y]，axis 写数字）。also 见下表 |
| press | action | 按下一个固定步后松开 |
| wait | seconds | 什么都不按 |
| moveTo | entity、to、action = "move"、tolerance = 0.3、timeout = 10、space = "world"、also? | 闭环移动：每个固定步按 XZ 平面上“实体 → 目标”的方向设置 axis2 动作，距离 ≤ tolerance 时结束，超时则状态为 timeout。to 可以是坐标 [x, y, z]，也可以是实体名或 ID（目标被删除时用删除前的位置）。实体和目标都按**世界坐标**算（预制体实例的子实体按父子层级换算）。space = "world"：俯视映射（x = dx，y = −dz，归一化；x → 世界 +X，y → 世界 −Z）；space = "camera"：按运行时 camera.yaw() 换算，value = [dx·cos(yaw) − dz·sin(yaw), −dx·sin(yaw) − dz·cos(yaw)]，是第三人称移动公式（前方 [−sin, 0, −cos]、右方 [cos, 0, −sin]，04 第 9 节）的逆运算，按相机朝向移动的角色用它；yaw = 0 时两者相同 |
| key | code、seconds | 按住原始按键（KeyboardEvent.code），经过 input.json 映射，用来验证按键绑定 |
| pointer | world、seconds = 0 | 把鼠标指向世界坐标 world（[x, y, z]；null 表示移出视口），之后一直保持到再次设置或整段结束（像鼠标停在那里）。脚本里 `input.pointerGround(y)` / `pointerRay()` / `pointer()` 读到的就是它：射线从主相机射向这一点（没有相机时竖直向下），pointer() 是这一点投影到视口的像素坐标（视口大小未知时为 null） |

任意步骤都可以带 `pointer: [x, y, z]`：这一步开始时先把鼠标指向这一点，等价于前面加一步 pointer。点地面就是 `{ "do": "press", "action": "place", "pointer": [x, 0, z] }`（place 在 input.json 里配成 Mouse0）。pointer 不是 also 的一项（also 的键是动作名）。world / pointer 不是 3 个数字时返回 VALIDATION_FAILED（path 为 `steps[i].world` / `steps[i].pointer`）。

also（hold、moveTo 可用）：同时注入的其他动作，`{ 动作名: 值 }`。解决“串行步骤不能按住移动的同时按跳跃”。

| 动作类型 | 值 | 含义 |
|---|---|---|
| button | true | 本步的**第一个固定步**按下，之后松开（游戏里 pressed 恰好一次），例如 `{ "do": "hold", "action": "move", "value": [0, 1], "seconds": 0.6, "also": { "jump": true } }` 是跑动中起跳 |
| button | "hold" | 整段按住，例如边跑边按住冲刺 |
| axis / axis2 | 数字 / [x, y] | 整段保持 |

also 里的动作不存在、值和类型不匹配、和本步的主动作重复时返回 VALIDATION_FAILED（path 为 `steps[i].also.<动作名>`）。Bot 框架（04 第 11.3 节）本来就可以在一个 think 里调用多次 hold / press，和 also 等价。

- seconds 是游戏时间，按 1/60 秒换算成固定步数（四舍五入）；整段总时长 ≤ 120 秒。realtime = false 时正好推进这么多固定步（例如 wait 0.5 秒推进 30 步，不会为了“发现序列结束”多跑一步）。
- 执行期间屏蔽真实的键盘和鼠标，结束后恢复。
- 新的 run_input 会中止上一段还没执行完的序列（被中止的步骤状态为 aborted）。
- VALIDATION_FAILED：动作不存在（details 列出 input.json 里的动作）、value 和动作类型不匹配、实体不存在。没有运行时返回 NOT_RUNNING。

```json
{
  "completed": true,
  "frames": 312,
  "gameSeconds": 5.2,
  "steps": [
    { "i": 0, "do": "moveTo", "status": "done", "frames": 47, "finalDistance": 0.21 },
    { "i": 1, "do": "hold", "status": "done", "frames": 60 }
  ],
  "newErrors": 0,
  "logCursor": 88
}
```

- 步骤状态：done / timeout / aborted。
- realtime = true 时，如果真实时间连续 2 秒没有推进固定步（编辑器页面在后台被浏览器暂停），返回 completed = false、stalled = true 和原因，hints 提示用 realtime = false 重试。
- 运行处于暂停状态（run_start paused = true，或 run_control pause）时：realtime = true 先校验步骤，然后立即返回 completed = false、paused = true 和原因（不等 2 秒）；realtime = false 照常推进，推进完**保持暂停**。
- newErrors：执行期间新增的 error 日志条数；大于 0 时 hints 提示用 run_observe(logsSince = 执行前的 logCursor) 查看。
- realtime = false 时返回值多一个 `realtime: false`；moveTo 的步骤带 finalDistance（结束时到目标的 XZ 距离）。

### 8.3 run_eval（只读）

| 参数 | 类型 | 说明 |
|---|---|---|
| expr | string（≤ 2000 字符） | 单个 JavaScript 表达式 |

表达式里能用的名字：

| 名字 | 返回 |
|---|---|
| `find(nameOrId)` | 实体副本 `{ id, name, tags, alive, <组件名>: {…} }`；找不到返回 null |
| `get(nameOrId, component)` | 组件数据副本；找不到返回 null |
| `query(...components)` | 实体副本数组（最多 500 个） |
| `count(...components)` | 实体数量 |
| `time` | `{ elapsed, frame }` |
| `input` | 当前各动作的值，例如 `{ move: [0, 1], jump: false }` |
| `events(type?)` | 最近 120 个固定步内的事件 `[{ type, data, frame }]`，最多 100 条 |
| `watches` | debug.watch 的当前值 |
| `tables.get(表, id)` / `tables.rows(表)` | 运行中的配表数据副本（配表热更新后就是新值）；找不到的行返回 null |
| `metrics` | 本局 metrics.* 上报的指标快照（04 第 11.2 节） |
| `camera` | 运行时相机（只读）`{ entity, yaw, pitch, position, forward }`：yaw 是脚本里 camera.yaw() 的值（跟随相机的方位角，没有跟随相机时为 0）；pitch（度，向下看为正，和 CameraFollow.pitch 同号）、position、forward（视线单位向量）按主相机实体（Camera.main）的世界变换算出；场景里没有相机时 entity、position、forward 为 null。realtime = false 推进期间跟随相机只在推进结束时刷新一次，camera.yaw() 在推进中保持不变 |
| Math（random 除外）、Object.keys / values / entries、JSON.stringify、Number、String、Array.isArray | 标准行为 |

静态检查（在 Core 里做，不通过时返回 EVAL_REJECTED，details 为 `[{ col, reason }]`）：

- 只接受单个表达式，不能有语句。
- 拒绝：赋值、`++` / `--`、delete、new、this、`import()`、function 表达式、带花括号函数体的箭头函数、上表以外的名字。可以用简写箭头函数，例如 `query('Coin').map(e => e.Transform.pos)`。
- 方法调用只允许只读的数组、字符串、数字方法：map、filter、find、findIndex、some、every、reduce、slice、includes、indexOf、join、at、flat、toFixed、toString、keys、values、entries。

```json
{ "value": 3, "type": "number", "truncated": false, "frame": 1520, "time": 25.33 }
```

- value 按 JSON 序列化：深度 ≤ 6、长度 ≤ 20000 字符（超出时 truncated = true），循环引用写成 "[Circular]"；结果是 undefined 时 type = "undefined"，value = null。
- 在两帧之间执行；不改变游戏状态，不推进时间，不消耗随机数。
- 求值时抛异常返回 EVAL_FAILED，message 是异常信息；没有运行时返回 NOT_RUNNING。
- EVAL_REJECTED 的 details 是 `[{ path: "expr:<列>", reason, col }]`；另外拒绝访问 constructor、__proto__、prototype。
- 不设超时参数：页面里的同步代码无法中途打断，所以靠上面的静态检查保证表达式一定会结束（没有循环语句；递归会以栈溢出结束）。

### 8.4 run_start（变更）

- 启动前：有还没构建的脚本改动就先构建（最多等 5 秒）。
- 当前版本有阻止运行的错误（语法、lint error、清单错误）时返回 SCRIPT_ERROR，details 是这些诊断（格式同 8.1，另加通用的 `path: "文件:行:列"` 和 `reason`）。类型错误不拦。
- 返回值增加 `build: { id, systems, components }`（数量）和 `actions`（input.json 里的动作名）。
- hints.next：“用 run_observe 查看 scriptErrors；用 run_input 模拟操作”。
- `paused: true`（polish 车道新增）：启动后停在第 0 个固定步，返回值带 `paused: true, frame: 0`。之后用 run_input(realtime = false) 推进（推进完保持暂停），或 run_control(pause = false) 继续实时运行。用来做确定性回放：run_start 到第一次 run_input 之间不会插进数量不定的实时帧，同种子同输入的两遍结果（含位置）逐位相同。视口内、mode = window / browser 都支持（独立运行时通过播放器地址的 `paused=1` 参数）。

### 8.5 run_observe（变更）

参数：`state` 增加 `names?: string[]`（按实体名筛选）。

```json
{
  "build": { "id": 12, "status": "ok", "appliedToRun": 12 },
  "scriptErrors": [
    {
      "file": "scripts/pickup.ts", "line": 14, "col": 22, "system": "Pickup",
      "message": "TypeError: Cannot read properties of undefined (reading 'get')",
      "count": 1, "firstFrame": 0, "lastFrame": 0, "systemDisabled": true, "buildId": 12
    }
  ],
  "watches": { "score": 0 },
  "logs": [
    {
      "seq": 41, "level": "error", "source": "script", "at": "2026-12-13T10:02:11.120Z",
      "msg": "系统 Pickup 出错已停用：TypeError: Cannot read properties of undefined (reading 'get')",
      "file": "scripts/pickup.ts", "line": 14, "col": 22, "system": "Pickup", "buildId": 12, "count": 1,
      "stack": ["scripts/pickup.ts:14:22 Pickup.update", "(引擎)"]
    }
  ],
  "logCursor": 41,
  "errors": 1
}
```

- 日志的 source：core、runtime（引擎）、script（脚本运行时，包括 debug.*）、build（构建、lint、清单）。
- **source 为 script 或 build 的 error 和 warn 日志必须带 file、line、col**；e2e 会检查这一点。
- scriptErrors：只包含当前生效版本的脚本运行时错误，同一个（文件、行、消息）合并计数；热重载成功后清空。
- 运行中把脚本改坏了（构建失败）：日志里有 source = build 的错误（带位置），build.status = failed，游戏继续用旧版本运行（appliedToRun 不变）。
- hints.next：scriptErrors 不为空时提示“修改 <文件>:<行>（系统 <名字> 已停用），保存后会自动热重载，再用 run_observe 确认 scriptErrors 为空”。
- 运行中返回 `watches`（debug.watch 的当前值）；state 的快照里也带 watches。

### 8.6 sdk_docs、project_status（变更）

- sdk_docs 增加 topic = sdk：04 第 13.2 节的 API 清单和示例，以及当前项目 input.json 里的动作。
- topic = components 的结果包含项目组件，每个都带 `source: "scripts/xxx.ts"`。
- project_status 增加 `scripts: { build, errors, warnings, components, systems }`（errors / warnings 不含类型检查，类型检查用 script_check）；脚本有 error 时，问题列表（kind = script，file 是“文件:行:列”）和 hints.next 里都会出现。

## 9. 配表、校验、工作流、预制体、场景管理（已实现，2026-12-13）

新增 5 个工具：table_query、table_write、project_validate、workflow_update、scene_manage；scene_edit 增加 instantiate，scene_query 增加 expandPrefabs，project_status 增加 workflow（检查清单）、tables、prefabs。实现：MCP 在 `packages/mcp/src/tools/tables.ts`，Core 在 `packages/editor-core/src/handlers/tables.ts` 及 tables.ts、prefabs.ts、workflow.ts、validate.ts、scenes.ts。

### 9.1 table_query（只读）

| 参数 | 说明 |
|---|---|
| table | 表名；不传时列出全部表（名字、标题、行数、列数、错误数） |
| ids / where / fields | where：`{ 列: 值 }` 相等；`{ 列: { gt / gte / lt / lte / ne / in / contains: 值 } }` |
| limit / cursor | 默认 50，最多 500 |

返回 `schema`（列名、类型说明如 `rowRef→items`、必填、标题、默认值、refs = 引用了哪些表）、`rows`（键按 Schema 顺序）、`total`、`issues`（这张表的校验问题）。

### 9.2 table_write

| 参数 | 说明 |
|---|---|
| upsert | `[{ id, 列: 值 }]`：已有的行只改写出来的列（不需要 confirm）；没有的行按 Schema 默认值新建 |
| unset | `[{ id, fields }]`：去掉可选列 |
| delete | 行 id 列表，**需要 confirm** |
| replace | true：upsert 里已有的行整行替换（没写的列被去掉），**需要 confirm** |
| dry_run | 只返回影响（created / updated / replaced / deleted / unchanged、referrers 被删行的引用者、issues），不写盘 |

- 决定：只有删除和整行替换算“覆盖”，需要 confirm；改单个数值不需要（否则每次调数值都要确认，agent 和用户都不方便）。
- 校验只拦截这次写入**新引入**的问题（VALIDATION_FAILED，details 指到 `表[id].列`）；表里原来就有的问题作为 warnings 返回，不阻止修正其他行。删除仍被引用的行会因为产生悬空引用而失败，可以在同一次调用里一起改掉引用者。
- 一次调用 = 一个可撤销事务（撤销历史标为“AI：写配表 …”）。写入后广播 `tables.changed`，运行中的游戏立即换成新数据。
- 刚写完 `tables/<表>.schema.json` 就调用 table_write 也可以：文件监听有 60ms 防抖，写入前如果这张表还有没处理的文件事件或者内存里没有表结构，Core 先从磁盘加载（demo 车道补，原来会返回 NOT_FOUND）。

### 9.3 project_validate（只读）

参数：only（校验器 id 列表）、limit（默认 200）。返回 `errors`、`warnings`、`validators`（每个校验器的计数和耗时）、`issues`（`{ validator, severity, file, path, reason }`，错误在前）、`available`。

| 校验器 | 内容 |
|---|---|
| scenes | 全部场景：组件 Schema、父实体是否存在、assetRef / assetMap 引用、预制体实例（预制体是否存在、覆盖是否合法） |
| tables | 表结构、表数据、rowRef 悬空引用、assetRef |
| component-rows | 场景组件里 t.rowRef 字段引用的配表行 |
| prefabs | 预制体文件格式、组件 Schema、资产和配表引用 |
| scripts | 脚本构建和 lint 错误、类型检查（同 script_check：同一行已有构建或 lint 错误时不重复报类型错误）、本次运行的运行时报错；file 是脚本文件，path 是“行:列” |
| assets | 资产规范检查结果（validateAssets，docs/06 第 4 节）：fail 记为 error，warn 记为 warning；path 是检查项编号（faces、pot、naming 等），reason 带自动修复建议 |
| world | 多边形区域少于 3 个顶点（error）、样条少于 2 个控制点（warning）、导航网格烘焙后输入变了（过期，warning）、大场景没有区块（error）、脚本用到 navigation 但启动场景没有烘焙导航网格（warning） |

注册接口（Core 内部，`packages/editor-core/src/validate.ts`）：`registerValidator({ id, label, run(project) => Promise<ValidationIssue[]> })`，同名替换；单个校验器抛错只记一条错误，不影响其他校验器。脚本和资产两个校验器在 `packages/editor-core/src/handlers/cross.ts` 注册（合并时接入，2026-12-13），同一文件还注册了工作流检查 `scripts-no-errors`（核心玩法阶段的“脚本构建 0 错误”，只看构建、lint 错误）。第二轮合并（2026-12-13）又在 cross.ts 注册了校验器 `world` 和工作流检查 `navmesh-coverage`（已烘焙场景的覆盖率 ≥ min 且没过期；普通场景没有覆盖率统计时为 unavailable，需人工确认）、`build-ok`（最近一次 project_build 成功，记录在 `.aige/last-build.json`）、`bundle-size`（最近一次构建的大小 ≤ `settings/build.json` 的 maxSizeMB，默认 64MB）。`nav-reachable`、`sim-clear`、`sim-balance`、`perf-budget` 等还没有检查器（unavailable）。

### 9.4 workflow_update

| action | 参数 | 说明 |
|---|---|---|
| advance | force?、reason? | 当前阶段检查全部 pass 才能进入下一阶段；force=true 必须写 reason |
| confirm / unconfirm | check、stage? | 人工确认（取消）检查项；先问用户 |
| skip | reason（必填） | 跳过当前阶段 |
| back / goto | stage?、reason（必填） | 回退（目标之后的阶段恢复为 pending）/ 跳到后面（中间的阶段记为 skipped） |

返回当前状态（同 project_status 的 workflow），一次调用一个可撤销事务。

### 9.5 scene_manage

| action | 参数 | 说明 |
|---|---|---|
| list | | 场景列表、当前场景、启动场景 |
| create | path、empty?、large?、activate? | 新建 `scenes/<名字>.scene.json`（默认带地面、太阳、天光，并切换过去）；large=true 新建大场景 `scenes/<名字>/scene.json`：调用大场景模块的 world.create（同 world_manage create，默认 4×4 个 64m 区块、平地、太阳、天光；可额外传 chunks、chunkSize、noise），撤销时整个 `scenes/<名字>/` 目录移到 .aige/trash（合并时接入，2026-12-13，handlers/cross.ts） |
| duplicate | from?、to、activate? | 复制（新场景 id、新实体 id） |
| rename | from?、to | 场景 id 不变；是启动场景时同时改 project.json；撤销历史里的场景路径跟着改 |
| delete | path、confirm、dry_run | 移到 `.aige/trash`，可撤销；不能删除启动场景 |
| switch | path | 切换编辑器的当前场景（不进撤销历史） |
| set_start | path | 设为启动场景（改 project.json） |

### 9.6 scene_edit 的 instantiate 和预制体实例

`{ "op": "instantiate", "prefab": "prefabs/lamp.prefab.json" 或预制体 id, "ref", "name", "parent", "folder", "tags", "at": { "pos", "rot", "scale" }, "overrides": [{ "path", "value", "entity"? }] }`。snap 暂未实现（返回警告）。对实例的 update：Transform 改实例本身，其他组件字段记成覆盖，unset 覆盖路径表示还原；子实体 id `<实例 id>~<预制体实体 id>` 也可以 update（记成对子实体的覆盖）。预制体文件格式见 03 第 4.2.1 节，agent 可以直接写。编辑器里的“创建预制体”和“应用到预制体”走 Core 的 `prefab.create` / `prefab.apply`（暂未开放为 MCP 工具）。

## 11. editor_command（2026-12-13 实现，hades 车道）

列出或执行编辑器扩展（05 第 8 节）注册的命令。实现：MCP `packages/mcp/src/tools/editor-ext.ts`，Core `packages/editor-core/src/handlers/editor-ext.ts`（`editorExt.bundle`、`editorExt.list`、`editor.command`），页面 `packages/editor-ui/src/extensions.tsx`（`ui.extList`、`ui.extCommand`）。

| 参数 | 说明 |
|---|---|
| list | true：返回扩展 bundle 的构建状态（sources、diagnostics）和页面里已注册的 inspectors / panels / gizmos / tools / commands / importers；页面没打开时 registered 为 null |
| id、args | 执行命令；args 由命令自己定义（list 返回每个命令的 description） |

- 执行命令需要编辑器页面打开（EDITOR_UNAVAILABLE）；没有这个命令时 NOT_FOUND，details 列出可用命令；命令抛错时 VALIDATION_FAILED。
- 命令里通过 ctx.edit 做的场景修改是普通的可撤销事务（标为用户操作）。
- 例子：`editor_command(id="roomgraph.generate", args={ seed: 7 })` 返回房间图（和运行时同一个生成函数，用来验证“同种子同结果”）；`editor_command(id="encounter.addSpawn", args={ pos: [3, 0, 3] })`。

project_create 的 template 增加 `roguelike-hades`（docs/09）。

2026-12-13（td 车道）：template 的可选值改成**引擎 templates/ 下带 project.json 的目录**（MCP 启动时扫描，blank-3d 排第一），工具说明里的模板介绍取各模板 README 标题后的第一段；新增模板只要放进 templates/，不用改 MCP 代码（也避免引擎代码里出现玩法词）。当前：blank-3d、roguelike-hades、tower-defense（docs/09 第 11 节）。

## 10. 运行调试和帧时间（2026-12-13 实现，渲染车道）

### 10.1 run_control

| 参数 | 类型 | 说明 |
|---|---|---|
| pause | bool | true 暂停，false 继续 |
| step | int 1～600 | 暂停并推进 N 个固定步（每步 1/60 秒） |
| timeScale | 0.05～10 | 时间倍速 |
| maxFps | 非负安全整数 | 渲染上限，默认 60，可设 120、144 等。0 跟随设备刷新，不改变固定步长 |
| colliders / triggers | bool | 显示碰撞体（绿，角色控制器青）/ 触发区（黄：仅触发碰撞体、传送点范围） |
| tier | auto / T0～T3 | 性能档位，只影响这次运行（玩家设置保存在浏览器 localStorage） |

- 返回运行状态：scene、paused、timeScale、maxFps、tier、tierInfo（自动检测结果和原因）、frame（逻辑帧号）、audio、ui、animation、debugDraw、post（当前后处理）等。
- 没有运行时返回 NOT_RUNNING；参数不合法返回 VALIDATION_FAILED（MCP 层的 schema 先拦一遍）。
- 实现：`packages/mcp/src/tools/render.ts` → Core `run.control`（`packages/editor-core/src/handlers/render.ts`）→ 编辑器页面 `ui.runControl`。

### 10.2 run_observe.frameTime

运行中 run_observe 的结果多一个 frameTime 字段（取不到时没有这个字段）：

```json
{ "tier": "T2", "backend": "WebGPU", "avgMs": 16.7, "p99Ms": 21.3, "maxMs": 40.1, "fps": 59.9, "samples": 600,
  "logicMs": 0.6, "renderMs": 2.1, "drawCalls": 101, "triangles": 36705, "resolutionScale": 1, "paused": false, "timeScale": 1, "over": [] }
```

完整采集（按实体 / 材质 / 贴图归因）用 Core RPC `run.perf`，字段见 04 第 9.2 节；perf_profile 基于它实现。

## 11. M4 产品化新增和变更的工具（2026-12-13 实现）

### 11.1 run_start（变更：mode）

参数增加 `mode?: "viewport" | "window" | "browser"`（默认 viewport），window 还可以传 `width`、`height`、`timeoutMs`。做法见 05 第 9.1 节。

| mode | 返回 data |
|---|---|
| viewport | 原来的结果加 `mode: "viewport"` |
| window | `{ running: true, mode, scene, url, run, window: "msedge.exe" / "desktop" / "default-browser", runtime }`；窗口 30 秒内没连上 Core 返回 EDITOR_UNAVAILABLE |
| browser | `{ running: false, waiting: true, mode, scene, url, run }`，hints.next 提示把 url 打开到预览面板或浏览器 |

run_observe 在独立运行时返回 `mode`、`url`，截图和 state 来自播放器；播放器还没连上时要截图或 state 返回 EDITOR_UNAVAILABLE。run_stop 返回 `mode`。

独立运行时和视口内运行的能力对齐（合并时接入，2026-12-13）：

| 能力 | 独立运行时（window / browser） | 说明 |
|---|---|---|
| 脚本 | ✅ | run_start 先构建脚本（有阻止运行的错误同样返回 SCRIPT_ERROR），返回 build、actions；播放器从 player.boot 拿到 Core 内存里的当前 bundle（含组件 Schema） |
| 脚本热重载 | ✅ | 播放器订阅 Core 广播的 scripts.built，取 script.bundle 后在下一次 frame() 前应用，发 scripts.applied |
| scriptErrors / 脚本日志 | ✅ | 播放器发 runtime.scriptError / runtime.scriptLog，Core 用 source map 映射成“文件:行” |
| run_input / run_eval / watches | ✅ | Core 发给播放器的 ui.input / ui.eval / ui.watches，处理代码和编辑器共用（runtime/src/remote-play.ts） |
| run_observe.frameTime、run_control | ✅ | 播放器同样用 PlayRuntime（渲染管线、档位、相机跟随、动画音频 UI、场景切换） |
| 配表 / input.json 热更新 | ✅ | 播放器订阅 tables.changed、input.changed |
| 播放器还没连上（browser 模式没打开 url） | ❌ | run_input、run_eval、截图、state 返回 EDITOR_UNAVAILABLE（“独立运行时的播放器页面还没有连上 Core”）；没有在运行返回 NOT_RUNNING |

实现：Core 的 `server.runTarget()` 在独立运行时返回播放器连接，否则返回编辑器页面；run.input、run.eval、run.observe 的 state / watches / frameTime、run.control 都发给它。Web 构建（静态模式）没有 Core，不支持这些调试工具；game.json 带上脚本 bundle（含组件 Schema）和配表数据，脚本照常运行。

### 11.2 project_build

参数：`target: "web"`（默认）、`scenes?: string[]`、`outDir?: string`（相对项目根目录，必须在 build/ 下）。同步执行（目前几十毫秒到几秒，任务系统 job_status 合并后再改成 job）。

```json
{
  "outDir": "D:/projects/my-game/build/web", "entry": ".../build/web/index.html",
  "scenes": ["scenes/main.scene.json"],
  "assets": { "included": 2, "excluded": 1, "processed": 0, "missing": [] },
  "scripts": null, "files": 6, "bytes": 5400000, "durationMs": 40
}
```

warnings：引用了不存在的资产、有脚本但没有 bundle、模型外部文件可能没带上。hints.next：用“发布为应用”发布 outDir；本机试玩 `aige serve <outDir>`。

### 11.3 report_export（只读）

参数：`note?: string`（问题描述）、`upload?: boolean`（默认 false，配置了上报地址才会上传）。返回 `{ path, bytes, files, uploaded }`。内容见 05 第 11 节。

## 12. 无头模拟和性能分析（2026-12-13 实现，sim 车道）

两个工具都是长任务（JobManager，07 第 3.1 节）：返回 `job`，用 `job_status(job_id, wait_ms)` 取结果；传 `wait_ms > 0` 时直接等到结束（或超时后返回 running 的 job）。同一时间只能有一个 sim_run、一个 perf_profile（BUSY）。实现：Core `packages/editor-core/src/handlers/sim.ts`、`handlers/perf.ts`，MCP `packages/mcp/src/tools/sim.ts`，引擎 `packages/sim`（04 第 11 节）。

### 12.1 sim_run（只读）

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| action | run / bots | run | bots：列出内置 Bot 和项目里 defineBot 注册的 Bot（名字、说明、参数、文件:行） |
| scene | string | 当前场景 | |
| runs、seed | int | 10、1 | 种子 seed, seed+1, …；runs ≤ 1000 |
| seeds | int[] | — | 直接指定种子（优先） |
| duration | number | 120 | 每局最长游戏秒数（≤ 3600），到时结局为 timeout |
| bot | { name, params? } | 不操作 | 见 04 第 11.3 节 |
| metrics | EventMetric[] | [] | 从事件派生指标：`{ name, event, kind: count/sum/observe/set, field, by, where }` |
| end | EndRule[] | [] | 额外结束条件：`{ event }` / `{ none: [组件] }` / `{ gone: 实体 }`，加 outcome / outcomeField |
| watches | string[] | 全部 | 结束时记录的 debug.watch 键 |
| workers | int | min(局数, CPU−1, 8) | 1～16 |
| speed | number | 0 | 每局最多几倍实时（0 = 尽快） |
| wait_ms | int | 0 | |

结果（job.result）：

```json
{
  "scene": "scenes/main.scene.json", "runs": 100, "bot": "aige.seek",
  "perf": { "wallMs": 979, "workers": 8, "inWorker": true, "gameSeconds": 699.9, "throughput": 715.2, "speedPerRun": { "min": 222.1, "p50": 526.4 } },
  "summary": {
    "runs": 100,
    "outcomes": { "win": { "count": 100, "rate": 1, "duration": { "n": 100, "mean": 6.98, "p50": 7.13, "p90": 8.70 } } },
    "totals": { "pickup.count": { "mean": 8 } },
    "shares": { "pickup.count": { "big": { "total": 516, "share": 0.645, "perRun": 5.16 } } },
    "samples": { "pickup.time": { "mean": 3.1, "histogram": { "min": 0.2, "max": 9.8, "width": 0.96, "counts": [] } } },
    "values": {}, "watches": {}, "botActions": { "dash": { "mean": 4.2 } }, "speed": {}, "setupMs": {},
    "scriptErrors": [{ "file": "scripts/game.ts", "line": 34, "col": 47, "system": "Pickup", "message": "TypeError: …", "count": 4, "runs": 4, "firstSeed": 1 }],
    "errors": []
  },
  "perRun": [{ "seed": 1, "outcome": "win", "duration": 6.5, "speed": 410, "totals": { } }],
  "report": ".aige/sim/j_1.json", "warnings": []
}
```

- 完整结果（每局的 totals、by、values、samples、botActions、watches、日志）写进 `report` 文件；perRun 最多 100 条。
- 错误：SCRIPT_ERROR（脚本有阻止运行的错误，同 run_start）；VALIDATION_FAILED（Bot 不存在时 details 列出可用 Bot；sum/observe/set 指标缺 field 等）；BUSY（已有 sim_run 在跑）。
- hints.next：有脚本运行时错误时先提示“文件:行”；超过一半 timeout 时提示检查结束条件或 Bot；否则提示报告文件和“改数值后用同样的种子再跑一次比较”。
- 无头里没有渲染、音频、UI（选择交给 Bot.choose）、场景切换（scene.load 记警告后忽略）；大场景的地形高度场碰撞和导航网格会加载。

### 12.2 perf_profile（只读）

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| scene | string | 当前场景 | |
| mode | viewport / window / browser | viewport | 在编辑器视口或独立运行时里跑；browser 时 job 进度说明里给出播放器地址（“请打开 <url>”），20 秒内没连上返回 EDITOR_UNAVAILABLE |
| tiers | (T0～T3)[] | [T0, T1, T3] | 逐个强制档位（run_control tier），结束后 run_stop |
| seconds / warmup | number | 5 / 1.5 | 每个档位的采样秒数（1～60）/ 预热秒数（不计入，0～30） |
| bot | { name, params? } | — | 和 sim_run 同一套 Bot（@aige/sim/drive），在页面里通过动作层操作 |
| camera | { points: [x,y,z][], seconds? } | — | 主相机实体沿折线匀速移动（朝向不变）；和 bot 二选一；都不写时不操作 |
| seed、top | int | 1、5 | top：归因列表长度 |
| wait_ms | int | 0 | |

结果：`table`（每个档位一行：tier、backend、fps、avgMs、p99Ms、budgetP99Ms、drawCalls、triangles、textureMB、over、pass）、`tiers`（完整报告：frameTime、logicMs、renderMs、budget、over、byEntity、byMaterial、byTexture）、`advice`（每个超预算项给出原因方向和排名前三的实体 / 材质 / 贴图）、`warnings`、`report`（`.aige/perf/<job>.json`）。

- 超预算判断来自渲染车道的 `run.perf`（04 第 9.2 节）：Draw Call、三角形、P99 帧时间（采样 ≥ 60 帧时）、贴图内存，预算按档位取 tiers.md。
- warnings：T0/T1 不是在 WebGL2 上测的（规范以 WebGL2 为准，编辑器地址加 `&backend=webgl2` 重测）；采样不足 30 帧（页面在后台被暂停）；实际档位和要求的不同（运行中自动降档）。
- 需要编辑器页面在前台；首次运行的档位自动检测不会覆盖 perf_profile 强制的档位（2026-12-13 修复）。

## 13. 游戏界面：ui_query、ui_edit（2026-12-13 实现，ui 车道）

格式见 03 第 4.8 节。工具写在 `packages/mcp/src/tools/ui.ts`，Core RPC 在 `packages/editor-core/src/handlers/ui.ts`（`uiDoc.list / get / all / edit / delete`、`docs.ui`），文件服务在 `packages/editor-core/src/ui-docs.ts`。工具总数 38 → 40。

### 13.1 ui_query（只读）

| 参数 | 说明 |
|---|---|
| screen | 界面名（`hud`）或路径（`ui/hud.ui.json`）；不传时列出全部界面 |
| resolution | [宽, 高]：再返回这个分辨率下的布局 |

返回：不传 screen 时 `screens: [{ name, path, widgets, visible, layer, ref, error }]`；传 screen 时 `name、path、doc（规范化后的整个文件）、error、issues、bindings: [{ id, prop, expr }]、warnings`（绑定的组件或字段不存在），带 resolution 时加 `layout: { resolution, scale, root: [宽, 高], rects: { 控件 id: [x, y, 宽, 高] } }`（参考像素，相对界面根区域；List 模板里的控件取第 1 项）。

### 13.2 ui_edit

| 参数 | 说明 |
|---|---|
| screen | 界面名（必填）；名字用字母、数字、下划线、减号、中文，可以有子目录 |
| create | 界面不存在时新建（不传时界面不存在返回 NOT_FOUND） |
| settings | 界面设置 ref / scale / visible / layer / safePadding / vars；新建时作为初始值，已有界面时等于一个 `screen` 操作 |
| ops | 操作数组，按顺序执行，一批全成功或全不生效 |
| label | 撤销历史里的说明 |
| dry_run | 只校验不写盘 |
| delete_screen + confirm | 删除整个界面文件：不带 confirm 只返回要删的文件，带 confirm 才删（可撤销） |

| op | 字段 | 说明 |
|---|---|---|
| create | type、ref?、id?、parent?、index?，其余属性直接写（anchor、pos、size、margin、text、style、bind……；也可以放在 props 里） | parent 是控件 id 或同一批 create 的 ref，不写为根；index 是插入位置。没写的类型字段按 Schema 补默认值 |
| update | id、set { 点路径: 值 }、unset [点路径] | 例：`"style.color"`、`"bind.value"`（bind 的键可以带点：`"bind.style.color"`）、`"pos"`；值为 null 表示去掉可选项；`set.id` 改 id（同批 ref 跟着改）；不能改 type 和 children |
| delete | id | 连同子控件 |
| reparent | id、parent（null 为根）、index? | 不能挂到自己或子控件下，不能挂到非容器下 |
| move | id、index? / pos? / by? | index 调同级顺序（0 在最底下），pos 设偏移，by 平移（拉伸方向上平移 margin） |
| duplicate | id、ref?、offset? | 复制（含子控件，全部新 id），放在原控件后面，默认偏移 [20, 20] |
| screen | set { ref、scale、visible、layer、safePadding、vars、vars.<变量> }、unset [vars.<变量>] | 改界面设置 |

返回 `txn`、`data: { screen, path, created, refs, changed: [{ id, change: created/updated/deleted/moved }], widgets（控件总数） }`、`warnings`（绑定警告；没有变化时“界面没有变化”，不产生事务）。错误：VALIDATION_FAILED（details 的 path 指向 ops[i] 或 widgets[…] 里的字段）、NOT_FOUND（界面或控件不存在）；图片引用的资产不存在或不是贴图也是 VALIDATION_FAILED。

写入和撤销：Core 是唯一写入者，写盘后广播 `uidoc.changed { name, path, doc }`，编辑器画布和运行中的游戏（视口、独立窗口、浏览器）立即热重载；事务是 `custom` 类型（撤销 / 重做就是写回前 / 后的文件内容），editor_undo 可以撤销。agent 或用户直接改文件也会被监听：内容和 Core 最近写过的不同时重新校验、广播，并记一个 source=external 的“外部修改”事务。编辑器“界面”模式里的修改走同一个 `uiDoc.edit`（source=user）。

### 13.3 其他工具的变化

| 工具 | 变化 |
|---|---|
| sdk_docs | 新增 topic=`ui`：格式、布局、每种控件的属性表（从 Schema 生成）、绑定、点击事件和脚本示例、ui_edit 操作；topic=sdk 的运行时表加了 `ui.screen` |
| editor_view | 新增 `ui` 参数：`{ screen?, preset?: "16:9" \| "4:3" \| "21:9" \| "phone-landscape" \| "phone-portrait", select?: [控件 id], guides?, mode?: "ui" \| "scene" }`。切到界面模式、打开界面、设预览分辨率、选中控件；screenshot=true（默认）时返回界面画布截图（预览分辨率，最大边 maxSize）和 `ui: { mode, screen, preset, selection }`。`mode: "scene"` 切回场景模式；不带 ui 但带 select / focus / camera 时也自动切回场景模式 |
| run_observe | 运行中的截图叠加游戏 UI（DOM 覆盖层按样式画上去，见 04 第 9.3 节）；`state` 里的 ui 快照多了 `screens: [{ name, shown, loaded, vars, texts }]` |
| project_validate | 新增校验器 `ui`（格式、属性、绑定语法是 error，贴图引用错误是 error，绑定的组件 / 字段不存在是 warning） |
| project_build | game.json 新增 `ui`（全部能用的界面） |

自测：`node tools/e2e-ui.mjs`（50 项，见 docs/开发报告/ui.md）。
## 14. 2D：tilemap_edit 和相关变化（2026-12-13 实现，2d 车道）

### 14.1 tilemap_edit

编辑 Tilemap 组件的格子（格式 03 第 4.9 节）。整次调用一个场景编辑事务（editor_undo 可撤销），编辑器和运行中的游戏立即更新。实现：`packages/mcp/src/tools/two-d.ts` → Core RPC `tilemap.edit`（`packages/editor-core/src/handlers/two-d.ts`）。

| 参数 | 说明 |
|---|---|
| scene | 场景路径，默认当前场景 |
| entity | Tilemap 实体的名字或 ID；不写时取场景里第一个 Tilemap |
| create | 实体不存在时新建：{ name, tileset, pos, cellSize } |
| tileset / cellSize | 换图块集（必须是 tileset 资产）、改格子尺寸 |
| ops | 按顺序执行，一批全部成功或全部不生效（最多 20 万格） |
| label / dry_run | 撤销历史说明；只校验不写盘 |

| op | 参数 | 说明 |
|---|---|---|
| set | layer?, cells: [[x, y, 图块], ...], random?, seed? | 逐格设置；图块 -1 或 null 擦除；给了 random 时每格按权重随机（cells 可以只写 [x, y]） |
| fill | layer?, rect: [x0, y0, x1, y1], tile 或 random: [[图块, 权重], ...], seed? | 矩形填充（含两端），tile -1 擦除；random 是随机笔刷：按格子坐标 + seed 做确定性随机（重画结果不变） |
| rule | layer?, rule: 规则名, cells?: [[x, y], ...], rect?, erase?, seed? | 规则图块（2d2）：画（erase=true 时擦除）图块集 rules 里的一种地形，这些格子和周围 8 邻接按掩码自动选图块（03 第 4.10 节）；规则不存在时 VALIDATION_FAILED 并列出现有规则 |
| erase | layer?, rect? / cells? | 擦除矩形或格子；都不写清空整个图层 |
| flood | layer?, at: [x, y], tile, bound? | 油漆桶：和 at 相连、图块相同的格子；范围是现有格子的包围盒外扩 bound 格（默认 0，最多 64） |
| layer | action: add / remove / update / move, name, set?: { name, z, collide, visible, tint }, index? | 图层管理 |

返回：{ txn, scene, entity, changedCells, layerChanges, layers: [{ name, z, collide, visible, tiles, bounds }], tileset, tileCount }。错误：图层不存在、图块序号超出图块集 count、坐标不是整数、矩形过大 → VALIDATION_FAILED（details 带 ops[i] 路径）；实体不存在、没有 Tilemap → NOT_FOUND / VALIDATION_FAILED。

### 14.2 其他工具的变化

| 工具 | 变化 |
|---|---|
| project_create | 模板 `platformer-2d`（2D 平台跳跃，docs/14） |
| sdk_docs | topic=`2d`：坐标约定、2D 组件（含 Joint2D）、图块集格式（shape、rules）、tilemap_edit 操作（含 rule / random）、physics2d / sprites / tilemap / camera2d / collisions2d API、碰撞事件、编辑器说明 |
| scene_edit | 无需改动：2D 组件和其他内置组件一样 create / update（Schema 校验）；Tilemap 的格子建议用 tilemap_edit。改帧动画片段：`{ op: "update", id, set: { "components.SpriteAnimator.clips": [{ name, frames, fps, loop, events: [{ frame, name }] }] } }`（一次调用一个事务；没有帧、fps 越界、片段名重复 → VALIDATION_FAILED）；加关节：`components: { Joint2D: { type: "revolute", anchor: [0, 2] } }` |
| project_status / workflow_update | 2D 项目（dimension = "2d"）换一套检查项（2d2，`editor-core/src/workflow-2d.ts`）：核心玩法 = 脚本 0 错误、运行 0 报错、bot-clear（最近一次带 Bot 的 sim_run 有通关的局、平均用时 ≤ 120 秒）、试玩确认；关卡白盒 = tilemap-collision（有参与碰撞的图块）、tile-reachable（出生点到终点按跳高 3 格 / 跳远 4 格可达，墙挡住的跳跃不算）、关卡流程确认；美术 = sprites-textured（精灵有贴图 ≥ 80%）、资产检查没有 fail。不再出现导航类 unavailable |
| project_build | 2D 项目：图块集资产引用的贴图也一起带上（2d2 修正：之前只沿材质找贴图，Web 版 Tilemap 没有贴图） |
| editor_view | camera 增加 `2d`（切到正交 2D 视图并显示全部）、`3d`；2D 视图时返回 view2d { center, viewH, pixelsPerUnit } |
| asset_search | type 增加 `tileset` |
| sim_run | 2D 场景照常运行（Rapier 2D、斜坡、关节、碰撞事件、帧动画、Tilemap、相机跟随）；图块集随场景发给 Worker |

新增 Core RPC：`project.dimension`、`tileset.get`、`tilemap.get`、`tilemap.edit`。MCP 工具总数 41。

## 15. 设备预览和触屏：editor_view / run_start 的 device（2026-12-13 实现，mobile 车道）

工具数量不变（41 个）。两个工具新增同一组参数（`packages/mcp/src/server.ts` 的 DEVICE_PARAMS）：

| 参数 | 值 | 说明 |
|---|---|---|
| device | free / 16:9 / 4:3 / 21:9 / iphone-15 / iphone-15-pro-max / iphone-se / android / fold / ipad / ipad-pro | 编辑器视口的设备预览（05 第 3.2 节）；free 恢复铺满。编辑器会记住 |
| orientation | portrait / landscape | 手机和平板的方向；不传时沿用当前方向，从自由切过来时用项目推荐方向 |
| touch | boolean | 设备预览里模拟触屏：运行时显示虚拟摇杆和按钮（04 第 9.4 节） |
| mask（只有 editor_view） | boolean | 圆角、刘海 / 灵动岛遮罩，默认开 |

- editor_view：先切设备再截图，截图按设备比例（例如 iPhone 15 竖屏 590×1280），带遮罩和安全区虚线；返回 `device: { device, orientation, width, height, dpr, safe, touch, mask }`。不传 device 参数时也返回当前设备。不存在的设备返回 MCP_INPUT。
- run_start（viewport）：先切设备再开始运行，返回 `device`；run_observe 截图同样按设备比例并带遮罩和触屏控件。run_input 注入期间屏蔽触屏值，注入结果不受影响。
- run_start（window / browser）：播放器地址带 `device`、`orientation`、`touch=1`（04 第 12.2 节），window 模式的窗口按设备比例打开（长边 ≤ 900）。
- editor_view 的 `ui.preset` 改为字符串：原来的 16:9 / 4:3 / 21:9 / phone-landscape / phone-portrait 之外，可以写 `<设备>:<portrait|landscape>`（例如 iphone-15:portrait），和设备预览同一份设备表。
- run_observe 的 state 里运行时状态（PlayRuntime.debugState）多了 `touch`：是否显示、每个控件的位置和当前值。
- 用法示例（agent 验证手机竖屏画面）：`editor_view({ device: "iphone-15", orientation: "portrait" })` → 看截图里 HUD 是否被灵动岛挡住；`run_start({ device: "android", orientation: "landscape", touch: true })` → `run_observe(screenshot=true)`。


## 16. 分享：project_share（2026-12-13 实现，share 车道）

工具总数 41 → 42。完整流程和渠道对比见 [16-分享与发布](16-分享与发布.md)，技能是 `aige-share`。

| 参数 | 值 | 说明 |
|---|---|---|
| target | web / wechat-link / web-multiplayer / wechat-miniprogram / xiaohongshu | 必填；不写渠道时 agent 默认 web |
| title / description | string | 写回 `settings/share.json`，下次不用再传 |
| publicUrl / multiplayerUrl | string | 网页版 / 联机版发布后的链接，用来生成 og:url、二维码、小程序 config.js |
| cover | 图片路径 | 不传时用编辑器视口截图 → 最近运行截图 → 占位图 |
| appId / appName / slogan / version | string | 小程序 AppID、小工具名称（≤14 字）、简介（≤14 字）、版本号 |
| xhsMode | card / game | 小红书：卡片（默认）/ 整包（目前受 CSP 限制跑不起来） |
| wait_ms | number | 长任务：没结束返回 `job_id`，用 `job_status` 等，默认 60000 |

返回 `target`、`outDir`、`publishDir`、`checks`（每项 id / ok / detail）、`warnings`、`userSteps`、`say`（用户可以直接在 Agent 里说的话）、`size`（文件数 / 字节 / gzip）、`qr`。`hints.next` 会明确：把 `userSteps` 原样告诉用户；发布和上传都要用户在当轮明确同意；拿到链接后再调用一次 `project_share(publicUrl=…)`。

错误沿用 07 第 2 节：`target` 不合法、publicUrl 不是 http(s) 返回 VALIDATION_FAILED；联机版没有 server.mjs 时 VALIDATION_FAILED 并建议改用 web（联机功能合并后由 web 构建产出）；小程序还没有发布链接时 checks 里的 `mp-url` 为 false 并提示先发布网页版。

Core RPC：`project.share`（长任务）、`share.serve` / `share.stopServe`（本机试玩静态服务）、`share.qr`、`share.status`。工具实现 `packages/mcp/src/tools/share.ts`，产物生成 `packages/editor-core/src/product/share.ts`，编辑器对话框 `packages/editor-ui/src/share-dialog.tsx`。

联机相关参数（`project_build(multiplayer)`、`run_start(players)`、`run_input(client)`、`run_eval(client)`）见 [15-多人联机](15-多人联机.md) 第 4 节；工具总数不变。
