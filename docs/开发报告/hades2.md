# hades2 车道开发报告（类哈迪斯模板打磨到 M3）

> 分支 wp-hades2（从 wp-hades d07c6c8 分出，已合并 main 到 b94f99d）｜ 2026-12-13 ｜ 范围：docs/09 第 6、7、9 节，docs/10 M3 的“新手只通过对话改出自己的版本”“Bot 跑 100 局 ≤ 5 分钟”

## 1. 完成项

| 项 | 对应文档 | 状态 | 说明 |
|---|---|---|---|
| 数值平衡 | 09 第 9 节 | ✅ | sim_run 100 局通过率 **71%**（目标 60%～80%），超时 **0** 局；调参过程见第 3 节 |
| Bot 改进 | 09 第 9 节 | ✅ | mod-bot：躲远程弹道（垂直弹道、朝自己一侧冲开）、近战前摇径向冲出范围、视线检查选目标、steerToward 绕柱子、卡住检测与脱困、低血量拉开距离放魂弹；新增指标 rogue.hurt_by / boss_enter_hp / boss_hp_left |
| Bot 100 局用时 | 10 M3 | ✅ | 100 局 × 最长 300 秒：**15～18 秒**（8 个 Worker，约 340 倍实时），远低于 5 分钟 |
| 敌人移动接导航 | 09 第 4、6 节 | ✅ | 房间预制体的地面、墙、柱子带静态 Collider；navmesh_bake 展开预制体后烘焙（地牢 33 Tile）；mod-ai 追击用“只转向”的导航代理（Crowd 路径 + 群体避让），没有速度时 steerToward（findPath 下一个路点），再退回直线 |
| 房间预制体导航校验 | 09 第 6 节 | ✅ | project_validate 新校验器 prefab-nav（通用：根实体带 nav-required 标签的预制体单独烘焙；nav-point 标记点检查），e2e 含反例 |
| 野外分块大场景 | 09 第 7 节 | ✅ | templates/roguelike-hades.wilds.gen.mjs 全部用 MCP 生成：world_manage（4×4 × 64m = 256m）→ terrain_edit（压平玩法区域、道路刷泥路、丘陵）→ foliage_scatter（5 种约 4,300 株，清出道路和玩法区域）→ scene_edit（入口、回来点、刷怪区、地点、样条）→ navmesh_bake（277 Tile，覆盖 0.94） |
| 刷怪区和流式加载联动 | 09 第 7 节 | ✅ | SpawnArea.streamed：距离 + 所在区块已加载（新 SDK scene.chunkLoaded）才激活，区块卸载时回收 |
| 2 个入口通往房间链并能回来 | 09 第 7 节 | ✅ | CryptEntrance_A / B → 地牢 → 通关回到对应入口外（e2e 走入口 A 全程） |
| 角色贴地 | — | ✅ | CharacterMotor.followGround（向下射线），野外地形上不会穿地或悬空 |
| 对话式改造 | 10 M3 | ✅ | e2e 第 6、7 步：asset_import + table_write 换主角模型和数值、换主角颜色、加敌人行并放进遭遇、加技能行并装备；只用 MCP 工具写配表，没有改模块源码 |
| e2e | 10 M3 | ✅ | tools/e2e-hades.mjs **86 项**，连跑 3 次全部通过（第 4 节） |

## 2. 新增 / 修改的接口

| 名称 | 类型 | 说明 |
|---|---|---|
| project_validate 校验器 prefab-nav | 新校验器 | `packages/editor-core/src/world/prefab-nav-check.ts`（由 handlers/world.ts 导入注册） |
| navmesh_bake | 变更 | 预制体实例先展开（等预制体服务就绪）再收集碰撞体；navmeshStatus 的过期判断同样展开 |
| SDK navigation.addAgent 的 `steer` 选项 | 新选项 | 只转向：不写回 Transform，每步同步代理位置（core nav-api.ts、runtime world/nav.ts、sdk 类型） |
| SDK scene.chunkLoaded(pos) | 新方法（可选） | core services.ts 默认 true；runtime play-runtime.ts → WorldStreamer.loadedAt |
| 编辑器大场景数据源 | 修复 | 运行中切换到另一个大场景（传送点 / scene.load）时按正在运行的场景取地形、植被、导航（原来取编辑器打开的场景，野外区块全部加载失败） |
| mod-combat | 新函数 | segmentBlocked（线段被 solid 挡住）、steerToward（视线 / findPath 下一个路点） |
| mod-encounter | 新字段 | SpawnArea.streamed |
| mod-character | 新字段 | CharacterMotor.followGround |
| tools/hades-balance.mjs | 新工具 | 真实 MCP：从模板覆盖配表 → navmesh_bake → sim_run N 局，打印通过率、承伤来源、Boss 指标；`--no-bake`、`--keep`、`--json` |

引擎层（packages/*）改动的原因：① 导航代理和角色自己的移动系统冲突（Crowd 会每步覆盖 Transform），加 steer 选项；② 房间是预制体实例，原来烘焙看不到预制体里的碰撞体；③ 刷怪区要知道区块是否加载，SDK 没有查询入口；④ 编辑器运行中切到大场景取错场景数据（bug）。都是通用能力，没有玩法词（分层检查通过）。没有碰 run_input / run_eval / run_start。

## 3. 数值调参过程（sim_run，地牢场景直接开局，rogue Bot greedy，种子从 1 起，每局最长 300 秒）

| 轮 | 改了什么 | 局数 | 通过 | 死亡 | 超时 | 关键观察 |
|---|---|---|---|---|---|---|
| R0 基线 | （hades 车道结束时） | 40 | 0% | 90% | 10% | 死亡全部在 Boss 房（深度 6）；进 Boss 房时生命 95%；承伤 骨雨 67%、横扫 27%；Boss 剩 65% 生命；超时局是玩家低血量拉开距离放魂弹，魂弹和 Boss 都被柱子挡住（180 发魂弹只造成 32 伤害） |
| R1 | Bot：视线选目标、绕柱子、卡住脱困、弹道垂直躲避、前摇径向躲避；敌人追击接导航代理；房间预制体 Collider + 烘焙 | 100 | 62% | 38% | 0 | 超时消失；Boss 剩余生命从 65% 降到 19%；仍然是骨雨占承伤 64% |
| R2（采用） | 撕咬伤害 8 → 10、骨箭 9 → 11（前面的房间也要掉血）、骨雨每枚 10 → 8 | 100 | **71%** | 29% | **0** | 承伤 骨雨 57%、横扫 31%、撕咬 8%；每房间平均 8.7 秒；100 局 15.4 秒 |
| 参考 | R2 数值、不烘焙导航网格（敌人直线追击，Bot 直线移动） | 100 | 60% | 40% | 0 | 没烘焙也在目标区间下沿，所以导航网格是“推荐”而不是必需 |

伤害占比（R2）：魂弹 20%、斩击一段 18%、斩击终 18%、重劈 16%、斩击二段 15%、灼烧 5%。死亡层数全部是 6（Boss 房）——前面的房间对 Bot 仍然偏简单，难度集中在 Boss；如果想让死亡层数更分散，下一步可以提高深度 3 之后遭遇的敌人数量（数值归模板内容，改 encounters 表即可）。

复现：`node tools/hades-balance.mjs --runs 100`（默认项目目录 wt/projects-hades2/balance）。

## 4. 测试结果

| 测试 | 结果 |
|---|---|
| `pnpm check` | ✅ 类型检查、分层检查（14 个包）、177 个单测、Skills 校验 |
| `node tools/e2e-hades.mjs --root ../projects-hades2` | ✅ **86 项全部通过**，连跑 3 次都通过：116 秒、112 秒、109 秒 |
| e2e 里的 sim_run 100 局 | 3 次分别 17.6 / 14.8 / 15.2 秒；通过率都是 71%（同种子确定性）；超时 0；脚本错误 0 |
| 野外大场景生成 | 导航 277 Tile、2,925 多边形、可行走 61,488m²、覆盖 0.938；植被 tree 323、pine 230、bush 571、rock 118、grass 3,037 |

e2e 新增覆盖（相对 hades 车道的 71 项）：地牢 navmesh_bake（展开预制体后 ≥ 80 个碰撞体）；野外 navmesh_bake（地形三角形 + 树石阻挡，覆盖 > 0.8）；野外是 4×4 × 64m 大场景、植被 > 1,000 株；prefab-nav 校验 0 错误 + 反例（地面没有 Collider 的房间被报错）；换主角颜色生效；刷怪区 streamed；靠近刷怪区激活（区块已加载）；角色在地形上的高度；野外敌人追击；sim_run 100 局的通过率、超时、用时、脚本错误。

## 5. 未完成

| 项 | 原因 / 缺什么 |
|---|---|
| 死亡层数分散 | 目前死亡全部在 Boss 房，前面的房间对 Bot 偏简单（见第 3 节）；通过率已经在目标区间，没有继续调遭遇数量 |
| 野外里玩家被树挡住 | 植被是实例化网格，不是 solid 实体：敌人按导航绕树，玩家（mod-character 的圆-盒推出）会穿过树；要挡住玩家需要植被碰撞（引擎的植被没有碰撞体）或者模块按 foliage 数据做推出 |
| 野外的 sim_run | 无头模拟不支持 scene.load（sim 车道的已知限制），Bot 回归只跑地牢场景；野外流程由 e2e 在编辑器里覆盖 |
| 导航代理随区块增删 | 运行时一次导入整张 TileCache（256m 没有压力），world 车道的已知限制 |
| 区块卸载回收的自动化测试 | 刷怪区的 chunkLoaded 判断由 e2e 的正向流程覆盖（激活 → 走远回收）；“区块被卸载导致回收”的反向场景没有单独测（要把流式半径调到比回收距离还小） |

## 6. 已知问题

- 导航网格是派生数据（.aige/cache/nav），新建项目后要先 navmesh_bake 两个场景（模板 README 和 docs/09 12.5 节写了）；不烘焙时自动退回直线追击，通过率约 60%。
- 编辑器 MCP 会话复用常驻 Core（--idle-exit 900）：改了 packages/editor-core 后要结束旧的 Core 进程，否则 navmesh_bake 等仍跑旧代码（开发时的坑，用户不受影响）。
- 只转向的代理每步在偏差 > 0.3m 时 teleport 并重新请求目标；同屏敌人很多（> 50）时会有额外寻路开销，目前一个房间最多 6～8 个敌人。

## 7. 共享文件改动（合并时注意）

| 文件 | 改动 |
|---|---|
| packages/core/src/world/nav-api.ts | NavAgentOptions.steer |
| packages/core/src/services.ts | SceneApi.chunkLoaded?（默认实现返回 true） |
| packages/runtime/src/world/nav.ts | steer 代理：同步位置、不写回 Transform |
| packages/runtime/src/world/streamer.ts | loadedAt(x, z) |
| packages/runtime/src/play-runtime.ts | sceneApi 加 chunkLoaded（1 行；polish-engine 车道会改这个文件的 run_* 相关部分，不冲突） |
| packages/sdk/types/index.d.ts | NavAgentOptions.steer、scene.chunkLoaded |
| packages/editor-core/src/handlers/world.ts | navEntities（展开预制体）、导入 prefab-nav-check |
| packages/editor-core/src/world/prefab-nav-check.ts | 新文件 |
| packages/editor-ui/src/world-tools.tsx | 数据源按运行中场景取数据 |
| modules/mod-ai、mod-bot、mod-character、mod-combat、mod-encounter | 见第 2 节 |
| templates/roguelike-hades.gen.mjs、roguelike-hades.wilds.gen.mjs（新）、templates/roguelike-hades/** | Collider、标签、数值；scenes/wilds.scene.json 删除，换成 scenes/wilds/ 大场景 |
| tools/e2e-hades.mjs、tools/hades-balance.mjs（新） | |
| docs/04 第 6 节、docs/09 第 12.2、12.5 节 | |

## 8. 验收步骤

1. `pnpm install && pnpm build && pnpm check`。
2. `node tools/e2e-hades.mjs --root <测试目录>`，应输出“全部通过，通过 86 项”。
3. `node tools/hades-balance.mjs --runs 100`：看 win 在 60%～80%、没有 timeout、用时（参考机约 15 秒）。
4. 对话验收：新建 roguelike-hades 项目 → “烘焙两个场景的导航网格” → “用 sim_run 跑 100 局 rogue Bot，告诉我通过率和主要承伤来源” → “把主角换成橙色、生命 150，加一个远程敌人放进第一个房间，再加一个冰霜技能当右键” → 运行试玩。
5. 手测野外：Hub 绿色传送点 → 野外（有地形起伏和树）→ 沿泥路走向废墟刷怪区 → 敌人绕树追来 → 红色入口 A 进地牢 → 通关后回到入口 A 外面。