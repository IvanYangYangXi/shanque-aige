# 开发报告：scripts 车道（M2-1 脚本闭环）

> 分支 wp-scripts ｜ 2026-12-13 ｜ 规格：04 第 13 节、07 第 8 节（设计稿的待确认项已按总控决定执行，两节都改成“已实现”，实现说明见 04 第 13.10 节）

## 1. 完成项

| 内容 | 文档章节 | 落点 |
|---|---|---|
| SDK：defineComponent、defineSystem、t（含 t.entityRef）；time / rng / input / events / debug 模块级对象；`@aige/sdk/host`；手写类型声明，构建时产出 `packages/sdk/dist/types/index.d.ts` | 04 §13.2 | packages/sdk |
| Core：World.spawn / destroy / find / findAll，EntityHandle.add / alive / tags / destroy、get 按 Schema 推断类型；事件队列（两步保留、每系统只读一次）；输入动作状态（锁存、注入、归一化）；Rng.fork / chance / pick；组件注册表区分内置 / 项目组件、整批替换；迁移表 | 04 §13.2、§13.5 | packages/core（ecs.ts、events.ts、input.ts、migrate.ts、schema.ts） |
| 新包 scripting：esbuild 增量构建、lint（10 条规则）、node:vm 清单提取（超时 1 秒）、TS7 tsc 子进程（可取消）、source map 映射、run_eval 静态检查 | 04 §13.4、§13.6、§13.7；07 §8.3 | packages/scripting |
| Runtime：new Function + 全局遮蔽 + 行号偏移探针；热重载（两帧之间、逆序 dispose、迁移、恢复停用系统）；系统级 try/catch 和停用；键盘鼠标 → 动作；run_input 注入（hold / press / wait / moveTo / key，realtime=false）；run_eval；debug 绘制；运行中 spawn / destroy 的渲染同步 | 04 §13.4～13.7 | packages/runtime（scripts.ts、inject.ts、evaluate.ts、keyboard.ts、debug-draw.ts、play.ts） |
| Core 侧：监听 scripts/**（150ms 防抖）、构建调度、诊断进问题列表、构建错误进日志、广播 scripts.built / input.changed / log、运行时报错映射和去重、scriptErrors、appliedToRun | 04 §13.4、§13.7；07 §8 | packages/editor-core/src/handlers/scripts.ts |
| MCP：script_check、run_input、run_eval（新）；run_start、run_observe、sdk_docs（topic=sdk、components 带来源）、project_status（scripts）变更 | 07 §8 | packages/mcp/src/tools/scripts.ts、server.ts |
| 编辑器：Details 显示项目组件（带来源文件）、entityRef 字段、监视栏、日志里的“文件:行:列”和重复计数、运行期间关掉 WASD 飞行 | 05 §9 | packages/editor-ui |
| 模板：settings/input.json、tsconfig.json、scripts/.gitkeep、README | 04 §13.2.6、§13.3 | templates/blank-3d |
| 03 第 4.2 节示例里的 Script 组件作废，改成项目组件示例；目录说明加 tsconfig.json 和 .aige/scripts | 03 §3、§4.2 | docs |

## 2. 新增 / 修改的 MCP 工具（共 22 个）

| 工具 | 变化 |
|---|---|
| script_check | 新增：构建 + lint + 类型检查，诊断带文件、起止行列、规则、提示、代码行；hints 按 07 §8.1 |
| run_input | 新增：5 种步骤、realtime、wait、stalled 检测、newErrors / logCursor；VALIDATION_FAILED 列出已有动作 |
| run_eval | 新增：EVAL_REJECTED（静态检查）/ EVAL_FAILED / NOT_RUNNING |
| run_start | 先构建；SCRIPT_ERROR；返回 build、actions |
| run_observe | build、scriptErrors、watches；state.names；日志带 file / line / col / system / buildId / count / stack；hints 指向“文件:行” |
| sdk_docs | topic=sdk（API + 当前项目的动作）；components 含项目组件和来源 |
| project_status | scripts: { build, errors, warnings, components, systems }；脚本错误进 problems 和 hints.next |

新增错误码：SCRIPT_ERROR、NOT_RUNNING、EVAL_REJECTED、EVAL_FAILED（editor-core/src/errors.ts）。

## 3. 测试结果

| 测试 | 结果 |
|---|---|
| pnpm check | 通过：TS7 类型检查、分层检查（8 个包）、vitest 10 个文件 78 个用例、Skills 校验 |
| 新增单测 | packages/scripting/test：lint 12 组（每条规则命中 + 不命中，含局部 window、Math.max、Date.UTC）、run_eval 检查 3 组、构建 5 组（清单错误 5 类、source map 行列）、运行时宿主 2 组（停用、热重载迁移、run_input、run_eval）；packages/core/test/scripting-core.test.ts 18 个（迁移表 7 行各一个、注册表、entityRef、World、事件、输入、Rng） |
| e2e：`node tools/e2e-scripts.mjs --root <wt>/projects-scripts` | **58 项全部通过**（04 §13.9.1 的 15 步 + 额外检查），真实 MCP stdio + Playwright 本机 Edge（WebGPU） |

e2e 的关键数字：保存脚本 → “脚本已热重载” 285ms（目标 ≤ 500ms）；script_check 含类型检查 121ms、不等类型检查 2ms；moveTo 3 步各 41 帧 done；分数 3、剩余金币 0；hold move [1,0] 1 秒 x 增加 8.0000；两遍确定性回放结果逐位相同；截图金币黄色像素 252 → 0。

## 4. 未完成项

| 项 | 原因 / 缺什么 |
|---|---|
| WorkBuddy 对话验收（04 §13.9.2） | 需要用户在 WorkBuddy 里发固定提示词；本车道不能安装 Skills 或改 ~/.workbuddy。合并并更新 Skills 后由总控或用户执行 |
| Skills 更新（aige-scripting、aige-debug-loop） | 规则要求不改 skills/，修改建议见第 7 节 |
| 运行中 spawn 的实体生成刚体 | 规格本步只给警告（04 §13.1） |
| 无头 sim_run 复用编译产物 | 属于 M2-4；ScriptHost / InputDriver / evaluateExpr 都不依赖 DOM，可直接复用 |
| 断点调试、手柄、触屏、clientOnly 系统、scripts/editor/ 扩展 | 规格本步不做 |

## 5. 已知问题

- `eval` 不能用 new Function 参数遮蔽（bundle 带 "use strict" 时是语法错误），只靠 lint 拦截（已写进 04 §13.6.2）。
- 输入框之外的焦点都算“游戏视口获得焦点”：运行中在大纲或 Details 以外的地方按 WASD 也会驱动角色。
- 类型检查第一次在一台新机器上跑会慢一些（TS7 原生二进制首次加载）；e2e 里 2 个脚本 121ms。
- project_status 的 scripts.errors 不含类型错误（类型错误不阻止运行，用 script_check 看）。
- 未定义组件的问题提示只在脚本构建后刷新，场景里新加了未定义组件的数据不会立刻进问题列表。
- 同一项目的 Core 已经在运行时，旧 Core 不会自动换成新构建的引擎代码：合并后验收前先结束旧 Core（project_status 能看到 pid）。

## 6. 合并时注意的共享文件

| 文件 | 改动 |
|---|---|
| packages/sdk/src/index.ts | 重写成“每类 API 一行 export”；tables 车道加一行 `export … from './tables'` 即可 |
| packages/sdk/package.json | exports 增加 `./host` |
| packages/core/src/index.ts | 增加 events、input、migrate 三行导出 |
| packages/core/src/schema.ts | FieldKind 加 entityRef；makeComponentDef / setProjectComponents / listProjectComponents / isBuiltinComponent / componentDefToJson；ComponentDef 加 source、line；describeComponents 输出来源 |
| packages/core/src/ecs.ts | 整体重写（API 向后兼容：fromScene、handle、query、addSystem、frame、stepFixed 不变；同阶段无约束系统按登记顺序） |
| packages/editor-core/src/server.ts | request / editors / requireEditor / pushLog / broadcast / logs 改成公开；LogEntry 增加位置字段；buildMethods 拆成 baseMethods + `scriptHandlers` 合并；构造和 start/stop 里加 ScriptService |
| packages/editor-core/src/project.ts | Problem.kind 加 script；CoreEvent 加 scripts.built / input.changed / log；新增 fileHooks、setProblems、emitEvent |
| packages/editor-core/src/errors.ts | 4 个错误码 |
| packages/mcp/src/server.ts | run_start / run_observe / sdk_docs 的描述和 hints；末尾一行 registerScriptTools |
| packages/editor-ui/src/{main.tsx,viewport.ts,store.ts,panels.tsx,App.tsx,camera.ts,editor.css} | 见第 1 节 |
| tools/build.mjs | CLI 外部依赖加 esbuild、oxc-parser；复制 SDK 类型声明 |
| tools/check-layers.mjs | ALLOW 加 scripting；runtime 允许 sdk；editor-core 允许 scripting、sdk |
| packages/cli/package.json | 依赖加 esbuild、oxc-parser（单文件 aige.mjs 运行时要能解析到它们） |
| docs/03、04、05、07 | 见第 1 节 |

## 7. Skills 需要怎么改（由总控合并时修改，建议 minor 版本）

**aige-scripting**
1. 规则 1 去掉 `clientOnly` 和 `@aige/sdk/render`（本步没有），改成：只能从 `@aige/sdk` 导入，脚本之间用相对路径；禁止 `@aige/sdk/host`。规则 2 补充：定时器（setTimeout 等）、eval / new Function 也禁止；console 改用 debug.log。
2. 加一条：**玩法 = 自定义组件 + 系统**，没有 Script 组件；游戏状态只能放在组件里（模块级变量热重载后会重置）；`init` 只做“没有才创建”的事；系统 phase 只能用 logic / post-logic。
3. 加一条：写之前先 `sdk_docs(topic="sdk")`（API 和当前项目的动作名），组件字段用 `sdk_docs(topic="components")`。
4. 示例改成 04 §13.2 的写法：`e.get(Frozen)!`（get 可能返回 undefined）、`world.find()` 的结果先判断再用、移动写成 `pos[0] += x * speed * dt; pos[2] -= y * speed * dt`。
5. 闭环改成：写文件 → `script_check`（errors 为 0 才继续；按 diagnostics 的“文件:行”修改）→ 用 `scene_edit` 给实体加上新组件（hints 会列出还没用上的组件）→ `run_start` → 按 aige-debug-loop 验证。删掉“组件结构变了要重启场景”：运行中改脚本会自动热重载并按迁移表保留数据；只有需要从干净状态开始时才 run_stop 再 run_start。
6. 删掉第 3 条“数值放进配表”或改成“配表系统上线后（M2-2）”，现在还没有 tables API（tables 车道合并后再写）。

**aige-debug-loop**
1. 行为验证改成：`run_start(seed)` → `run_observe`（先看 `scriptErrors`，有就按“文件:行”修改，保存后自动热重载，再 run_observe 确认为空，**不要 run_stop**）→ `run_input`（移动用 `moveTo`；需要可复现时 `realtime=false`）→ `run_eval` 读取结果（例如 `get('Player','Score').value`、`count('Coin')`）→ `run_observe(screenshot=true)` 留证据。
2. 加 run_eval 的写法限制：单个只读表达式，可用 find / get / query / count / time / input / events / watches，不能赋值或 new；EVAL_REJECTED 按 details 改写。
3. 加 debug 手段：`debug.watch(key, value)`（run_observe.watches 和编辑器监视栏）、`debug.log`（带文件行号）、`debug.line / sphere`（截图里能看到）。
4. run_input 返回 `stalled` 时用 realtime=false 重试；`newErrors > 0` 时用 run_observe(logsSince) 看新报错。
5. 汇报时引用 run_observe 返回的“文件:行”和报错原文、run_eval 的结果和截图（对应 04 §13.9.2 的验收标准）。
6. “常见情况”表加：角色不动 → 先 run_eval `input` 看动作值、确认实体有系统 query 的全部组件、看 scriptErrors 里系统是否被停用。

## 8. 给用户的验收步骤

1. `pnpm install && pnpm build && pnpm check`（应全部通过）。
2. 自动化：`node tools/e2e-scripts.mjs --root <任意空目录>`，最后一行应为“全部通过（58 项）”；项目目录里 `.aige/e2e-scripts-final.png` 是最终截图。
3. 手动：打开 e2e 输出的项目目录（`aige open <目录>`），在编辑器里点 Player，Details 里能看到 PlayerMove、Score（带“· scripts/player.ts”）；点“▶ 运行”，点一下视口后按 WASD 移动胶囊体，碰到金币分数增加（右上角监视栏显示 score）；运行中改 scripts/player.ts 的速度并保存，日志面板出现“脚本已热重载”，角色位置不变。
4. 对话验收：合并并按第 7 节更新 Skills 后，按 04 §13.9.2 的提示词在 WorkBuddy 新对话里执行。

## 9. 提交

```
9899fb8 脚本闭环：迁移表、ECS、输入、事件、Rng 单测；运行时宿主集成测试；e2e 增加原始按键、真实键盘、input.json 热更新、debug.line（57 项通过）
6c4de00 M2-1 脚本闭环：SDK 模块级对象与 host、core 的 spawn/destroy/事件/输入/迁移、新包 scripting（esbuild、lint、清单、tsc、source map、run_eval 检查）、runtime 脚本宿主与热重载、Core 构建调度与诊断、MCP script_check/run_input/run_eval、blank-3d 模板、e2e-scripts 53 项通过
```
（以及本报告所在的提交）
