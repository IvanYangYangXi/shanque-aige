# td 车道开发报告（塔防模板，docs/10 M5）

> 分支 wp-td ｜ 2026-12-13 ｜ 规格：docs/09 第 11 节（已改成“已实现”，实现说明在 11.1～11.5）、docs/10 M5

## 1. 完成项

| 项 | 对应文档 | 状态 | 说明 |
|---|---|---|---|
| mod-economy | 09 §11.1 | ✅ | Wallet；balance / canAfford / spend / earn；reward.gold（mod-encounter 的掉落）和 economy.earn 入账、被动收入；指标 economy.* |
| mod-build | 09 §11.1 | ✅ | 放置网格 BuildGrid（layout 字符：可建造 / 路径 / 空地 / 障碍 / 出怪点 / 终点）、建造光标 Builder（建造 / 升级 / 出售、预览方块、射程圈）、Building、PathAgent（网格流场寻路，塔挡路后自动换路）；建造前的阻挡检查（blocks-path） |
| mod-turret | 09 §11.1 | ✅ | 索敌 nearest / first / strongest / weakest；射速、射程；弹道（带提前量、穿透）/ 即时命中（溅射）；命中附加状态；升级按表覆盖数值；指标 turret.damage / turret.shots |
| 编辑器扩展 | 09 §11.1 | ✅ | 放置网格可视化（格子着色 + 敌人路线）、视口工具“刷格子”、命令 build.setCell / build.gridInfo；射程显示（编辑时选中塔、运行中全部塔 + 目标线） |
| 复用模块 | 09 §11 | ✅ | mod-ai（AI 状态和出招决策）、mod-combat（伤害、投射物、基地生命）、mod-status（减速、冻结、灼烧）、mod-encounter（spawnEnemy、击杀掉落）、mod-bot（threats）、mod-character（移动）；**源码和公开 API 零修改** |
| 模板 tower-defense | 09 §11.2 | ✅ | 1 张地图（20×12 格、路线 37 格）、4 种塔（单体、范围、减速、穿透）、6 种敌人（含 Boss）、10 波；配表 turrets、upgrades、enemies、waves、economy（+ status_effects）；HUD（金币、生命、波次、建造栏、光标提示）；白盒；无网络依赖 |
| project_create(template=tower-defense) | 07 | ✅ | 模板列表改成扫描引擎 templates/（见第 2 节） |
| 塔防 Bot | 09 §11.3 | ✅ | defineBot('td')：按顺序建塔、按覆盖选位置、塔够了以后交替升级、Boss 逼近时建在终点附近；sim_run 100 局结果见第 3 节 |
| 模板回归 | 04 §11.4 | ✅ | templates/tower-defense/tests/sim-regress.json + sim-baseline.json；`node tools/sim-regress.mjs --templates` 通过（确定性通过） |
| API 零修改检查 | 09 §11.4 | ✅ | tools/check-module-api.mjs（源码 diff + 基线 / 当前分别生成 .d.ts 逐文件比较 + 导出清单） |

## 2. 新增 / 修改的 MCP 工具

| 工具 | 变化 |
|---|---|
| project_create | template 的可选值改为**启动时扫描引擎 templates/ 下带 project.json 的目录**（blank-3d 排第一），说明文字取各模板 README 的第一段。原因：模板名 tower-defense 里的 tower 是玩法词，不能写进 packages/ 的代码（分层检查会拦）；以后加模板也不用改 MCP 代码。当前 3 个：blank-3d、roguelike-hades、tower-defense |

没有新增工具；编辑器命令 build.setCell / build.gridInfo 通过已有的 editor_command 调用。

## 3. 测试结果

| 测试 | 结果 |
|---|---|
| `pnpm check` | ✅ 类型检查（含 modules/tsconfig.json）、分层检查（14 个包）、vitest 30 个文件 187 个用例、Skills 校验 |
| 新增单测 | 10 个：`modules/mod-build/test/grid.test.ts`（布局解析、坐标换算、流场与路线、建造检查四种拒绝原因、空地绕路、改格子，6 个）；`modules/mod-turret/test/targeting.test.ts`（四种策略、平局确定性、升级覆盖、弹道提前量，4 个） |
| `node tools/e2e-td.mjs` | ✅ **50 项全部通过**（约 50 秒；真实 MCP stdio + Playwright 本机 Edge 无头） |
| `node tools/check-module-api.mjs` | ✅ 8 个复用模块源码与基线相同、声明文件逐文件相同（mod-ai 3 个导出、mod-combat 13 个 + 再导出 math、mod-status 12、mod-encounter 11、mod-bot 4、mod-character 9、mod-ability 8、mod-reward 7） |
| `node tools/sim-regress.mjs --templates` | ✅ td-bot 8 局，吞吐 284 倍实时，阈值内，确定性通过 |
| sim_run 100 局（td Bot，seed 1～100，duration 1200） | 用时 115 秒；**胜 66%、负 34%**、超时 0；脚本错误 0；单局倍速 43 倍 |

sim_run 100 局的波次分布（td.final_wave，结束时所在的波次）：

| 结束波次 | 4 | 6 | 8 | 9 | 10（其中胜利 66） |
|---|---|---|---|---|---|
| 局数 | 4 | 3 | 4 | 13 | 76 |

其他指标（每局均值）：建塔 箭塔 3.75、炮塔 2.83、冰塔 2.5、弩车 1.93；升级 8.0 次；伤害占比 弩车 64%、箭塔 23%、炮塔 11%、冰塔 2%；收入 击杀 901 + 清波 338；漏怪最多的是步兵（10.2 个 / 局，集中在第 10 波）和巨像（失败局里基本都是 Boss 漏过去）。

e2e 覆盖：project_create(template=tower-defense) 及 schema 里有这个模板；模块（新增 3 + 复用 5）；6 张配表和内容数量（4 塔分别是单体 / 范围 / 减速 / 穿透、6 敌含 1 Boss、10 波）；script_check 0 错误 0 警告；project_validate 0 错误；组件和系统进注册表；项目 Bot td；编辑器扩展（手柄 build.grid、turret.range，工具刷格子，build.gridInfo 路线 37 格，build.setCell + editor_undo）；run_start(timeScale 4) → 开局金币 220、生命 20 → 路径格建造被拒绝不扣钱 → run_input 移动光标建箭塔和冰塔、扣钱 → 同格重复建造被拒绝 → nextWave 提前开波 → 第 1 波打完 → run_eval 校验“击杀 + 漏怪 = 8”“生命 = 20 − 漏怪”“金币 = 建塔后 + 提前开波奖励 + 击杀 × 5 + 清波 20”“金币 = 220 − 花费 + 收入” → 升级箭塔扣 40 → HUD 页面文字 → 0 报错；sim_run 20 局（胜 80%，波次均值 9.5，0 脚本错误）；table_write 箭塔伤害 8 → 20、加新敌人“斥候”并放进第 1 波 → validate / script_check 0 错误 → 运行中出现斥候、塔伤害 20、第 1 波打完、0 报错；API 零修改检查；页面 0 报错。

## 4. 未完成

| 项 | 原因 / 缺什么 |
|---|---|
| 用引擎 navigation（recast）做路线 | 有意不用：网格流场更适合逐格建造的阻挡检查，也不需要 navmesh_bake 缓存（决定写在 09 §11.1）。如果以后做“非网格地图”的塔防，PathAgent 可以加一个 navigation 模式 |
| 鼠标点地面建造、点建造栏按钮建造 | 运行时没有“鼠标指向的世界坐标”接口；现在用 WASD 移动建造光标 + 数字键。ui.actionBar 的 onUse 没接 |
| 对空塔 / 飞行敌人 | 任务允许“对空 / 穿透任选”，做了穿透（弩车） |
| 塔的模型、攻击动画、特效 | 白盒；即时命中的弹道线用 debug.line（只在编辑器运行时可见，独立播放器里看不到命中线，只有伤害闪白） |
| 数值打磨 | Bot 胜率 66% 在合理区间，但第 1 波对新手偏难（只建 2 座塔时 8 个步兵漏 7 个，e2e 里能看到），后面几波和 Boss 的强度没有人工试玩确认 |
| WorkBuddy 对话验收、Skills | 规则不改 skills/；aige-guide 需要加“project_create(template=tower-defense)”和塔防的改表示例（见第 7 节） |

## 5. 已知问题

- mod-encounter 的 Encounter.Drops 在击杀晚于它的系统里发生时拿不到金币（下一帧实体已被移除）。没改 mod-encounter，mod-turret 用系统顺序（before Encounter.Drops）避开；其他新模块如果也在 Drops 之后杀敌会遇到同样的问题（09 §11.5）。
- 场景文件里模块组件的字段必须写全（World.fromScene 不补默认值），否则例如 ControlIntent.move 是 undefined、Character.Move 报错停用。模板生成器已写全；用 scene_edit 新建的实体不受影响。
- 塔防项目会同时注册 mod-bot 的 rogue Bot 和 Rogue.Metrics（mod-bot 依赖 mod-reward），sim 汇总里有 rogue.damage 指标，无害。
- 建造光标是 tag=player 的实体；mod-reward 的 Reward.Offer 会给它加一个 RewardState（不用）。
- 敌人之间没有分离，同一组敌人会叠在路线上（白盒看起来像一个）。

## 6. 共享文件改动（合并时注意）

| 文件 | 改动 |
|---|---|
| packages/mcp/src/server.ts | import 加 readdirSync / readFileSync；project_create 前 1 行 `const TEMPLATES = listTemplates(o.engineHome)`，description 和 template 枚举改用它；文件末尾新增 listTemplates 函数 |
| modules/tsconfig.json | paths 加 @aige/mod-economy、@aige/mod-build、@aige/mod-turret |
| docs/09 | 第 11 节重写为实现说明（11.1～11.5） |
| docs/07 | project_create 模板列表的说明（第 404 行附近加一段） |

新增：modules/mod-build、mod-economy、mod-turret；templates/tower-defense、templates/tower-defense.gen.mjs；tools/e2e-td.mjs、tools/check-module-api.mjs。玩法词只出现在 modules/、templates/、tools/e2e-td.mjs 和文档里。

## 7. Skills 需要怎么改（总控合并时）

- aige-guide：新建项目时模板可选 tower-defense（“做一个塔防”）；塔防的核心闭环 = 改 turrets / enemies / waves / economy 表 → run_start → run_input（move 光标、build1～4、nextWave）→ run_eval（`get('Game','Wallet').gold`、`get('Base','Health').current`、`get('Game','TdGame')`）→ sim_run(bot.name="td") 看胜率和 td.final_wave 分布。
- 加新敌人：enemies 加一行（mod-encounter 的列 + leak），再在 waves 某一波的 groups 里引用；加新塔：turrets 加一行 + Builder.slots 加 id（建造栏和 input.json 的 build5…）。

## 8. 验收步骤

1. `pnpm install && pnpm build && pnpm check`。
2. `node tools/e2e-td.mjs`（默认项目目录 `wt/projects-td/`，`--sim-runs 100` 跑 100 局，`--headed` 看过程），应输出“全部通过，通过 50 项”；项目里 `.aige/e2e-td-play.png` 是运行中的编辑器截图，`.aige/e2e-td-sim.json` 是模拟汇总，`.aige/module-api.json` 是复用模块导出清单。
3. `node tools/check-module-api.mjs` → “复用模块公开 API 零修改（8 个模块）”。
4. 手测：`aige new my-td --template tower-defense`（或 MCP project_create）打开编辑器 → 选中 Map 看网格和路线（“扩展 ▾ → 刷格子”点格子改类型，Ctrl+Z 撤销）→ ▶ 运行 → WASD 移动白色光标，1～4 建塔、U 升级、X 出售、N 提前开波 → 打完 10 波胜利或生命归零失败。

## 9. 提交

见 `git log wp-td`：c1089c6（模块、模板、e2e、API 检查）、cc024c6（HUD、e2e 补充、回归基线、文档），以及本报告所在的提交。

## 10. 合并后的修补（final 车道，2026-12-13）

| 项 | 处理 | 结果 |
|---|---|---|
| 鼠标点地面建造（第 4 节“未完成”） | 引擎新增 input.pointer / pointerRay / pointerGround（04 §13.2.6），run_input 支持 pointer（07 §8.2）；mod-build 的 Builder 加 pointer、selected：鼠标指着格子时光标跟着走，place（Mouse0）在空格上建造选中的塔、在塔上升级；HUD 建造栏的 onUse 接上 selectSlot（点按钮选塔）。键盘方式保留 | e2e-td：run_input 指向 (7,6) 点左键建出炮塔、点箭塔是升级、点建造栏第 2 格选中炮塔、真实鼠标在视口里移动光标跟着走 |
| 场景文件里模块组件字段必须写全（第 5 节） | 加载场景时按 Schema 补默认值（Core、编辑器页面、运行时、无头模拟、scene_edit），04 §13.2.1 | 模板场景的 Builder 只写 slots、component，ControlIntent 只写 driver；e2e-td 检查 Core 和运行时都补齐 |
| mod-encounter 掉落时序（第 5 节、09 §11.5） | mod-encounter 里修（掉落金币缓存），公开 API 不变；去掉 Turret.Fire before Encounter.Drops 的绕法 | 单测 modules/mod-encounter/test/drops.test.ts；`check-module-api --base 7b039fc --fixes mod-encounter` 通过（声明文件逐文件相同） |
| 第 1 波对新手偏难（第 4 节） | waves 的 w01：8 个步兵、间隔 1.2 秒 → 6 个、间隔 4 秒；第 1 波变简单后 Bot 胜率升到 83%，骑士 hp 750 → 800 拉回 | 见下表 |

数值（`node tools/td-balance.mjs`，真实 MCP sim_run；新手局 = newbie Bot 只建箭塔 (4,3) + 冰塔 (6,4)，和 e2e-td 的位置相同，提前开第 1 波）：

| 配置 | 新手 2 座塔第 1 波漏怪（10 局均值） | td Bot 100 局胜率 | 结束波次 p50 |
|---|---|---|---|
| 原来（w01 8×1.2 秒，骑士 750） | 7（击杀 1） | 66% | 10 |
| w01 6×4 秒，骑士 750 | 0 | 83% | 10 |
| w01 6×4 秒，骑士 850 | 0 | 55% | 10 |
| w01 6×4 秒，骑士 820 | 0 | 69% | 10 |
| **采用：w01 6×4 秒，骑士 800** | **0（击杀 6）** | **72%**（负 28%，超时 0，脚本错误 0，112 秒） | 10（p10 9） |

其他试过的第 1 波：6×3 秒漏 1.7、6×3.5 秒漏 1、5×3.5 秒漏 0.2。巨像血量 12000 → 14000 对胜率没有影响（Boss 几乎每局都漏过去，胜负取决于漏 Boss 前剩的生命）。新增按波次的指标 td.wave_leaked / td.wave_kills（by w1～w10）给数值平衡用。

e2e-td 现在 **57 项**（原 50 项 + 补默认值 2 项 + 新手守住第 1 波 1 项 + 鼠标 4 项），第 1 波敌人数从 waves 表读。
