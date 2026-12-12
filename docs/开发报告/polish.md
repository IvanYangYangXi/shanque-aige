# 开发报告：polish（引擎打磨 + Skills 收尾）

> 分支 wp-polish（从 main b94f99d 分出）｜ 2026-12-13 ｜ 范围：demo 报告第 4 节的引擎缺口、hades 报告的 registerImporter 和 moveTo 世界坐标、Skills 0.6.0

## 1. 完成项

| 项 | 对应文档 | 状态 | 说明 |
|---|---|---|---|
| run_input 同时注入多个动作 | 07 §8.2 | ✅ | hold / moveTo 加 `also: { 动作: 值 }`：按钮 true 只在本步第一个固定步按下（pressed 恰好一次），"hold" 整段按住；轴类整段保持。校验动作存在、值类型、不能和主动作重复。Bot 本来就能在一个 think 里多次 hold / press，文档写明等价 |
| moveTo 坐标空间 | 07 §8.2、04 §11.3 | ✅ | `space: "world" \| "camera"`；camera 用 `services.camera.yaw()` 换算。公式抽成 core 的 `moveInputFor(dx, dz, yaw)`，run_input 和 Bot（moveTo / moveAway / keepDistance / attackNearest 的 space）共用 |
| moveTo 用世界坐标 | 07 §8.2、hades 报告第 5 节 | ✅ | 新增 core `worldMatrixOf`；run_input 的 moveTo 和 Bot 的位置都沿父子层级换算（预制体实例里的门不再走错） |
| run_eval 的 camera | 07 §8.3 | ✅ | 只读 `camera { entity, yaw, pitch, position, forward }`：yaw = camera.yaw()（脚本看到的值），其余来自主相机实体的世界变换（runtime/src/camera-state.ts，纯逻辑）；静态检查白名单加 camera |
| run_start paused | 07 §8.4、05 §9 | ✅ | `paused: true` 启动后停在第 0 帧，返回 `paused: true, frame: 0`；视口内、mode=window / browser（播放器地址 `paused=1`）都支持。暂停中实时 run_input 立即返回 `paused: true` 和提示（不再等 2 秒 stalled）；realtime=false 推进后保持暂停 |
| realtime=false 不多跑一步 | 07 §8.2 | ✅ | InputDriver.settle()：wait 0.5 秒正好推进 30 个固定步（以前是 31，多出的一步用来“发现序列结束”） |
| 游戏 UI 避开运行工具栏 | 04 §9.1、05 §9 | ✅ | GameUI 加 `safeTop`，编辑器视口传 `EDITOR_UI_SAFE_TOP = 48` 像素，UI 层整体下移（百分比按剩余区域算，遮罩不盖调试栏）；独立运行 / Web 构建为 0 |
| registerImporter 接入 Inbox | 05 §8、06 §3 | ✅ | processInbox 认不出类型的文件 → Core `assets.extImporter` → 编辑器页面 ui.extImport 按扩展名找导入器执行（在资产串行队列之外调用，import 里可以 ctx.edit / table.write）。成功：原始文件移到 assets/data/，结果在 `extImported`；失败留在 _inbox 并警告；没有导入器或页面没开时和以前一样 |
| Skills 收尾 | 08 §4、13 §9 | ✅ | 0.5.0 → **0.6.0**（bump minor，verify 通过，**没有 install**），详见第 3 节 |
| 文档 | 04、05、06、07、08、13 | ✅ | 见上表各行；plugin-workbuddy/aige/README.md 工具 38 个、技能 v0.6.0 |

## 2. 新增 / 修改的 MCP 工具

没有新增工具。

| 工具 | 改动 |
|---|---|
| run_input | step 加 `also`、`space`；暂停中实时输入返回 paused；描述更新 |
| run_start | 加 `paused`；paused 时 hints 提示用 realtime=false 推进 |
| run_eval | 可用名字加 camera（描述里补了 metrics、tables） |
| asset_import | 返回值可能带 `extImported`；描述写了扩展导入器 |

## 3. Skills 0.6.0 改了什么

| 技能 | 改动 |
|---|---|
| aige-guide | 模板表（blank-3d、roguelike-hades、tower-defense）；无人值守确认例外（用户明确说“不用确认”时自己补全立项、替代验证后 confirm，最终回复列出替用户确认的项；破坏性操作和发布仍要确认）；新增第 4 节“验证类工具”（sim_run、perf_profile、editor_command 按正式工具写）；第 5 节“还没有提供”只剩 tower-defense 模板（wp-td 已提交 c1089c6，未合并）；检查项 id 改成 workflow-stages.json 里的 bot-clear / spawn-to-exit |
| stages.md | 去掉全部“未合并”；立项阶段用户已给完整描述或说不用确认时不再追问；bot-clear 可用 paused + realtime=false 验证 |
| aige-scripting | e.parent；physics.jump 和跳跃速度公式；camera.yaw / orbit；“第三人称和平台跳跃的写法”（前方 / 右方公式、跳跃缓冲、土狼时间、空中惯性、掉落复活）；HUD 安全区；metrics / defineBot 去掉“合并后才有”、Bot 的 space；editor_command 正式写法；registerImporter |
| aige-debug-loop | run_start paused、run_input also / space、moveTo 世界坐标、run_eval camera / metrics / tables；去掉“sim 分支实现”；常见情况表加 4 行（确定性、跑动中起跳、转视角后 moveTo 走偏、HUD 位置） |
| aige-render-perf | perf_profile 去掉“sim 分支实现” |

check-skills-tools：`MCP 38 个工具；技能文件 7 个，工具引用 236 处，覆盖 38 个工具 ✓ 技能里的工具名和参数都和 MCP 一致`——**0 错误 0 警告**（tower-defense 是模板名，不写成工具调用，不参与检查）。

## 4. 测试结果

| 测试 | 结果 |
|---|---|
| `pnpm check` | ✅ 类型检查、分层检查、vitest **29 个文件 187 个用例**（新增 10 个：packages/runtime/test/input-polish.test.ts 9 个——also、settle、串行对照、also 校验、moveInputFor 逆运算、space=camera、子实体世界坐标、cameraState / run_eval camera、Bot space；editor-core/test/assets.test.ts 1 个——扩展导入器成功 / 失败 / 无导入器）、Skills 0.6.0、check-skills-tools 0 警告 |
| `node tools/e2e-polish.mjs`（新增，真实 MCP stdio + Edge） | ✅ **31 项**：paused 启动 frame 0、500ms 后仍 0、暂停中实时输入立即返回 paused、also 不存在的动作被拒、realtime=false 推进 30 步后保持暂停、跑动中起跳（起跳那一步水平速度 6）、camera（pitch 50、position [0,14,12]、不能赋值）、run_control 继续、UI 层 top 48px 且 HUD 在工具栏下面、扩展导入器登记 → asset_import .csv → extImported、assets/data 保存原文件、场景多 3 个方块、editor_undo 撤销 |
| `node tools/e2e-thirdperson.mjs` | ✅ **46 项**（原 43 项 + 3）：also 跑动中起跳；run_eval camera.yaw = camYaw、pitch 22；相机转 60° 后 moveTo(space=camera) 到达；第 12 步改用 run_start(paused=true)，两遍终点位置差从 1e-4 米变成 **0**（逐位相同） |
| `node tools/e2e-scripts.mjs` | ✅ 58 项 |
| `node tools/e2e-sim.mjs` | ✅ 58 项 |
| `node tools/e2e-skills.mjs` | ✅ 69 项 |

测试项目都在 wt/projects-polish/。

## 5. 未完成

| 项 | 原因 / 缺什么 |
|---|---|
| tower-defense 模板写进 Skills 的正式模板 | wp-td 已在分支提交（c1089c6），没有合进 main；aige-guide 第 5 节登记为“合并后提供”。合并后把第 5 节那一行删掉、模板表里去掉“合并后提供”，bump patch |
| e2e-skills 没有逐条核对 0.6.0 新增的技能内容 | 新内容由 check-skills-tools（工具名、参数、枚举值）和 e2e-polish / e2e-thirdperson（行为）覆盖；e2e-skills 的 69 项保持原样 |
| 真实 WorkBuddy 对话验收 | 按约定不安装技能、不改用户环境 |

## 6. 已知问题

- realtime=false 推进期间跟随相机只在推进结束时刷新（render-sync 不跑），所以推进中 camera.yaw() 保持不变；moveTo(space=camera) 用的就是这个值，和脚本看到的一致。已写进 07 §8.3。
- 安全区是固定 48 像素：调试栏换行（视口很窄）时可能仍会盖住贴顶的 HUD；调试栏本身高约 34 像素。
- 扩展导入器要求编辑器页面已打开；_inbox 自动导入时页面没开，文件留在 _inbox，之后页面打开不会自动重试（重新放一次或 asset_import）。
- 扩展导入器处理的是 _inbox 子目录里的文件时，处理后子目录可能留下空目录（文件夹批次 .upload-* / .import-* 会清掉）。

## 7. 共享文件改动（合并时注意）

| 文件 | 改动 | 可能冲突的车道 |
|---|---|---|
| packages/runtime/src/inject.ts | also、space、posOf 世界坐标、settle | wp-hades2（如果也修 posOf 世界坐标，取本车道的写法即可） |
| packages/sim/src/bot.ts | space、posOfHandle 世界坐标 | wp-hades2（Bot 强化可能改同一文件的行为函数） |
| packages/core/src/input.ts、transform.ts、sim.ts | 末尾追加 moveInputFor、worldMatrixOf；BotContext 签名加 space | — |
| packages/runtime/src/play.ts、play-runtime.ts、game-ui.ts、remote-play.ts、evaluate.ts、logic.ts、index.ts | paused、safeTop、settle、camera | — |
| packages/editor-core/src/assets.ts、server.ts、handlers/{assets,editor-ext,scripts,product}.ts | extImporter、paused 透传 | — |
| packages/mcp/src/server.ts | run_start 的 paused 和 hints（wp-td 改的是 project_create 的 template，不同的行） | wp-td |
| packages/mcp/src/tools/{scripts,assets}.ts | stepSchema、描述 | — |
| packages/editor-ui/src/{main.tsx,viewport.ts,extensions.tsx}、packages/player/src/main.ts、packages/editor-sdk/src/index.ts、packages/sdk/types/index.d.ts | paused、安全区、ui.extImport、类型 | — |
| skills/**、skills/skills.json | 0.6.0 | wp-td 合并后要再改 aige-guide 第 5 节 |
| docs/04、05、06、07、08、13，plugin-workbuddy/aige/README.md | 文档 | — |

## 8. 验收步骤

1. `pnpm install && pnpm build && pnpm check`：最后两行是“Skills 校验通过：版本 0.6.0”和“✓ 技能里的工具名和参数都和 MCP 一致”（没有 ⚠）。
2. `node tools/e2e-polish.mjs` → “全部通过（31 项）”；`node tools/e2e-thirdperson.mjs` → “全部通过（46 项）”，第 12 步打印“终点位置差 0 米”。
3. 手动：打开任意项目运行，HUD 文字放在 y = 2% 也不会被顶部调试栏挡住；MCP 调 `run_start(paused=true)`，调试栏显示“▶ 继续”。
4. 读 skills/aige-guide/SKILL.md 第 1、4、5 节，skills/aige-scripting/SKILL.md“第三人称和平台跳跃的写法”，skills/aige-debug-loop/SKILL.md 第 1 节。需要更新本机技能时由用户执行 `node tools/skills/aige-skills.mjs install --platform workbuddy`。
