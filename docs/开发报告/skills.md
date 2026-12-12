# skills 车道开发报告（Skills 全量更新 + MCP 工具说明一致性）

> 分支 wp-skills（从 main 0bcf22f 分出）｜ 2026-12-13 ｜ 范围：skills/ 五个技能、docs/08、docs/13、MCP instructions 和工具描述、sdk_docs 内容

## 1. 完成项

| 项 | 对应文档 | 状态 | 说明 |
|---|---|---|---|
| 盘点 MCP 工具 | 07、08 第 7 节 | ✅ | 真实 stdio listTools：main 35 个工具（名称、描述、inputSchema 全部核对）；读了 wp-sim（sim_run、perf_profile、job_status hints、SDK metrics / defineBot）和 wp-hades（editor_command、roguelike-hades 模板、project.json modules、@aige/editor-sdk）的分支源码和文档 |
| aige-guide | 08 第 3～5 节 | ✅ | 保留 mcp-install 引导；文件和工具分工表（scene_manage、table_*、预制体、大场景、workflow_update、project_build、report_export）；错误码表 11 个（含 SCRIPT_ERROR、NOT_RUNNING、EVAL_REJECTED、EVAL_FAILED、INTERNAL）；七阶段表 + workflow_update 用法和检查项状态；第 4 节“还没有提供的工具”只剩 sim_run、perf_profile、editor_command、模板 roguelike-hades（都写了替代办法）和 4 个没有检查器的工作流检查项 |
| aige-guide/references/stages.md | workflow-stages.json | ✅ | 每阶段步骤全部用真实工具；完成标准按检查项 id 列表（20 个检查项全部覆盖，e2e 自动核对），写明自动 / 人工 / unavailable 和替代验证办法 |
| aige-scripting | 04 第 13 节、scripts.md 第 7 节 | ✅ | 第 7 节 6 条建议全部落实；lint 规则表（10 条）；SDK 全量（组件系统、world、time/rng/input/events/debug、tables/evalCurve、audio/ui/save/physics/scene/animation/camera/perf、navigation/regions、metrics/defineBot 标注 sim 合并后可用）；玩法模块 modules 用法和 fork 规则；编辑器扩展；热重载规则和迁移表 |
| aige-debug-loop | 04 第 13 节、07 第 8、10、12 节 | ✅ | run_start(mode/seed) → run_observe(scriptErrors、logsSince、watches、frameTime) → run_input（5 种 step、realtime、stalled、newErrors）→ run_eval（可用名字和限制）→ 截图 → 修复；最多 3 轮的规则保留；run_control 暂停单步可视化；sim_run + job_status（bots、runs、metrics、end、summary 字段）；常见情况表 7 行 |
| aige-assets | 06 第 3、4、6、8 节 | ✅ | 生成入库、source 必填；7 个预设 + 前缀 + 目录 + 规范化 + 默认规则；规范检查 code 表和修法；KTX2 / 优化 glb / LOD 产物及未提供项；asset_update_meta 的 import.* 字段；asset_manage 13 个动作（含 pack_export / pack_import 冲突策略、unused 清理） |
| aige-render-perf + tiers.md | 04 第 7.1、7.2 节 | ✅ | tiers.md 改为 v0.2 并以实现为准：阴影半径 60/90/120m、T3 抗锯齿实为 SMAA（TAA 未实现）、接触阴影/SSR/体积雾未实现、自动检测和降档规则、小物件标签、材质 tiers 覆盖格式、每帧预算；删除“写进 settings/rendering.json 对应档位配置”（运行时不读这个文件的档位配置），超标处理顺序改为真实可用的手段（import.lod、植被 density / cullDistance、texture.maxSize、材质 tiers）；perf_profile 参数、驱动、warmup 注意事项 |
| 版本 | 13 第 4 节 | ✅ | `aige-skills.mjs bump minor` → 0.5.0，verify 通过；**没有 install** |
| MCP 说明修正 | 07 | ✅ | server instructions 补全分工（project_status + hints.next、workflow_update、scene_manage、table_*、dry_run/confirm、run_control、job_status、project_build）；run_stop / run_control 描述覆盖独立运行时；run_observe 描述写出 scriptErrors / watches / frameTime / build；sdk_docs 描述列出全部 API 模块 |
| sdk_docs 完整性 | 04 第 4 节 | ✅ | topic=sdk 缺配表 API → 新增“配表”一节（tables.get/require/rows/has/names/version/onChange、evalCurve，热更新注意事项），debug.info；topic=materials 缺 `tiers` 字段 → 新增一行，默认降级规则从 TIER_MATERIAL_RULES 生成；components、scene_edit 检查完整 |
| docs/08 | 08 | ✅ | 1.1 节工具数；第 3 节已实现的检查器（12 个）和仍 unavailable 的 4 个、检查项状态；第 4 节技能清单 v0.5.0 + 主要工具；新增第 7 节 MCP 工具一览（按领域、对应技能、错误码） |
| docs/13 | 13 | ✅ | 目录加 check-skills-tools；日常流程加一步；新增第 9 节一致性检查 |
| docs/07 | 07 第 2 节 | ✅ | 错误码表补 INTERNAL（errors.ts 里有，文档漏了） |
| 插件清单 | — | ✅ | plugin-workbuddy/aige/README.md 工具清单 19 → 35（分组）+ 待合并 3 个；技能版本；tools/mcp-install.mjs 提示里写死的“19 个工具”去掉 |
| tools/check-skills-tools.mjs | 13 第 9 节 | ✅ | 见第 3 节；接进 `pnpm check`（`check:skills-tools`） |
| tools/e2e-skills.mjs | — | ✅ | 真实 MCP stdio，69 项 |

## 2. 新增 / 修改的 MCP 工具

没有新增工具。只改描述和文档内容：

| 文件 | 改动 |
|---|---|
| packages/mcp/src/server.ts | instructions；run_stop、run_observe、sdk_docs 的 description |
| packages/mcp/src/tools/render.ts | run_control 的 description |
| packages/mcp/src/tools/scripts.ts | SDK_DOC 加“配表”一节、debug.info |
| packages/core/src/material.ts | describeMaterials 加 tiers 行（import TIER_MATERIAL_RULES） |

## 3. check-skills-tools 运行结果

```
check-skills-tools：MCP 35 个工具；技能文件 7 个，工具引用 213 处，覆盖 35 个工具
  待提供（在“还没有提供”表里登记）：sim_run、perf_profile、editor_command
✓ 技能里的工具名和参数都和 MCP 一致
```

自测（临时往技能里写 `asset_frobnicate`、`asset_manage(action="explode")`、`run_control(speed=2)`）：3 个错误全部报出（不存在的工具、枚举值不对、不存在的参数），退出码 1；删掉后恢复 0 错误。

## 4. 测试结果

| 测试 | 结果 |
|---|---|
| `pnpm check` | ✅ 类型检查、分层检查、vitest 24 个文件 147 项、Skills 校验（0.5.0）、check-skills-tools 0 错误 |
| `node tools/e2e-skills.mjs`（真实 MCP stdio，项目在 wt/projects-skills） | ✅ **69 项全部通过**：instructions 和描述 15 项；sdk_docs 四个 topic 内容 27 项；project_status 工作流字段、stages.md 覆盖 20 个检查项、confirm / advance 行为 7 项；错误码 NOT_RUNNING ×3、NOT_FOUND、CONFIRM_REQUIRED、VALIDATION_FAILED 6 项；预设和前缀 8 项；tiers.md 和 perf.ts / play-runtime.ts 一致 4 项；check-skills-tools 1 项 |
| 与 wp-sim、wp-hades 的合并模拟 | `git merge-tree` 两个分支都无冲突 |

## 5. 未完成

| 项 | 原因 / 缺什么 |
|---|---|
| sim_run、perf_profile、editor_command 的参数没有被 check-skills-tools 自动校验 | 它们还没合并进 main，listTools 里没有；参数是按 wp-sim、wp-hades 的源码手工核对的。合并后重新 build 跑一次即可自动校验 |
| 合并后的技能收尾 | sim、hades 合并后：删掉 aige-guide 第 4 节表里 3 行和“未合并”字样、e.parent 写回 aige-scripting、metrics/defineBot 去掉“合并后才有”，bump minor（check-skills-tools 会给出警告提示这件事） |
| project_create 描述里的“M1 只有 blank-3d 模板” | wp-hades 改了同一行（加 roguelike-hades），为避免冲突本车道没改 |
| 真实 WorkBuddy 对话验收 | 按约定不安装技能、不改用户环境，没有在 WorkBuddy 里实测技能触发 |

## 6. 已知问题

- check-skills-tools 只扫描反引号里以工具名开头的片段；纯文本里不带反引号的工具名不检查（技能里工具名都用反引号）。
- check-skills-tools 用的是已构建的 `packages/cli/dist`；构建落后于源码时结果也落后（pnpm check 前应先 pnpm build）。没有构建时跳过并提示，不算失败（`--strict` 算失败）。
- `settings/rendering.json` 目前运行时不读（只有 Web 构建会带上）；tiers.md 和 aige-render-perf 已按此写，如果以后要支持按档位覆盖，需要 render 侧实现后再改技能。
- 植被 cullDistance、地形 LOD、流式半径的档位倍率仍只是建议值（04 第 7.1 节），没有按档位自动生效。

## 7. 共享文件改动（合并时注意）

| 文件 | 改动 |
|---|---|
| package.json | scripts 加 `check:skills-tools`，`check` 末尾加 `node tools/check-skills-tools.mjs` |
| packages/mcp/src/server.ts | instructions 一行；run_stop、run_observe、sdk_docs 的 description（wp-hades 改的是 project_create 那行和注册行，不冲突） |
| packages/mcp/src/tools/scripts.ts | SDK_DOC“世界和实体”之后插入“配表”一节；debug 行加 info（wp-sim 改的是“运行时能力”标题和末尾，不冲突） |
| packages/mcp/src/tools/render.ts、packages/core/src/material.ts | 描述文字 |
| tools/mcp-install.mjs | 一句提示 |
| docs/07（第 2 节加 INTERNAL）、docs/08、docs/13 | 文档 |
| plugin-workbuddy/aige/README.md | 工具清单 |

## 8. 验收步骤

1. `pnpm install && pnpm build && pnpm check`（最后一行应是“✓ 技能里的工具名和参数都和 MCP 一致”）。
2. `node tools/e2e-skills.mjs`，应输出“✓ 全部通过，通过 69 项”。
3. `node tools/skills/aige-skills.mjs verify` → 版本 0.5.0；确认用户环境没有被安装（本车道没有执行 install）。
4. 阅读 skills/ 下 5 个 SKILL.md 和 2 个 references：每个技能都有“没有山雀 MCP 工具时的处理”段落；aige-guide 第 0 节的 mcp-install 引导保留。
5. 需要更新本机技能时由用户执行 `node tools/skills/aige-skills.mjs install --platform workbuddy`。
