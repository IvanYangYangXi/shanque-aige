# 七个阶段的执行细则

每个阶段开始时都先调用 `project_status`，读 `workflow.stage` 和 `workflow.checks`（每项有 id、label、manual、status、detail）。检查项定义在引擎的 `packages/editor-core/src/workflow-stages.json`，下表是可用检查项的说明，只执行当前 checks 中出现的项目。3D 项目的专项检查按 [能力选择与验收](acceptance.md) 配置。

- status = pass / fail：由山雀自动判断，fail 时按 detail 处理。
- manual = true（status 为 pending）或 status = unavailable：先问用户，用户同意后 `workflow_update(action="confirm", check="<id>")`。unavailable 的项要先按“替代验证”做过，再请用户确认，并在对话里说明是人工确认。
- 全部 pass 或已确认后 `workflow_update(action="advance")`。

当前会话里没有某个工具或模板时按 SKILL.md 第 5 节处理：告诉用户，用替代办法或跳过，不要模拟。用户明确说过“不用确认”时，下文的“请用户确认”按 SKILL.md 第 1 节的例外处理（自己补全、替代验证后 confirm，最终回复里列出替用户确认的项）。

## 1 立项 concept
- 目标：确定游戏类型、视角、核心循环、目标体验、范围（首个版本做哪些内容）。
- 步骤：向用户问清楚这 5 项（每次最多问 3 个问题；用户已经给了完整描述或明确说不用确认时，不再追问，按描述补全）→ 写入 `design/concept.md`，二级标题必须包含：类型、视角、核心循环、目标体验、范围（另外建议写一句话概念、参考作品，以及打磨阶段要用的可观察目标与验收区间）→ `project_status` 确认 concept-doc 为 pass → 请用户确认。
- 完成标准：

| 检查项 id | 标准 | 方式 |
|---|---|---|
| concept-doc | `design/concept.md` 含 类型、视角、核心循环、目标体验、范围 5 个章节 | 自动 |
| concept-confirmed | 用户明确确认概念 | 人工 |

- 常见错误：范围过大。首版内容应当能在 1～2 周内做成可以玩的版本。

## 2 核心玩法 core-gameplay
- 目标：用白盒验证核心循环（输入、规则、反馈、继续或重试）。
- 步骤：优先复用模板和玩法模块（project.json 的 `modules`）；新增或调整行为按 aige-scripting 技能执行（`script_check` errors 为 0）→ `scene_edit` 摆白盒、给实体加组件 → 按 aige-debug-loop 技能：`run_start` → `run_observe`（看 `scriptErrors`）→ `run_input` 模拟操作 → `run_eval` 读结果 → 修正 → 可模拟时用 `sim_run` 验证目标，无法模拟时记录实机状态变化→ 请用户试玩。
- 完成标准：

| 检查项 id | 标准 | 方式 |
|---|---|---|
| scripts-ok | 脚本构建 0 错误（语法、lint、清单） | 自动 |
| run-no-errors | 最近一次运行 0 报错 | 自动（要先运行过） |
| bot-clear | Bot 能在 120 秒内通过一个关卡单元 | 检查器未接入（unavailable）。验证：`sim_run` 的 `outcomes` 里 win 比例和用时；也可以 `run_start(paused=true)` 后用 `run_input(realtime=false)` 走一遍并 `run_eval` 证明通过。 |
| playtest-confirmed | 用户试玩确认 | 人工 |

- 常见错误：这个阶段就去换美术资源。应保持白盒。

## 3 配表 data
- 目标：把需要批量维护的数据整理成配表。没有这类数据时直接检查项目和引用，不创建空表。
- 步骤：写 `tables/<表名>.schema.json`（格式见 `table_query` 的说明）→ `project_validate` → `table_write` 批量写入（upsert；删除和整行替换先 dry_run）→ `table_query` 抽查 → 组件字段用 `t.rowRef(表名)` 引用行，脚本用 `tables.get` 读取 → `project_validate`。
- 完成标准：

| 检查项 id | 标准 | 方式 |
|---|---|---|
| tables-exist | 至少 1 张配表 | 自动 |
| validate-zero | `project_validate` 0 错误 | 自动 |
| no-dangling | 没有悬空引用（rowRef、assetRef） | 自动 |

- 常见错误：在脚本里写死数值；手改 `*.table.json`（要用 `table_write`，它会校验并进撤销历史）。

## 4 关卡白盒 level
- 目标：打通场景或界面流程。界面驱动的游戏验证进入、操作、结算和返回，不要求地图。
- 步骤：
  - 普通关卡：`scene_manage(action="create")` 新建场景 → `scene_edit` 摆白盒（地面要有 Collider）；重复的结构做成预制体再 `instantiate`。
  - 道路、曲线、路口、地形分层、纹理绘色、植被和区域先读 [场景工具](world.md)。
  - 野外：`scene_manage(action="create", large=true)` 或 `world_manage(action="create")` → `terrain_edit` 雕刻和绘制 → `foliage_scatter` 布植被 → `scene_edit` 摆物体（RegionVolume 划地点和刷怪区、Spline 画路径）。
  - 依赖导航时：`navmesh_bake` → `job_status` 等结果，看 coverage、islands → 用 `run_start` 走一遍（`run_input` 的 moveTo）。
  - 用了 roguelike-hades 模板时：`editor_command(id="roomgraph.generate", args={ seed })` 预览房间图，同一种子应得到相同结果。
- 完成标准：

| 检查项 id | 标准 | 方式 |
|---|---|---|
| nav-coverage | 导航覆盖率 ≥ 95%，且没有过期 | 自动（大场景按地形面积计算；普通场景没有覆盖率统计时为 unavailable，看 `navmesh_bake` 结果后人工确认） |
| spawn-to-exit | 启动场景出生点与出口连通 | 自动检查连通区域，实机复核：`run_input` 的 moveTo 从出生点走到出口（status 为 done），或脚本里 `navigation.findPath` 不为 null。然后人工确认 |
| flow-review | 完成主路径，复测继续或重试 | 人工，附操作前后状态 |
| level-chain | 关卡链能按种子生成 | 人工：同一种子运行两次结果相同 |

- 常见错误：房间缺少门或出生点；改了地形或碰撞体后没有重新 `navmesh_bake`（`project_validate` 会报“导航网格已过期”）。

## 5 美术资源 art
- 目标：替换占位资源。
- 步骤：按 aige-assets 技能生成或导入资源（带 preset 和 source）→ `asset_info` 看检查结果，fail 先修 → 用项目实际资源替换占位内容。采用模型时用 `scene_edit` 把白盒换成 Model（或改配表里的 assetRef）→ 按 aige-render-perf 技能调材质和天光 → `editor_view(screenshot=true)` 确认。
- 完成标准：

| 检查项 id | 标准 | 方式 |
|---|---|---|
| placeholder-ratio | 占位资源替换率 ≥ 80%（模型实体 / 可见实体） | 自动 |
| assets-no-fail | 资产检查没有 fail（`asset_manage(action="validate")` 可汇总） | 自动 |

## 6 打磨 polish
- 目标：加上特效、音效、UI，调好数值平衡，做好性能分档。
- 步骤：音效、UI、相机等用 SDK 的 audio / ui / camera（aige-scripting）→ 按立项目标用 `sim_run` 的 targets 或可复现操作验收 → 调整后按相同条件复测 → 按 aige-render-perf 技能对 T0、T1、T3 跑 `perf_profile` 并处理超标项 → 请用户确认。HUD 放在屏幕顶部时注意编辑器里的安全区（aige-scripting 第 4 节 ui）。
- 完成标准：

| 检查项 id | 标准 | 方式 |
|---|---|---|
| goal-review | 立项目标达成 | 人工，附实测指标或交互记录 |
| sim-balance | `sim_run` 跑 100 局，死亡率落在 `design/concept.md` 写的目标区间 | 检查器未接入（unavailable）。用 `sim_run` 的 summary 对比目标区间后人工确认 |
| perf-budget | T0～T3 都达到 `aige-render-perf/references/tiers.md` 的预算 | 检查器未接入（unavailable）。用 `perf_profile` 的 table（pass 字段）对比后人工确认，**不要估算** |
| polish-confirmed | 用户确认打磨完成 | 人工 |

## 7 发布 ship
- 步骤：`project_validate`（0 错误）→ `project_build`（输出 `build/web/`，同步执行）→ 看返回的文件数、大小、警告 → `project_status` 确认 build-ok、bundle-size → 用户同意后，用 WorkBuddy 的“发布为应用”把 `build/web` 发布成链接 → 请用户打开链接确认能玩。
- 要分享给好友（带分享卡片、封面、二维码，或者发到微信、小程序、小红书小工具）时改用 `project_share(target="web")`，产物在 `build/share/web`，流程按 aige-share 技能。
- 完成标准：

| 检查项 id | 标准 | 方式 |
|---|---|---|
| build-ok | 最近一次构建成功 | 自动 |
| bundle-size | 包体 ≤ 预算（`settings/build.json` 的 maxSizeMB，默认 64MB） | 自动 |
| published | 发布成功，用户确认链接可以打开 | 人工 |

- 常见错误：资产检查有 fail 时直接构建（先回到美术阶段修）；没征得用户同意就发布。