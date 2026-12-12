# 开发报告：final（最终合并、修补与全量回归）

> main ｜ 2026-12-13 ｜ 起点 7b039fc（已含 scripts / tables / assets / world / render / product / sim / skills / hades / demo / hades2 / td）

## 1. 合并

| 分支 | 结果 | 说明 |
|---|---|---|
| wp-polish（89d5320，基于 b94f99d） | ✅ 自动合并，无冲突 | 合并提交 `合并 wp-polish …`。核对了报告里列的共享文件：packages/runtime/src/inject.ts（also、space、世界坐标 posOf、settle）和 packages/sim/src/bot.ts（space、posOfHandle 世界坐标）与 hades2 的 Bot 改进（视线、寻路、脱困）落在不同的函数，两边功能都在；packages/mcp/src/server.ts 里 td 的 project_create 模板扫描（`listTemplates`）和 polish 的 run_start paused 都在。合并后 pnpm install / build / check 通过（31 个测试文件 197 个用例） |

## 2. 修补（td 报告第 4、5 节的问题）

| 项 | 实现 | 测试 |
|---|---|---|
| a. 鼠标指向的世界坐标 | SDK `input.pointer()`（视口像素）、`input.pointerRay()`（主相机射线）、`input.pointerGround(y = 0)`（和水平面的交点）；纯逻辑 packages/core/src/pointer.ts（射线、投影、和平面求交），InputState 每个固定步取快照，World 接上主相机；runtime/keyboard.ts 绑定 pointermove / pointerleave。无头环境返回 null。run_input 新增 `{ "do": "pointer", "world": [x, y, z] }` 和任意步骤上的 `pointer` 字段（射线从主相机射向这一点）。文档 04 §13.2.6、07 §8.2 | packages/runtime/test/pointer.test.ts（9 个）；e2e-td 4 项 |
| a. 塔防鼠标建造 | mod-build 的 Builder 加 pointer、selected、`selectSlot()`：鼠标指着格子时光标跟着走，place（Mouse0）空格建造选中的塔、塔上升级；模板 input.json 加 place，HUD 建造栏 onUse 选塔、▶ 标出选中项。键盘方式保留。顺带修了 game-ui：actionBar 每帧重建 DOM，按下和松开落在不同元素上，点击不生效——内容没变时不再重建 | e2e-td：run_input 点地面建炮塔、点箭塔升级、点建造栏选塔、真实鼠标移动光标跟随 |
| b. 加载场景按 Schema 补默认值 | core `fillComponentDefaults / fillEntityDefaults / fillSceneDefaults`、`world.fillComponentDefaults()`；接在 parseScene、大场景加载、Core 脚本构建完成后、编辑器页面 registerComponents、World.fromScene、ScriptHost load / reload、scene_edit 的 update（没改到的组件也补）。只补项目 / 模块组件的顶层缺失字段，只在内存里补。文档 04 §13.2.1 | packages/core/test/defaults.test.ts（4 个）；模板场景的 Builder 只写 slots、component，ControlIntent 只写 driver，e2e-td 检查 Core 和运行时都补齐 |
| c. mod-encounter 掉落时序 | Encounter.Drops 维护“实体 → 掉落金币”缓存（每步刷新 + spawnEnemy 时登记），实体已被移除时取缓存值；公开 API 不变。去掉 mod-turret 的 `before: Encounter.Drops` 绕法。check-module-api 加 `--fixes`（允许修 bug 的源码改动，声明文件仍须逐文件相同）。文档 09 §11.1、11.4、11.5 | modules/mod-encounter/test/drops.test.ts（2 个，修复前“击杀在 Drops 之后”用例失败）；`check-module-api --base 7b039fc --fixes mod-encounter` 16/16 |
| d. 第 1 波难度 | w01：8 个步兵、间隔 1.2 秒 → 6 个、间隔 4 秒；骑士 hp 750 → 800（第 1 波变简单后 Bot 胜率升到 83%，拉回区间）。新增 tools/td-balance.mjs（newbie Bot 只建箭塔 + 冰塔，统计第 1 波；td Bot N 局）和按波次指标 td.wave_leaked / td.wave_kills | 新手 2 座塔第 1 波漏 **0**（原 7）；td Bot 100 局胜率 **72%**（原 66%，目标 50%～80%）；详见 td.md 第 10 节 |

Skills 0.6.0 → **0.7.0**（bump minor：模板表里 tower-defense 转正并写了塔防闭环，第 5 节“还没有提供”的 tower-defense 行删除；aige-scripting 加 input.pointer / pointerRay / pointerGround；aige-debug-loop 加 run_input 的 pointer）。verify 通过，check-skills-tools：38 个工具、引用 242 处，**0 错误 0 警告**。没有 install。docs/08 第 4 节、docs/13 第 9 节、plugin-workbuddy/aige/README.md 同步版本号。

## 3. 全量回归

项目目录 wt/projects-final/，编排 wt/final-run.mjs（由 merge3-run.mjs 改来；每个测试结束后只结束本轮项目目录里 session.json 记录的 Core），日志 wt/final-logs/。**一轮全部通过，没有偶发失败、没有重跑。**

| 测试 | 项数 | 通过 | 用时（秒） |
|---|---|---|---|
| pnpm check（类型、分层、vitest、Skills） | 34 个文件 212 个用例 | 212 | 约 60 |
| e2e-m1 setup | 11 | 11 | 4.3 |
| e2e-m1 play（Playwright 页面 0 报错） | 7 | 7 | 5.7 |
| e2e-scripts | 58 | 58 | 11.7 |
| e2e-tables | 42 | 42 | 13.3 |
| e2e-assets-pipeline | 34 | 34 | 19.6 |
| e2e-cross | 22 | 22 | 6.7 |
| e2e-cross2 | 42 | 42 | 17.9 |
| e2e-world | 29 | 29 | 18.1 |
| e2e-render | 86 | 86 | 32.1 |
| e2e-product | 39 | 39 | 23.4 |
| e2e-sim | 58 | 58 | 38.3 |
| e2e-hades（含 rogue Bot 100 局，通过率 71%） | 86 | 86 | 109.8 |
| e2e-thirdperson | 46 | 46 | 9.0 |
| e2e-td（含 sim_run 20 局、API 零修改检查） | 57 | 57 | 46.8 |
| e2e-polish | 31 | 31 | 7.7 |
| e2e-skills | 69 | 69 | 3.7 |
| sim-regress --selftest（基线 2、重跑 2、改数值后报警 2 个用例 = 预期） | 6 | 6 | 13.9 |
| sim-regress --templates（tower-defense td-bot 8 局，确定性通过） | 1 | 1 | 18.1 |
| check-module-api --base 7b039fc --fixes mod-encounter（8 个模块源码 + 声明文件） | 16 | 16 | 1.1 |
| tools/poc2-world.mjs（256m 地形、约 2 万株植被、3000 静态物体、50 个导航代理） | — | 完成，errors 0 | 43.8 |
| tools/td-balance.mjs（newbie 10 局 + td 100 局） | — | 胜 72%、新手第 1 波漏 0 | 约 130 |

poc2-world 帧率（本机 Edge，WebGPU）：

| 场景 | 平均 fps | P99（毫秒） | 最大（毫秒） | JS 堆（MB） |
|---|---|---|---|---|
| 编辑器 全景俯视 | 108.7 | 14.7 | 17.0 | 101 |
| 编辑器 近地（2.5D） | 196.0 | 7.7 | 10.0 | 103 |
| 运行 T3（植被密度 1.0） | 160.9 | 11.1 | 16.7 | 341 |
| 运行 T0（植被密度 0.3） | 160.4 | 11.6 | 16.5 | 385 |

## 4. 改动的文件（合并以外）

packages/core/src/{pointer.ts（新）, input.ts, ecs.ts, schema.ts, scene.ts, ops.ts, index.ts}、packages/runtime/src/{inject.ts, keyboard.ts, scripts.ts, game-ui.ts}、packages/sdk/src/input.ts、packages/sdk/types/index.d.ts、packages/mcp/src/tools/scripts.ts、packages/editor-core/src/{handlers/scripts.ts, world/large-scene.ts}、packages/editor-ui/src/main.tsx；modules/mod-encounter/src/index.ts、modules/mod-turret/src/index.ts、modules/mod-build/src/index.ts；templates/tower-defense.gen.mjs 及生成物、templates/tower-defense/scripts/game.ts；tools/{e2e-td.mjs, check-module-api.mjs, td-balance.mjs（新）}；单测 3 个新文件；skills/**；docs/04、07、08、09、13，docs/开发报告/td.md（第 10 节）、本文件。没有改 docs/README.md 和 docs/10。

## 5. 遗留问题

| 项 | 说明 |
|---|---|
| 指针只支持透视相机 | 射线按 Camera.fov 和视口宽高比算；项目里没有主相机实体（只有编辑器相机）时 pointerRay / pointerGround 为 null |
| 鼠标和游戏 UI | 鼠标位置和按键都只在画布上记录：鼠标停在游戏 UI 的按钮（建造栏等）上时指针保持在离开画布前的位置，点按钮不会触发 Mouse0。鼠标移出画布后 pointer 为 null |
| run_eval 没有暴露指针 | 验证鼠标逻辑时读游戏状态（例如 Builder.cell），或在脚本里 debug.watch |
| 补默认值只补顶层字段 | 嵌套对象里缺的键不补（Schema 的字段本来都是顶层）；补齐只在内存里，场景文件下次写盘时才带上完整字段 |
| 塔防 Boss | 巨像几乎每局都漏过去（Bot 胜负取决于漏 Boss 前剩的生命），血量从 12000 调到 14000 胜率不变；以后要让 Boss 可被击杀需要调塔的后期数值，需要人工试玩确认 |
| 真实 WorkBuddy 对话验收 | 按约定没有安装 Skills、没有改用户环境 |