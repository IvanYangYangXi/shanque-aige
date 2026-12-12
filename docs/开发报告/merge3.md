# 开发报告：merge3（第三轮合并：hades、demo）

> 2026-12-13 ｜ main 0e3651d → 合并 wp-hades（d07c6c8）、wp-demo（9606ecb）｜ 不 push

## 1. 结论

两条车道都已合进 main，功能全部保留；pnpm install / build / check 每次合并后都通过；14 个回归脚本（e2e-m1 分两段）**连续两轮全部通过，没有出现偶发失败**。合并本身没有引出需要修的问题，所以没有额外的修复提交。

| 提交 | 内容 |
|---|---|
| 01b7a1a | 合并 wp-hades：@aige/editor-sdk、modules/mod-* 十个玩法模块、templates/roguelike-hades、editor_command。无冲突（wp-hades 已先合过 main e4e18f4，新增的只有 skills 车道的改动，和它不重叠） |
| 3e5d2c8 | 合并 wp-demo：examples/third-person-demo、tools/e2e-thirdperson.mjs、physics.jump、camera.yaw、table_write 竞态修复、tables 类型约束放宽 |

## 2. 冲突与处理

| 文件 | 双方意图 | 处理 |
|---|---|---|
| packages/sdk/types/index.d.ts（tables.get / require / rows） | 两边修的是同一个问题：用 interface 声明行类型时 `T extends TableRow` 报 TS2344。hades 去掉约束（`T = TableRow`），demo 改成 `T extends object` | 取 hades 的写法（不加约束）。它比 `extends object` 更宽，两边的脚本、模块和 demo 示例都能通过；packages/sdk/src/tables.ts 的实现保留 demo 的 `extends object`（只是实现签名，不影响脚本看到的类型） |

其余共享文件（core/services.ts、runtime/physics.ts、camera-rig.ts、editor-core/tables.ts、mcp/tools/scripts.ts、docs/03、04、07）自动合并。demo 报告提醒的“其他车道自己实现 PhysicsApi / CameraApi 的对象字面量会缺成员”：合并后类型检查通过，packages/sim 用的是 headlessServices()，modules/ 没有自己实现这两个接口。pnpm-lock.yaml 只有 hades 一边改动（加 @aige/editor-sdk、editor-ui 依赖 @aige/sdk），pnpm install 后无变化。

## 3. 检查

| 检查 | 结果 |
|---|---|
| pnpm check（合并 hades 后） | 通过：TS7 类型检查（含 modules/tsconfig.json）、分层检查、vitest 28 个文件 174 个用例、Skills 校验、check-skills-tools |
| pnpm check（合并 demo 后） | 通过：vitest 28 个文件 **177 个用例**；check-skills-tools 覆盖 MCP 38 个工具 |
| check-skills-tools 警告（不阻断） | skills 里“还没有提供”的表仍登记 sim_run、perf_profile、editor_command，但 MCP 已提供。skills/ 由总控更新，本轮没改 |

## 4. 全量回归

测试项目放在 `wt/projects-merge3/`；Edge 用 Playwright（msedge，WebGPU）。编排脚本 `wt/merge3-run.mjs`（仓库外），日志在 `wt/merge3-logs/`。用时是单个脚本的墙钟时间（含建项目、起 Core、开浏览器）。两轮间隔约 10 分钟，代码相同。

| 测试 | 项数 | 第 1 轮 | 第 2 轮 | 用时（秒，两轮） |
|---|---|---|---|---|
| e2e-m1 setup | 11 | 11 ✓ | 11 ✓ | 4.3 / 4.4 |
| e2e-m1 play（Playwright 打开编辑器页面） | 7 | 7 ✓ | 7 ✓ | 5.7 / 5.7 |
| e2e-scripts | 58 | 58 ✓ | 58 ✓ | 12.1 / 12.2 |
| e2e-tables | 42 | 42 ✓ | 42 ✓ | 13.9 / 13.9 |
| e2e-assets-pipeline | 34 | 34 ✓ | 34 ✓ | 20.3 / 20.0 |
| e2e-cross | 22 | 22 ✓ | 22 ✓ | 7.0 / 6.9 |
| e2e-cross2 | 42 | 42 ✓ | 42 ✓ | 18.1 / 18.2 |
| e2e-world | 29 | 29 ✓ | 29 ✓ | 18.7 / 18.5 |
| e2e-render | 86 | 86 ✓ | 86 ✓ | 33.4 / 33.4 |
| e2e-product（含 mode=window 独立窗口） | 39 | 39 ✓ | 39 ✓ | 24.1 / 23.6 |
| e2e-sim | 58 | 58 ✓ | 58 ✓ | 40.3 / 39.9 |
| e2e-hades | 71 | 71 ✓ | 71 ✓ | 89.1 / 89.3 |
| e2e-thirdperson | 43 | 43 ✓ | 43 ✓ | 8.9 / 9.2 |
| e2e-skills | 69 | 69 ✓ | 69 ✓ | 3.7 / 3.8 |
| sim-regress --selftest | 3 步 | 通过 | 通过 | 15.4 / 16.7 |
| **合计** | **611 项 + selftest** | **全部通过** | **全部通过** | 约 6 分钟 / 轮 |

sim-regress 自测：建基线（seek、greedy 各 30 局）→ 原样重跑两个用例都在阈值内、确定性通过 → 移动速度乘 0.8 后两个用例都报警（seek 通关时间 6.68→8.34 秒、拾取时间 3.10→3.86；greedy 通关时间 8.47→10.58 秒），日志里这几行 ✕ 是预期的报警，脚本结论“回归通过”、退出码 0。

**偶发率**：2 轮 × 15 个脚本 = 30 次运行，0 次失败（0 / 30）。前几轮合并记录过的偶发问题本轮没有复现。

回归结束后只结束了命令行里带 `projects-merge3` 的 Core 进程（e2e 启动的 Core 带 `--idle-exit 900`，不手动结束也会在 15 分钟空闲后退出）；其他车道的 Core 没动。

## 5. 遗留问题

| 项 | 说明 |
|---|---|
| skills 过时 | check-skills-tools 的 3 条警告（见第 3 节）；demo 报告第 4 节第 7 条（aige-guide 的 M2 字样、aige-scripting 补 physics.jump / camera.yaw / 第三人称移动公式）。skills/ 由总控更新 |
| demo 报告第 4 节第 1、2、4、5、6 条 | run_input 并行动作、moveTo 相机空间、run_eval 读相机、run_start 暂停启动、游戏 UI 避开工具栏：未在合并时处理，留给 polish-engine |
| docs/10、docs/README | 按约定本轮不改，由总控统一更新 |
