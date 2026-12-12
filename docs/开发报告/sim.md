# sim 车道开发报告（无头模拟、Bot 框架、指标、性能分析、回归）

> 分支 wp-sim ｜ 2026-12-13 ｜ 范围：docs/04 第 11 节、docs/07 第 12 节（sim_run、perf_profile）、docs/10 第 2 节“无头模拟 ≥ 20 倍实时”、第 3 节“模板回归”
> 已合并 main 到 cae0855 之后（包含 wp-world、wp-render、wp-product 和第二轮交叉点），接口全部改用正式实现（JobManager、services、run.perf、runTarget）。

## 1. 完成项

| 项 | 对应文档 | 状态 | 说明 |
|---|---|---|---|
| 无头运行一局 | 04 第 11.1 节 | ✅ | `packages/sim`（只在 Node 跑）：core World + Rapier 物理 + 大场景地形高度场 + recast 导航（有缓存时）+ 区域系统 + 项目脚本（runtime 的 ScriptHost，和编辑器里运行同一套）+ Bot；不加载 three。从新入口 `@aige/runtime/logic` 导入，分层检查禁止 sim 导入 `@aige/runtime` 根入口 |
| 运行时服务 | 04 第 11.1 节 | ✅ | render 车道的 services：物理查询和角色控制器用真实 Rapier；ui.cards / ui.dialog 的选择交给 Bot.choose；scene.teleport 可用；其余用无头默认实现 |
| Worker 池 | 04 第 11.1 节 | ✅ | worker_threads，默认 min(局数, CPU−1, 8)，每个 Worker 领种子；收到参数先预热 10 秒游戏时间；取消；构建产物 `packages/cli/dist/sim-worker.mjs`，找不到时在当前线程运行（单测） |
| 确定性 | 04 第 11.1 节 | ✅ | 同种子在任意 Worker / 任意次运行结果逐字节相同（除耗时）；Bot 随机数用 `rng.fork('aige.bot')`，不扰动游戏随机序列 |
| Bot 框架 | 04 第 11.3 节 | ✅ | BotContext：hold / press / moveTo / moveAway / keepDistance / attackNearest / wander / nearest / all / choose；全部通过 `world.input.inject`（和 run_input 同一套动作层）；think 出错停用 Bot 不停游戏 |
| 内置 Bot | 04 第 11.3 节 | ✅ | aige.idle、aige.wander、aige.seek、aige.fight（攻击最近、可拉开距离、按概率闪避）|
| 项目 Bot 注册 | 04 第 11.3 节 | ✅ | SDK `defineBot`（文件顶层），进脚本清单（manifest.bots，带文件:行），重名 / aige. 前缀报清单错误；类型声明已加 |
| 指标 | 04 第 11.2 节 | ✅ | SDK `metrics.count / sum / set / observe / finish / snapshot`（引擎只有通用名字）；sim_run 的 metrics 参数从事件派生（count / sum / observe / set，by、where）；结束条件 end（event / none / gone）；debug.watch 数字值；run_eval 可读 `metrics` |
| 汇总 | 04 第 11.2 节 | ✅ | 结局次数和比例、每种结局用时分布、totals / values / watches 的 Stats（n、mean、std、min、p10、p50、p90、p99、max）、shares（细分键合计、占比、每局均值）、samples（含 10 桶直方图）、botActions、speed、setupMs、脚本错误按系统合并并映射成“文件:行” |
| sim_run | 07 第 12.1 节 | ✅ | 长任务（world 车道 JobManager，key = sim_run 防并发），job_status 取结果；action=bots；结果写 `.aige/sim/<job>.json`；hints 按结果给下一步 |
| perf_profile | 07 第 12.2 节 | ✅ | 长任务：按档位依次 run_start → run_control(tier) → 驱动（Bot / 相机路径 / 不操作）→ 预热 → 重置帧统计 → 采样 → run.perf（render 车道）→ run_stop；返回帧时间平均 / P99、Draw Call、三角形、贴图内存、超预算项、按实体 / 材质 / 贴图的归因和建议；mode=viewport / window / browser（独立运行时播放器也能跑）；结果写 `.aige/perf/<job>.json` |
| 回归 | 04 第 11.4 节、10 第 3 节 | ✅ | `tools/sim-regress.mjs`：tests/sim-regress.json + tests/sim-baseline.json，固定种子、阈值（相对 10% / 绝对 0.01，可按指标单独设）、确定性复跑、脚本错误为 0；`--templates`、`--project`、`--update`、`--selftest` |
| 压力测试 | — | ✅ | `tools/sim-bench.mjs`：60 个追击单位（两两推开）+ 40 个动态刚体 + 战斗脚本 + aige.fight，100 局 |

## 2. 新增 / 修改的 MCP 工具和 RPC

| 名称 | 类型 | 说明 |
|---|---|---|
| sim_run | 新 MCP 工具 | 07 第 12.1 节 |
| perf_profile | 新 MCP 工具 | 07 第 12.2 节 |
| job_status | 变更 | sim_run / perf_profile 完成后的 hints |
| sdk_docs(topic=sdk) | 变更 | 增加 metrics、defineBot；无头说明改为“物理查询用真实 Rapier、选择交给 Bot” |
| run_eval | 变更 | 新名字 `metrics`（当前这局的指标快照） |
| sim.run、sim.bots、perf.profile | 新 Core RPC | `editor-core/src/handlers/sim.ts`、`handlers/perf.ts` |
| ui.perfDrive、ui.perfReset | 新页面 RPC | 编辑器页面（`editor-ui/src/perf-drive.ts`）和播放器（`player/src/main.ts`）都实现，逻辑在 `@aige/sim/drive` |
| CoreServer.invoke(method, params) | 新内部方法 | Core 里组合调用 RPC（perf_profile 依次调用 run.start / run.control / run.perf / run.stop） |

SDK 新增：`metrics`、`defineBot`、类型 BotDef / BotContext / BotFilter / BotChoice / BotTarget / MetricsSnapshot（core `sim.ts`，sdk `metrics.ts`、`bot.ts`、`types/index.d.ts`）。

## 3. 给 hades 车道（肉鸽 Bot）的接口

接口全文见 docs/04 第 11.3 节（稳定接口）。要点：

1. 在模板的 `scripts/` 里 `defineBot({ name: 'RogueBot', think(bot) {…}, choose(bot, req) {…} })`；sim_run 用 `bot: { name: 'RogueBot', params }`。
2. 只能通过 input.json 的动作操作：`bot.attackNearest({ components: ['…'], range, action: 'attack' })`、`bot.press('dash')`、`bot.keepDistance(t, min, max)`、`bot.moveTo(门的实体)`。
3. 三选一卡片：模板调用 `ui.cards(...)` 时，无头模拟里会调用 Bot 的 `choose(bot, { kind: 'cards', title, options })`，返回序号；选择结果在下一个固定步可读。
4. 指标约定：通关 / 死亡用 `metrics.finish('win' | 'lose')`；承受伤害 `metrics.sum('combat.damage_taken', x)`；能力使用 `metrics.count('ability.use', 1, id)`；伤害占比 `metrics.sum('combat.damage_dealt', x, 来源 id)`。名字只是建议，引擎不认识它们。
5. 回归：模板里放 `tests/sim-regress.json`，用 `node tools/sim-regress.mjs --templates --update` 生成 `tests/sim-baseline.json` 一起提交。
6. 无头里不支持 `scene.load` 切换场景（记警告后忽略）：一局内的多个关卡请在同一场景里用 teleport / spawn 切换，或者在报告里提出来由我扩展。

## 4. 测试结果

| 测试 | 结果 |
|---|---|
| `pnpm check` | ✅ 类型检查、分层检查（13 个包）、全部 vitest（新增 packages/sim/test/sim.test.ts 11 个：大场景地形高度场、清单收集 defineBot、seek Bot 拿完全部收集物并 finish、确定性、项目 Bot 与动作计数、结束条件与超时、脚本报错合并和映射、多局汇总、UI 选择交给 Bot + Rapier 射线、run_eval 读 metrics、统计函数）、Skills 校验 |
| `node tools/e2e-sim.mjs` | ✅ **58 项全部通过**（真实 MCP stdio + Playwright 本机 Edge 无头） |
| 其他车道 e2e（合并后回归共享改动） | `e2e-scripts` 58 项、`e2e-render` 86 项全部通过 |
| `node tools/sim-regress.mjs --selftest` | ✅ 建基线 → 原样重跑 2 个用例通过 → 移动速度乘 0.8 后 2 个用例都报警（seek：通关时间 6.68→8.34 秒、拾取时间均值 3.10→3.86；greedy：通关时间 8.47→10.58 秒） |
| `node tools/sim-bench.mjs` | 60 单位 + 40 动态刚体，100 局，8 个 Worker：2.3 秒，整体吞吐 526 倍实时，单局倍速 P10 82 / P50 151 / 最低 55 |

e2e-sim 关键数字（参考机，8 个 Worker）：

| 项 | 结果 |
|---|---|
| sim_run 100 局（aige.seek，收集 8 个物品） | 总耗时约 1.1 秒；100/100 win；通关时间均值 6.98 秒、P50 7.13、P90 8.70；每局拾取 8 个，big/small 占比 0.645/0.355 |
| 倍速 | 单局最低 159、中位 421 倍实时（目标 ≥ 20）；整体吞吐 636 倍实时；每局准备 P50 0.8ms |
| 确定性 | 同批两个种子 7 完全相同；另一次 sim_run（单 Worker）种子 7 仍完全相同；种子 8 不同 |
| Bot 走动作层 | Greedy 按 dash 88 次 = 游戏脚本统计到的 dash 次数 |
| 大场景 | world_manage 新建 2×2 区块（地面 3m）→ 放带刚体的箱子 → sim_run：箱子落在地形上 y = 3.501 |
| 错误路径 | idle → 3 局 timeout + hints；Bot 不存在 / 指标缺 field → VALIDATION_FAILED；脚本运行时错误 → scripts/game.ts:34（Pickup，4 局）；lint 错误 → SCRIPT_ERROR；并发 → BUSY；取消 → cancelled |
| perf_profile WebGPU（Greedy 驱动） | T0 56.7 fps / P99 18.6ms / DC 7 / 198 三角形；T1 56.8 fps / 18.4ms / DC 21 / 302；T3 56.7 fps / 18.5ms / DC 29 / 698；全部在预算内；三档共 12.8 秒；归因第一名 Player；提示“T0/T1 以 WebGL2 为准” |
| perf_profile WebGL2（aige.wander 驱动） | T0 57.2 fps / P99 18.6ms / DC 6；T1 56.6 fps / 18.5ms / DC 21 |
| perf_profile 相机路径（T3） | P99 18.2ms |
| perf_profile mode=browser（独立运行时播放器，T3） | 49.4 fps，DC 29；页面 0 报错 |

M3 的“Bot 跑 100 局 ≤ 5 分钟”：按压力测试的吞吐，100 局 × 120 秒（12000 游戏秒）约 23 秒；hades 模板的脚本开销比压力测试大几倍也在预算内。

## 5. 未完成

| 项 | 原因 / 缺什么 |
|---|---|
| 无头里切换场景（scene.load） | 需要 Core 把多个场景都发给 Worker 并在 Worker 里重建世界；现在记警告后忽略 |
| perf_profile 的 window 模式 | 代码路径和 browser 相同（run_start mode=window 由 product 车道实现），只测了 browser；window 需要桌面版环境 |
| T0/T1 真机测量 | 只在参考机上跑（强制档位 + WebGL2），属于 PoC-3 |
| 指标的跨批次对比 | sim-regress 做了基线比较；sim_run 本身没有“和上一次比较”的参数，agent 需要自己读两份报告 |

## 6. 已知问题

- perf_profile 在刚打开的播放器页面里第一个档位的 P99 偏高（实测 199ms）：着色器首次编译落在采样窗口里。预热默认 1.5 秒，e2e 为了快只用了 0.5 秒；正式使用建议 warmup ≥ 1.5。
- 无头 Edge 帧率被垂直同步限制在约 57 fps，参考机上各档位帧时间差别不明显，主要看 Draw Call、三角形和超预算项。
- sim_run 的 Worker 预热用 10 秒游戏时间（种子 0x5eed），局数很少时（1～3 局）预热占总耗时的比例较大（约 30ms）。
- 首次运行的自动档位检测原来会在 1.5 秒后覆盖 run_control / perf_profile 强制的档位，已在 `runtime/src/play-runtime.ts` 修复（只记录检测结果，保持手动档位）。

## 7. 共享文件改动（合并时注意）

| 文件 | 改动 |
|---|---|
| packages/core/src/index.ts | 加一行 `export * from './sim'` |
| packages/sdk/src/index.ts | 加 3 行（metrics、defineBot、类型） |
| packages/sdk/src/host.ts | DefinitionCollector 加可选的 `bot` |
| packages/sdk/types/index.d.ts | 加 metrics、Bot 类型和 defineBot 声明 |
| packages/scripting/src/manifest.ts | 收集 defineBot（manifest.bots，重名检查） |
| packages/scripting/src/evalcheck.ts、runtime/src/evaluate.ts | run_eval 新名字 metrics |
| packages/runtime/src/scripts.ts | executeBundle 收集 bots，ScriptHost.bots |
| packages/runtime/src/logic.ts（新）、runtime/package.json | 新导出入口 `@aige/runtime/logic` |
| packages/runtime/src/play-runtime.ts | runBench：已手动设置档位时不覆盖 |
| packages/runtime/src/world/streamer.ts | heightfieldDesc 移到新文件 `world/heightfield.ts`（纯逻辑），streamer 里 re-export，行为不变 |
| packages/editor-core/src/server.ts | import 2 行；`invoke()` 方法；buildMethods 末尾 `...simHandlers(this), ...perfHandlers(this)` |
| packages/editor-core、editor-ui、player 的 package.json，pnpm-lock.yaml | 依赖 @aige/sim |
| packages/editor-ui/src/main.tsx | 注册 ui.perfDrive / ui.perfReset（2 行） |
| packages/player/src/main.ts | import 1 行 + ui.perfDrive / ui.perfReset |
| packages/mcp/src/server.ts | import 1 行 + 注册 2 行 |
| packages/mcp/src/tools/jobs.ts | sim_run / perf_profile 完成后的 hints |
| packages/mcp/src/tools/scripts.ts | SDK_DOC 加“指标和 Bot”一节 |
| tools/build.mjs | 新构建入口 sim-worker.mjs |
| tools/check-layers.mjs | 新包 sim（core、runtime、sdk、tables；禁止 three、react、@aige/runtime 根入口）；editor-core / editor-ui / player 允许依赖 sim（editor-ui 和 player 禁止导入 @aige/sim 根入口，只能用 /drive、/bot、/strategies） |
| docs/04、docs/07 | 04 第 4 节 API 范围一句、第 11 节全部重写；07 第 12 节（新） |

## 8. 验收步骤

1. `pnpm install && pnpm build && pnpm check`。
2. `node tools/e2e-sim.mjs`（默认项目目录 `wt/projects-sim/`；加 `--no-perf` 只测无头部分；`--runs 100` 默认），应输出“全部通过，通过 58 项”。
3. `node tools/sim-regress.mjs --selftest`，应输出“✓ 自测 … 改数值后报警 2 个用例”。
4. `node tools/sim-bench.mjs`，看吞吐（参考机约 500 倍实时）。
5. 对话验收：在一个有收集玩法的项目里说“用 sim_run 跑 100 局，告诉我平均通关时间和每种物品的占比”，agent 应调用 sim_run（bot=aige.seek）→ job_status → 回答 outcomes.win.duration 和 shares；再说“对 T0、T1、T3 做一次性能分析”，agent 应打开编辑器后调用 perf_profile 并报告超预算项。