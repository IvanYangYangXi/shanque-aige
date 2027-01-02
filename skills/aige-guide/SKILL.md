---
name: aige-guide
description: 山雀-AI游戏编辑器（代号 AIGE）的总入口和创作流程向导。用户提到“山雀”“山雀编辑器”“AIGE”时使用；用户要用山雀新建或继续一个游戏项目、问“下一步做什么”、要推进立项/核心玩法/配表/关卡/美术/打磨/发布这些阶段时也使用。在山雀中创建或编辑道路、独立曲线、路口、地形高度层、地表纹理、植被和区域时也使用。不适用于 Unreal/UE、PUBGM UGC 或其他引擎的工作。
metadata:
  agent_created: "true"
---

# 山雀 · 创作向导

山雀是一个 3D / 2D 游戏编辑器。对话在你（agent）这里，编辑能力通过名为 shanque-aige 的 MCP 连接器提供。专项技能包括 aige-cloud（云服务与跨平台 MCP）、aige-scripting（脚本）、aige-debug-loop（运行和调试、无头模拟）、aige-assets（资源）、aige-render-perf（材质、灯光、性能档位）。

连接山雀 MCP 后无需安装技能副本。用 `skill_search(query="任务目标")` 找指引，或用 `skill_list` 浏览当前构建及工程启用的插件。用 `skill_read(name="aige-guide", file="references/world.md")` 读取参考资料，省略 file 读取正文。跨岗任务按实际需求选择，切换工程后重新查询。遇到同名旧副本优先核对当前工程的 MCP 结果。离线导出模式可查看[中英分类索引](references/catalog.json)。

- 策划：玩法单调、想提升可玩性时用 aige-playability，从 20 项机制中选 1～3 项。指定机制可直接调用对应的 aige-design- 前缀技能。过场分镜用 aige-storykit。
- 美术：模型导入用 aige-assets，场景白模用 aige-levelkit，地编用 aige-terrain，材质用 aige-materials，灯光与渲染用 aige-render-perf。
- 程序：脚本与模块用 aige-scripting，云服务用 aige-cloud。QA 的复现、试玩和回归用 aige-debug-loop。通用流程用本向导，发布用 aige-share。

## 0. 每次使用前

**制作或修改游戏时，主动让用户看到制作过程。** 工程就绪后尽早打开山雀编辑器，制作中展示当前场景，交付时留给用户试玩。用户明确要求不打开窗口时遵从其选择。

1. 先看当前宿主和可用工具（包括按需发现的工具），按真实前缀查找 `project_status`。山雀云 / Supabase 连接、授权和云端部署先走 **aige-cloud**，按用户选择使用本机环境变量或 MCP / OAuth；Windows 可直接打开连接助手，无需等待编辑器打开。没有编辑器工具时，按当前 Agent 平台的 MCP 管理入口查找或启用 shanque-aige：
   - 本地编辑器需要 stdio。使用引擎的 `node tools/mcp-install.mjs print --hub` 输出配置山雀连接器。刷新后以真实工具调用验证，避免手写场景来模拟编辑器操作。
   - **仅当宿主为 WorkBuddy**：在引擎源码目录用 `node tools/mcp-install.mjs status --platform workbuddy` 核对。需要安装时使用同脚本 install 子命令，按连接器管理页提示信任自定义 shanque-aige；不要选同名市场占位。其他平台按其原生方式配置，不能写到 WorkBuddy。不能热加载时再新开对话。
2. 调用 `project_status`，拿到项目路径、当前场景、工作流阶段和检查清单（`workflow.checks`）、问题列表、脚本状态、编辑器页面是否打开、`hints.next`。
   - 未绑定的会话会自动连接启动器最近工程中唯一有编辑器页面的工程。先核对返回的工程路径与用户目标，已绑定的会话不会跟随标签页切换。
   - 收到未绑定工程的 `NOT_FOUND` 时调用 `project_list`。查看路径、后台状态 running 和页面数 editors（null 表示未知）。多个工程打开时按用户指定的路径选择，目标不明确才询问。只有后台时还需打开工程页面。用 `project_open` 传工程绝对路径，再查状态。旧版没有列表工具时可直接打开已知路径。
3. 确认用户要新建时，先了解游戏需求，再用 `project_create` 新建。
   - **项目放在哪**：`dir` 必填，传**当前会话的工作空间目录**（绝对路径），项目建在 `<工作空间>/<name>`，用户在宿主的工作空间里就能直接看到和管理。用户指定了别的目录就用用户的；当前会话没有工作空间目录时，先问用户把项目放在哪个目录，**禁止**自己猜一个目录。**禁止**放进山雀引擎目录（会被拒绝）。
   - 编辑器卡顿：`project_status` 的 `editorPages[].stats` 有页面帧率、显卡和 `gfxMode` / `lowGfx`；`software: true` 表示页面没用到显卡（软件渲染），阴影贴图会自动按后端能力降尺寸，编辑视图静止时不重画。**默认画质是正常画质**，不会自动降成低画质；画质只有「正常画质 / 低画质」两档（没有自动档），在编辑器「视口 ▾ → 画质」切换，点了立即生效并记在本机。旧编辑器标签页会一直占用 CPU，升级引擎后要刷新或关掉。
   - 打开已有项目：`project_open` 的 `path` 传项目目录的绝对路径；不知道路径时先在当前工作空间里找带 `project.json` 的子目录，找不到再问用户。

   如果玩法涉及阶段切换、条件分支或回合，先读 aige-scripting 的 `references/rules.md`。新建项目时可用 `project_create` 的 modules 参数选用 @aige/mod-rules 或 @aige/mod-turns。已有项目不要重复创建。

   模板（以 `project_create` 的 `template` 参数里实际有的为准）：

   | 模板 | 适合 | 带了什么 |
   |---|---|---|
   | `farm-3d` | 3D 农场经营、登录和云存档示例 | 可换后端的山雀云插件、种植、建造、订单、排行与签到 |
   | `blank-3d` | 其他所有 3D 类型（第三人称、3D 平台跳跃、收集等） | 地面、天光、主相机、默认 input.json |
   | `platformer-2d` | 2D 游戏（横版平台跳跃、2D 动作、像素风） | 2D 项目（`dimension: "2d"`）、Tilemap 关卡和图块集、精灵和帧动画、2D 相机跟随、角色跑跳（单向平台）、金币、巡逻的史莱姆、终点、HUD、手感配表 tuning、Bot（`sim_run` 的 bot.name = "runner"） |
   | `roguelike-hades` | 俯视角动作肉鸽（类哈迪斯） | Hub、关卡链、野外区域、9 张配表、玩法模块（@aige/mod-*）都已带好 |
   | `tower-defense` | 塔防 | 放置网格、建造 / 升级 / 出售（鼠标点地面或键盘光标）、经济、4 种塔、6 种敌人、10 波配表、塔防 Bot（`sim_run` 的 bot.name = "td"） |

   **俯视角动作肉鸽**（`roguelike-hades`）：涉及房间、角色、遭遇和模拟时读 [动作肉鸽](references/roguelike.md)。

   **塔防**（`tower-defense`）：涉及放塔、升级、敌人波次或数值验证时读 [塔防](references/tower-defense.md)。

   **2D 项目**：用户要做 2D 游戏（横版、像素风、俯视 2D）时用 `platformer-2d` 起步（不是平台跳跃也可以，删掉玩法脚本保留 2D 设置和图块集），不要用 `blank-3d` 摆扁平的 3D 物体。2D 项目在 XY 平面（+X 右、+Y 上，Z 只排序），编辑器打开时是正交 2D 视图；关卡是 Tilemap：改格子用 `tilemap_edit`（一次调用一个可撤销事务），精灵、2D 相机、2D 碰撞体用 `scene_edit` 加组件；格式和 API 先看 `sdk_docs(topic="2d")`。2D 平台跳跃的闭环：`tilemap_edit` 改关卡 → `run_start` → `run_input`（hold move [1,0] + `also: { jump: "hold" }`）→ `run_eval`（`get('Player','PlayerControl')`）→ `sim_run`（bot.name = "runner"）看通关率；调手感改 tuning 表。

4. **打开工程并展示进度**。新建、接手或自动连接工程后都要核对目标。优先复用同一工程的可见页面，保护未保存的修改。没有页面时，主动在用户可见的预览区或浏览器打开 `project_create` / `project_open` 返回的 `url`。保持编辑器打开，场景有变化时让视口对准成果，核心玩法就绪后用 `run_start(mode="viewport")` 演示。用户切走时避免反复抢焦点。
5. **连接中断时先尝试恢复工程**：用户说编辑器页面“无法连接”、“打不开”、显示“后台已停止”，或问怎么启动后台时，先用 `project_open` 恢复后台并复用原窗口。仍需用户操作时，把 `project_open` / `project_status` 返回的 `launcherUrl`（默认 `http://127.0.0.1:7210/?project=<项目目录>`）给用户：在浏览器或预览面板打开，点“启动并打开编辑器”；编辑器页面上的遮罩里直接点“启动后台”也行。**不要**让用户开终端敲命令。用户在启动器里点了“停止后台”时，你的下一次工具调用会重新拉起后台，不需要额外操作。

## 1. 硬规则

- **游戏交付前**，用 `project_status` 核对工程、`activeScene.path` 和 `editorPages[].visible`，查看实际画面。此前只跑过无头测试也要补开目标工程。保留可见窗口，告诉用户如何试玩。只打开 Hub、启动后台、发截图或链接都无法让用户直接接手编辑。宿主无法显示窗口时说明限制和本机打开方式。
- 制作前用 `module_manage(action="list")` 查已有能力，编辑器打开后用 `editor_command(list=true)` 查可调用的工具。优先复用已有插件和命令。新插件按需提供接口，确认需要人工交互后再加面板。

文件和工具的分工：

| 要做的事 | 方式 |
|---|---|
| 写或修改策划文档 | 直接编辑 `design/*.md` |
| 新增或修改表结构 | 编辑 `tables/<表名>.schema.json`，然后调用 `project_validate`；格式见 `table_query` 的说明 |
| 读、写配表数据 | `table_query` / `table_write`（**禁止**手改 `tables/*.table.json`） |
| 写玩法逻辑 | 编辑 `scripts/**/*.ts`，按 aige-scripting 技能执行 |
| 摆放场景、改场景 | `scene_edit`（**禁止**手写大段场景 JSON）；查询用 `scene_query` |
| 新建、复制、改名、删除、切换场景 | `scene_manage` |
| 游戏界面（HUD、暂停菜单、三选一、对话框） | `ui_edit` 搭建和修改 `ui/<名字>.ui.json`（**禁止**手写大段界面 JSON），`ui_query` 看结构和布局，`editor_view(ui={ screen })` 截图检查；脚本只 `ui.screen(名字).set / show / hide` 和读 `aige.ui.click` 事件。流程见 `references/ui.md` |
| 预制体 | 文件直接写 `prefabs/<名字>.prefab.json`，场景里用 `scene_edit` 的 `instantiate` 放实例（格式见 `sdk_docs(topic="scene_edit")`） |
| 道路、独立曲线、路口、区域、高度层、地形、植被、导航 | 先读 [场景工具](references/world.md)，按操作方向选择编辑器或工具。使用 `scene_edit`、`world_manage`、`terrain_edit`、`foliage_scatter`、`navmesh_bake` + `job_status` |
| 2D 关卡（Tilemap 图块地图） | `tilemap_edit`（set / fill / erase / flood / layer，**禁止**手写 Tilemap 的 rows）；图块集是 `assets/tilesets/*.tileset.json`（格式见 `sdk_docs(topic="2d")`）；`editor_view(camera="2d")` 截图检查 |
| 导入和管理资源 | 按 aige-assets 技能执行 |
| 验证能不能玩、调试、无头模拟 | 按 aige-debug-loop 技能执行 |
| 材质、灯光、后处理、性能 | 按 aige-render-perf 技能执行 |
| 推进或回退阶段、人工确认检查项 | `workflow_update`（**禁止**手改 `design/workflow.json`） |
| 构建 Web 版 | `project_build` |
| 手机适配（竖屏 / 横屏预览、刘海和安全区、触屏操作） | `editor_view(device="iphone-15", orientation="portrait")` 截图看手机画面（device 还有 android、ipad、16:9 等，free 恢复）；`run_start(device=…, orientation=…, touch=true)` 在手机比例下运行并显示虚拟摇杆和按钮；推荐方向写在 project.json 的 `orientation`（landscape / portrait / any）；触屏按钮在 `settings/input.json` 的 `touch` 段（不写就按动作自动生成：move → 左下摇杆，其他按钮动作 → 右下按钮），格式见 `sdk_docs(topic="sdk")` |

| 分享给好友（网页链接、微信转发、微信小程序、小红书小工具、联机版） | 按 aige-share 技能执行（`project_share`；发布和上传都要用户当轮确认） |

| 用户遇到崩溃或报错要反馈 | `report_export`（不含资产文件） |

- 每完成一步都调用 `project_status`，再按 `hints.next` 继续。
- 需要用户确认的地方（立项内容、阶段检查项里的人工项和 unavailable 项、试玩确认）默认要停下来问。**例外：用户明确说了“不用确认”“不用问我”“直接做完”这类话（无人值守、自动验收）时**，立项按用户给出的描述自己补全 5 个必要章节，人工项按替代验证做完后直接 `workflow_update(action="confirm", check=…)`，并在最终回复里逐条列出“替用户确认了哪些项、依据是什么”。破坏性操作（delete / replace / overwrite）和发布上线不属于这个例外，仍然要用户确认。
- 删除或覆盖这类破坏性操作（`asset_manage` 的 delete / preset、`scene_manage` 的 delete、`table_write` 的 delete / replace、资源包 overwrite）：先用 `dry_run: true` 列出影响范围，用户确认后再带上 `confirm: true` 执行。
- 只改项目目录（以 `project_status` 返回的为准）；**禁止**修改山雀的引擎目录（包括引擎自带的 `modules/`；要改玩法模块就 fork 到项目里，见 aige-scripting）。
- 向用户汇报时，说清楚改了哪些文件或实体，以及怎么撤销（`editor_undo` 加上 txn 编号；`editor_undo(action="list")` 查看历史）。
- 大纲整理：`scene_edit` 的 `{ "op": "folder", "action": "create", "path": "环境/树" }` 建文件夹，`reparent`（`parent: null, folder: "环境/树", keepWorld: true`）放进去；一组物体要一起移动时用 `group`。`hidden` 只影响编辑器显示，不要用它实现游戏里的隐藏。

## 2. 错误码

| 错误码 | 含义 | 处理方式 |
|---|---|---|
| NOT_FOUND | ID、路径、项目或命令不存在 | 先用查询类工具（`scene_query`、`asset_search`、`table_query`、`scene_manage(action="list")`）确认，再重试 |
| VALIDATION_FAILED | 不符合 Schema、引用无效、参数不合法 | 按 `details`（path + reason）逐条修正后重试；整批操作不会部分生效 |
| CONFLICT | 文件被外部改过，和编辑器里未写盘的改动冲突 | 调用 `project_status` 查看，问用户保留哪一份，再 `project_resolve_conflict(keep="disk" 或 "memory")` |
| BUSY | 游戏正在运行、同类长任务正在跑、正在构建，或这个项目已有别的 Core 进程 | 运行中先 `run_stop`；长任务用 `job_status` 等它结束（或 `cancel: true`）；别的 Core 进程按 hints 里的编辑器地址打开 |
| EDITOR_UNAVAILABLE | Core 启动失败；编辑器页面没打开或没响应；独立运行窗口 / 播放器页面没连上 | 页面没打开：把 `project_open` 返回的 url 打开到预览面板或浏览器后重试（连接中断时按第 0 节第 5 条恢复）；独立运行：按 hints 打开 url 或重新 `run_start`；Core 启动失败：按 aige-debug-loop 检查后台和日志，仍无法启动时说明原因和恢复方式 |
| CONFIRM_REQUIRED | 破坏性操作缺少 `confirm: true` | 先 `dry_run` 把影响告诉用户，同意后再带 confirm |
| SCRIPT_ERROR | `run_start` 时脚本有阻止运行的错误（语法、lint error、清单错误） | 按 `details` 的“文件:行”修改，`script_check` 的 errors 为 0 后再 `run_start` |
| NOT_RUNNING | `run_input`、`run_eval`、`run_control` 需要游戏正在运行 | 先 `run_start` |
| EVAL_REJECTED | `run_eval` 的表达式用了不允许的写法（赋值、new、function 等） | 按 `details` 的 reason 改写成单个只读表达式 |
| EVAL_FAILED | `run_eval` 求值时抛出异常 | 检查实体名和组件名，或用 `run_observe` 的 `state` 查看 |
| INTERNAL | 引擎内部错误 | 最多重试 1 次；仍失败就停下，用 `report_export` 导出问题报告并告诉用户报告路径 |

长任务（`navmesh_bake` 等）返回 `job_id`：用 `job_status(job_id, wait_ms)` 等结果，状态为 running / done / failed / cancelled，failed 时看 `error`（错误码同上）。

## 3. 七个阶段

对 3D 项目，先从用户的核心操作推导一条可重复验证的流程。读 `project_status` 的 workflow.features 和 checks，按 [能力选择与验收](references/acceptance.md) 确认需要的专项检查。用户没要求的对手、死亡、寻路和随机房间不用添加。只有模板匹配时才加载对应玩法指南。2D 沿用原有流程。
| 阶段 | 产出 | 检查项（`workflow.checks`） |
|---|---|---|
| 1 立项 concept | `design/concept.md` | 文档必要章节、用户确认 |
| 2 核心玩法 core-gameplay | 可试玩的核心循环 | 脚本和运行无错误，验证操作、反馈及状态变化，用户试玩 |
| 3 配表 data | 游戏数据 | 引用完整，项目校验无错误，按需检查配表 |
| 4 关卡白盒 level | 场景或界面流程 | 验证主路径与重试，按需检查导航、程序化关卡 |
| 5 美术资源 art | 视觉呈现 | 资产无 fail，按需检查模型替换率 |
| 6 打磨 polish | 交互、体验、性能 | 对照立项目标验收，检查性能预算并请用户确认 |
| 7 发布 ship | Web 构建和链接 | 构建 0 错误、包体 ≤ 预算、链接能打开（人工） |

- 进入某个阶段时，先读 `references/stages.md` 里对应的章节，按其中的步骤和完成标准执行。
- 要做或改游戏界面时，先读 `references/ui.md`（格式、绑定、事件、验收步骤）。
- 检查项（`workflow.checks`，每项有 id、label、manual、status、detail）的 status：pass / fail / unavailable（检查器没有接入或条件不具备）/ pending（manual=true 的人工项还没确认）。人工项和 unavailable 项：先问用户，用户同意后 `workflow_update(action="confirm", check=<检查项 id>)`（用户明确说过不用确认时按第 1 节的例外处理）。
- 推进：当前阶段检查全部 pass 后 `workflow_update(action="advance")`；确实要带着未通过项推进时加 `force: true` 和 `reason`。跳过、回退、跳转用 `skip` / `back` / `goto`，都必须写 `reason`。
- 阶段状态保存在 `design/workflow.json`，换对话不会丢；每次 `workflow_update` 都可撤销。

## 4. 验证类工具

| 工具 | 用途 | 技能 |
|---|---|---|
| `sim_run` + `job_status` | 无头模拟：多个种子并行跑 Bot，统计结局比例和指标 | aige-debug-loop 第 3 节 |
| `perf_profile` | 按档位采集帧时间、Draw Call、三角形、贴图内存，对照预算给出 pass | aige-render-perf |
| `module_manage` | 已有项目用 list 查内置包，preview 预览增删和依赖，确认 conflicts 为空后带 token 应用 | aige-scripting 第 5 节 |
| `editor_command` | 列出和执行玩法模块、`scripts/editor/` 注册的编辑器命令（例如 roguelike-hades 的房间图生成预览 `roomgraph.generate`） | aige-scripting 第 6 节 |

以当前项目返回的 `workflow.checks` 为准。只有 status 为 unavailable 的项才采用替代验证，记录依据再请求确认。不得通过关闭能力来掩盖检查失败。

## 5. 还没有提供的工具和能力

当前会话里没有某个工具或模板时，**禁止**用手写项目文件或别的工具模拟它。告诉用户这一步暂时做不了，然后跳过这一步，继续做能做的部分。**以当前会话的工具列表和 `project_create` 的 template 参数为准**，有就直接用。

没有匹配模板的 3D 游戏用 `blank-3d` 起步。2D 项目按上面的 2D 指引处理。
