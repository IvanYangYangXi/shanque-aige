# hades 车道开发报告

> 分支 wp-hades ｜ 2026-12-13 ｜ 范围：编辑器扩展 API（docs/05 第 8 节）、十个玩法模块（docs/09 第 4 节）、模板 roguelike-hades（docs/09 第 2、5～8、10 节）、肉鸽 Bot 策略、M3 验收（docs/10）

## 1. 完成项

| 项 | 对应文档 | 状态 | 说明 |
|---|---|---|---|
| 编辑器扩展 API | 05 第 8、8.1 节 | ✅ | 新包 `packages/editor-sdk`（编辑器层）：registerInspector / Panel / Gizmo / Tool / Command / Menu / Importer；来源是模块的 `editor/` 和项目的 `scripts/editor/`；Core 构建（esbuild）、文件变化 200ms 后重新构建并广播，页面热加载；Details 里的自定义检视器、底部扩展面板、视口线框手柄、工具栏“扩展 ▾”（工具和菜单命令） |
| MCP editor_command | 07 第 11 节 | ✅ | 列出已注册的扩展 / 执行命令（共 34 个工具，本车道新增 1 个） |
| 项目引用玩法模块 | 03 第 4.1 节、04 第 13.11 节 | ✅ | project.json 的 modules（引擎模块 / 本地模块、自动带依赖）；模块源码和项目脚本打进同一个 bundle；组件进注册表（source 显示模块路径）；lint、报错定位、类型检查、热重载都覆盖模块 |
| 十个玩法模块 | 09 第 4 节、第 12.1 节 | ✅ | mod-combat、mod-status、mod-character、mod-ability、mod-ai、mod-encounter、mod-roomgraph、mod-reward、mod-meta、mod-bot（共 26 个组件、21 个系统） |
| 模块的编辑器扩展 | 09 第 4 节 | ✅ | 受击框、技能时间轴检视器、AI 状态、门的手柄（朝向箭头）、房间图预览面板（输入种子看结果，点房间定位到实例）、刷怪点工具（视口点击放置 + 命令） |
| 模板 roguelike-hades | 09 第 2、5～8、10、12.2 节 | ✅ | 1 角色、8 个玩家技能（含冲刺攻击）、6 个 Buff/Debuff、5 种普通敌人 + 1 Boss、8 个房间预制体、256m 野外区域（2 个入口）、20 个奖励、9 张配表、Hub / 地牢 / 野外 3 个场景；白盒全部用内置几何体；project_create(template=roguelike-hades) |
| 房间链按种子生成 | 09 第 6 节 | ✅ | 纯函数生成器（主路径 + 分支、类型权重、必出房间区间、Boss 在最后）；遭遇也按种子决定；编辑器预览和运行时同一个函数 |
| 野外与房间链互相切换 | 09 第 2、7 节 | ✅ | Hub → 野外（Portal）→ 入口 A/B → 地牢 → 通关后回到对应入口外的出生点；刷怪区按距离激活、走远回收 |
| 局外成长存档 | 09 第 4 节 | ✅ | 存档键 meta（save API）；一局结束结算魂晶；Hub 祭坛按 E 购买，立即生效 |
| 肉鸽 Bot 和指标 | 09 第 9 节、第 12.3 节 | ✅ | 用 sim 车道的 defineBot / metrics（已合进 main）：走位、威胁排序、冲刺躲避、低血量拉开距离放魂弹、按规则选奖励、选门；指标 rogue.*。sim_run 实跑见第 3 节 |
| e2e | 10 M3 | ✅ | `tools/e2e-hades.mjs` 71 项全部通过 |

## 2. 新增 / 修改的 MCP 工具和 RPC

| 名称 | 类型 | 说明 |
|---|---|---|
| editor_command | 新 MCP 工具 | `list` 或 `id + args` |
| project_create | 变更 | template 增加 roguelike-hades |
| editorExt.bundle / editorExt.list / editor.command | 新 Core RPC | `editor-core/src/handlers/editor-ext.ts` |
| ui.extList / ui.extCommand | 编辑器页面处理 | `editor-ui/src/extensions.tsx` |
| editorExt.built | Core 广播 | 扩展重新构建后页面热加载 |

## 3. 测试结果

| 测试 | 结果 |
|---|---|
| `pnpm check` | ✅ 类型检查（含新增的 `modules/tsconfig.json`）、分层检查（12 个包）、全部单测、Skills 校验 |
| 新增单测 | 22 个：`packages/scripting/test/modules.test.ts`（模块解析与依赖顺序、不存在的模块、同 bundle 打包和模块路径、模块里的 lint、未声明模块不能导入、编辑器扩展 bundle，6 个）；`modules/mod-roomgraph/test/graph.test.ts`（同种子同结果、起终点和必出房间、可达性、分支，3 个）；`modules/mod-reward/test/reward.test.ts`（三选一规则、可复现、属性修饰、AI 打分 3 组、Bot 选奖励，7 个） |
| `node tools/e2e-hades.mjs` | ✅ **71 项全部通过**（约 95 秒；真实 MCP stdio + Playwright 本机 Edge 无头） |
| sim_run（rogue Bot） | ✅ 能跑：`sim_run(scene=scenes/dungeon.scene.json, runs=20, duration=300, bot={ name: 'rogue' })` 用时 7.8 秒（4 个 Worker，约 380 倍实时）。基线结果：lose 18 局（90%）、timeout 2 局；平均清 2.5 个房间；伤害占比 重劈 25%、魂弹 23%、斩击一段 17%；奖励选择率等指标都有。**通过率 0%，远低于 09 第 9 节的目标区间（60%～80%）**：模板数值还没调（这正是 sim_run 的用途），见第 4 节 |

e2e 覆盖：project_create(template=roguelike-hades)；10 个模块、9 张表和第 10 节的内容数量；script_check 0 错误 0 警告；project_validate 0 错误；sdk_docs 带模块组件；编辑器扩展（5 个入口，检视器、面板、9 个手柄、工具）；房间图预览命令同种子同结果、面板画出 SVG；刷怪点命令新建 EnemySpawn 并撤销；run_start → 在 Hub 按表生成玩家 → 走进入口切到地牢场景 → 编辑器预览和运行中的房间图一致 → run_input 走位 + 攻击清场 → 奖励三选一出现 → 按 1 选奖励 → 门打开 → 走进门进入下一个房间；重新 run_start(seed 7) 房间图相同；对话式改造（导入新模型、table_write 换主角模型和数值、加敌人行、加技能行并装备）后 validate / script_check 0 错误，新数值、新模型、新敌人、新技能都生效，清场，0 报错；最小闭环（链长改成 2）：战斗 → Boss → 出口 → 回到 Hub，魂晶 0 → 102，通关记录；野外：Hub 传送点 → 野外（4 个刷怪区、2 个入口）→ 靠近刷怪区激活刷怪 → 走远回收 → 入口 A 进地牢 → 通关 → 回到入口 A 外面；页面 0 报错。

## 4. 未完成

| 项 | 原因 / 缺什么 |
|---|---|
| 数值平衡 | Bot 基线通过率 0%（第 3 节）：Bot 不会主动绕开远程敌人的弹道、敌人前摇判定偏宽；20 局里有 2 局卡住超时（追不到被障碍挡住的敌人）。要么调敌人伤害 / 玩家生命，要么加强 Bot，再用 sim_run 100 局回归到 60%～80% |
| 敌人寻路用 navigation | 房间是开阔场地，现在是直线追击 + 绕开 solid 盒子（推出）；野外大场景里敌人可能被树卡住。要接 `navigation.moveTo` 需要先给地牢和野外烘焙导航网格 |
| 野外区域用大场景 / 地形 / 植被 | 现在是普通场景（256m 白盒地面、约 80 个白盒树石、RegionVolume、Spline）。改成 world 车道的分块大场景要用 world_manage / terrain_edit / foliage_scatter 生成，时间不够；刷怪区按玩家距离激活，没有和区块流式加载联动 |
| 房间预制体的导航烘焙检查 | 09 第 6 节要求“导航网格必须能烘焙通过”，没有做成 project_validate 校验器 |
| registerImporter | 只登记，资产管线（Inbox 流水线）还不会调用扩展导入器 |
| 技能的动画 / 特效 / 音效 | 表里有 anim、vfx、sfx 列，白盒没有动画和特效资源，运行时不播放 |
| 编辑器里真实点击视口放刷怪点 | e2e 走的是同一段代码的命令入口（encounter.addSpawn），没有用 Playwright 点视口 |

## 5. 已知问题

- run_input 的 moveTo 用实体名或 ID 作目标时取的是 Transform 的本地坐标：预制体实例的子实体（例如门）会走错地方。本车道在 RunState.doors 里带了门的世界坐标绕开；引擎侧应改成世界坐标（runtime/src/inject.ts 的 posOf）。
- 手柄用定时器每秒刷新 15 次（不挂在视口的渲染循环里，避免改 viewport.ts），运行中快速移动的东西手柄会略微滞后。
- 引擎模块目录（`<引擎>/modules/`）不在 Core 的文件监听里：改引擎模块源码后要 script_check（或改任意项目脚本）才会重新构建；项目里的本地模块（./modules/…）会自动重新构建。
- e2e 是真实战斗（AI 和伤害都在跑），合并 main 后跑了 4 次，有 1 次在第二次 Boss 战里玩家倒下导致后续步骤失败（已加诊断输出：clearRoom 打印“玩家倒下了”）；之后连续 3 次全部通过。
- 场景切换后上一张场景的事件不保留（新世界），所以 run.end 之类的事件在切回 Hub 后用 run_eval 的 events() 读不到；结果看 MetaProgress。

## 6. 共享文件改动（合并时注意）

| 文件 | 改动 |
|---|---|
| packages/core/src/ecs.ts | EntityHandle 加 `parent` getter（3 行） |
| packages/sdk/types/index.d.ts | Entity.parent；tables.get / rows / require 的类型参数去掉 `extends TableRow` |
| packages/scripting/src/builder.ts | 模块解析、入口先 import 模块、esbuild 插件解析 @aige/mod-*、模块文件参与 lint 和哈希、source map 改写 |
| packages/scripting/src/lint.ts、sourcemap.ts、typecheck.ts、index.ts | lint 的 LintOptions（scope、packages）；映射接受模块路径；tsconfig.base 的 paths 加模块；导出 modules、editor-builder |
| packages/editor-core/src/server.ts | import + buildMethods 里 1 行 `...editorExtHandlers(this)` |
| packages/editor-core/src/project.ts | CoreEvent 加 `editorExt.built`（1 行） |
| packages/editor-core/src/handlers/scripts.ts | ScriptBuilder 传 engineHome；project.json、modules/ 变化也触发构建 |
| packages/editor-ui/src/App.tsx、main.tsx、panels.tsx、store.ts、package.json | 扩展菜单、底部扩展面板、Details 检视器、加载与热加载（各 1～4 行）；依赖 @aige/sdk、@aige/editor-sdk |
| packages/mcp/src/server.ts | project_create 的模板枚举和说明；1 行 registerEditorExtTools |
| tools/check-layers.mjs | ALLOW 加 editor-sdk；editor-ui 允许依赖 sdk、editor-sdk |
| package.json、vitest.config.ts | typecheck 加 `tsc -p modules/tsconfig.json`；vitest 包含 modules/*/test 并给 @aige/sdk、@aige/mod-*、@aige/editor-sdk 设别名 |

玩法词只出现在 modules/、templates/、tools/e2e-hades.mjs 和文档里；packages/ 通过分层检查。

## 7. 验收步骤

1. `pnpm install && pnpm build && pnpm check`。
2. `node tools/e2e-hades.mjs`（默认项目目录 `wt/projects-hades/`，可加 `--headed` 看过程），应输出“全部通过，通过 71 项”。
3. 手测：用 MCP 或 `aige new my-hades --template roguelike-hades` 新建项目并打开编辑器 → 运行 → WASD 走进红色入口 → 左键 / J 攻击、右键 / K 重劈、Q 魂弹、Space 冲刺 → 清场后按 1 / 2 / 3 选奖励 → 走进亮起的门 → … → 打败守墓者回到 Hub → 站在祭坛旁按 E 买成长。编辑器里：底部“房间图”标签输入种子看房间链；选中敌人看技能时间轴；工具栏“扩展 ▾ → 放刷怪点”后点地面。