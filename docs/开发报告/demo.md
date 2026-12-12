# 开发报告：demo 车道（第三人称小 demo，检验分层）

> 分支 wp-demo（从 main 0bcf22f 分出）｜ 2026-12-13 ｜ 规格：02 第 3 节第 3 条、10 M3 验收的“检验分层”、04 第 13.9.2 节

## 1. 结论

从 blank-3d 空白项目出发，只写项目文件（2 个脚本、1 张配表、input.json 加一个动作）+ 调 MCP 工具，做出了第三人称平台跳跃小游戏：第三人称相机、鼠标右键和 Q / E 转视角、角色控制器移动和跳跃、4 个平台、5 个收集物、终点计时、HUD、配表参数（运行中改表立即生效）。**项目脚本没有碰引擎代码**。

做的过程中发现 4 个引擎层小缺口（已补，带单测）和 6 个较大或不归本车道的问题（写在第 4 节）。最关键的两个：脚本没法让角色控制器起跳（缺 `physics.jump`），脚本拿不到鼠标转动后的相机朝向（缺 `camera.yaw`）。没有这两个 API，第三人称 demo 只能绕路实现。

## 2. 完成项

| 内容 | 文档章节 | 落点 |
|---|---|---|
| 示例项目：脚本、场景、配表、settings、project.json、tsconfig.json、README（怎么打开） | 02 §3 第 3 条、03 §2 | examples/third-person-demo/ |
| e2e：扮演 agent，project_create → 改 input.json → 写表结构 + table_write → 写脚本 → script_check → scene_edit 摆关卡 → project_validate → run_start → run_input / run_eval / run_observe → 截图；`--export` 把结果导出到 examples | 04 §13.9.3（新增） | tools/e2e-thirdperson.mjs |
| 补 `physics.jump(entity, speed)`：设置角色控制器的竖直速度，之后按 CharacterController.gravity 减速 | 04 §9 物理查询行 | core/services.ts（接口 + 无头实现）、runtime/physics.ts、sdk/types/index.d.ts、sdk_docs |
| 补 `camera.yaw()`：第一个跟随相机这一帧的方位角（含鼠标和 orbit）；无头实现返回 orbit 的累加值 | 04 §9 相机跟随行 | core/services.ts、runtime/camera-rig.ts、sdk/types/index.d.ts、sdk_docs |
| 修 table_write：刚写完 `tables/<表>.schema.json` 就调用时返回 NOT_FOUND（文件监听 60ms 防抖的竞态）→ 写入前有待处理的文件事件或内存里没有表结构就先从磁盘加载 | 07 §9.2 | editor-core/src/tables.ts（flushPending） |
| 修 SDK 类型：`tables.get<T extends TableRow>` 用 interface 声明行类型时 script_check 报 TS2344（interface 没有索引签名）→ 约束放宽为 `T extends object` | 04 §4 tables | sdk/types/index.d.ts、sdk/src/tables.ts |
| 复核 04 §13.9.2 的 WorkBuddy 对话验收提示词，改了两处（见第 5 节）；新增 §13.9.3 第三人称 demo 的自测标准和对话验收提示词 | 04 §13.9.2、§13.9.3 | docs/04 |
| 文档：02 §3 写明示例和自测位置；03 仓库目录加 examples/；07 moveTo 写明只按俯视映射、给出相机空间换算公式；07 table_write 写明不必等文件监听 | 02、03、07 | docs |

没有新增或删除 MCP 工具；sdk_docs(topic=sdk) 的 physics、camera 两行文字更新。

## 3. 测试结果

| 测试 | 结果 |
|---|---|
| pnpm check | 通过：TS7 类型检查、分层检查、vitest **24 个文件 150 个用例**、Skills 校验 |
| 新增单测 | runtime/test/render-runtime.test.ts：jump 起跳高度 v²/2g、落回地面、对没有控制器的实体返回 false；无头 camera.yaw 累加 orbit、无头 jump 返回 false。editor-core/test/tables-core.test.ts：写完表结构文件立即 table_write 成功、越界被拒、不存在的表仍是 NOT_FOUND |
| e2e：`node tools/e2e-thirdperson.mjs` | **43 项全部通过**（真实 MCP stdio + Playwright 本机 Edge，从 blank-3d 新建项目） |
| 示例可直接打开 | 把 examples/third-person-demo 复制到项目目录后 project_status / script_check / project_validate：脚本 0 错误 0 警告（5 个组件、3 个系统），校验 0 错误 |

e2e 关键数字：

| 项 | 结果 |
|---|---|
| 角色落地 | y = 0.920（胶囊高 1.8），grounded = true |
| 按 D 0.5 秒 | Δx = 2.89 米（移速 6，含加减速），rot.y = 90° |
| 跳跃（配表 1.6 米） | 1.533 米；运行中 table_write 改成 2.6 后 2.516 米，不重启；editor_undo 后回到 1.6（60Hz 半隐式积分每次少约 v·dt/2 ≈ 0.07 米） |
| 按 E 0.5 秒 | camera.yaw 0 → −60°；之后按 W 的位移和相机前方夹角余弦 1.0000 |
| 鼠标右键向右拖 200 像素 | camera.yaw −60 → −110° |
| 走出地面边缘 | falls = 1，回到复活点 |
| 固定输入跑完关卡（realtime = false，两遍） | 收集 5 / 5、到达终点、用时 4.317 秒、没掉下去；两遍统计逐位相同，终点位置差 < 1e-3 米（原因见第 4 节第 5 条） |
| HUD | “完成 4.3 秒”“收集 5 / 5” |

截图在测试项目的 `.aige/e2e-thirdperson-start.png`（第三人称视角看关卡）、`e2e-thirdperson-page.png`（编辑器页面 + HUD）。

## 4. 发现的问题（大缺口和不归本车道的，未改）

| # | 问题 | 怎么发现的 | 现在的绕法 | 建议 |
|---|---|---|---|---|
| 1 | run_input 的步骤是串行的，不能“按住移动的同时按跳跃”（跑动中起跳） | 按 hold move → press jump 排输入时，起跳那一帧 move 是 0 | 示例里加了地面加减速、空中惯性、跳跃缓冲和土狼时间，串行输入也能跑完 | hold 支持同时注入多个动作（例如 `also: { jump: true }`）或 press 带 `while`。inject.ts 可能和 wp-sim 车道（Bot 框架）冲突，留给合并后做 |
| 2 | moveTo 按俯视映射推方向（x → +X、y → −Z），按相机朝向移动的角色只在相机方位角 0 时能用 | 转过视角后 moveTo 走偏 | 新开一局（yaw = 0）再用 moveTo；其他角度用 hold 并按 07 §8.2 的公式换算 | moveTo 加 `space: 'camera'`（运行时用 camera.yaw 换算） |
| 3 | 起跳时机依赖上一帧的着地状态：moveTo 在角色落地前一帧就判定到达，紧接着的 press jump 被忽略 | 第一版关卡在第 2 个平台掉下去，逐段调试看到 jumps 没加 | 示例加跳跃缓冲 0.15 秒（这是玩法层的正常做法） | 无需改引擎；Skills 的 aige-scripting 里提一句“平台跳跃要做跳跃缓冲” |
| 4 | run_eval 里读不到相机状态（camera.yaw 等运行时服务） | 想验证转视角 | 脚本里 `debug.watch('camYaw', …)`，用 run_observe 的 watches 读 | run_eval 环境加只读的 `camera.yaw()` |
| 5 | run_start 没有“暂停启动”选项：run_start 到第一次 run_input 之间跑了几个实时帧不确定，角色落地贴地有 1e-4 米级差别，确定性回放的起点不完全一样 | 两遍终点位置差 1e-4 | 计时从第一次操作开始，统计逐位相同；位置比较留 1 毫米 | run_start 加 `paused: true`（实测 run_control pause 之后 run_input realtime=false 仍能推进） |
| 6 | 游戏 HUD 被编辑器运行工具栏挡住：`ui.text` 放在左上角 y = 5% 时在“暂停 / 单步”工具栏下面 | 看截图 | 示例 HUD 放到 y = 14%、20% | 游戏 UI 层在编辑器里避开工具栏，或文档写明安全区 |
| 7 | Skills 过时（skills/ 不归本车道改）：aige-guide 仍写“project_validate / workflow_update M2 提供”；立项阶段要求用户确认，会让无人值守的对话验收停下来问 | 复核 13.9.2 | 提示词里加“不用走立项和阶段确认” | 总控合并时更新 aige-guide；aige-scripting 补 physics.jump、camera.yaw、第三人称移动公式（前方 [−sin, 0, −cos]、右方 [cos, 0, −sin]） |

## 5. 04 §13.9.2 提示词复核

- 加“找不到时直接 throw new Error('找不到玩家 Hero')”：原提示词只说按 'Hero' 找，agent 习惯写 `if (!hero) return;`，运行时不报错、分数一直是 0，走不到“run_observe 拿到带文件:行的报错”（第 2、3 条标准会失败）。
- 加“不用走立项和阶段确认，中途不要停下来问我”：见第 4 节第 7 条。
- 其余步骤对照当前实现都可用（和 13.9.1 的自动化自测一一对应），吃掉的金币在画面里消失（main 6c08f90 的合批修复）。

## 6. 未完成项

| 项 | 原因 |
|---|---|
| WorkBuddy 对话验收（13.9.2、13.9.3）实跑 | 需要在 WorkBuddy 里装插件和 Skills，本车道不能改用户环境；由总控合并、更新 Skills 后执行 |
| 第 4 节第 1、2、4、5、6 条的引擎改动 | 涉及 run_input / run_eval / run_start / 游戏 UI，和其他车道的改动面重叠，或不是“小缺口”；写进报告留给合并后处理 |
| 示例里的动画、音效 | 只用基础形体，blank-3d 没有角色模型和音频资产；Animator / audio 的能力由 render 车道的 e2e 覆盖 |

## 7. 合并注意

- 改了共享接口 `packages/core/src/services.ts` 的 `PhysicsApi`（加 jump）和 `CameraApi`（加 yaw）：**其他车道如果有自己实现这两个接口的对象字面量（例如 wp-sim 的无头模拟），合并后类型检查会报缺成员**，补上即可（无头实现可照抄 headlessServices）。
- 其他共享文件只做了小改动：runtime/physics.ts、runtime/camera-rig.ts、editor-core/src/tables.ts（加 flushPending）、mcp/src/tools/scripts.ts（sdk_docs 两行文字）、sdk/types/index.d.ts、sdk/src/tables.ts、两个测试文件、docs/02、03、04（§9 两行、§13.9.2、新增 §13.9.3）、07（§8.2 moveTo 行、§9.2 一条）。

## 8. 给用户的验收步骤

1. `pnpm install && pnpm build`，然后 `node tools/e2e-thirdperson.mjs`：应输出“全部通过（43 项）”，最后打印测试项目目录，`.aige/e2e-thirdperson-*.png` 是截图。
2. 亲手玩：把 `examples/third-person-demo` 复制到项目目录，`node packages/cli/bin/aige.mjs open <目录>`，浏览器打开地址，点“运行”，在视口里点一下：WASD 移动、空格跳、右键拖动或 Q / E 转视角，吃完 5 个收集物走进绿色终点圈，左上角显示“完成 x.x 秒”。
3. 运行中打开“配表”面板，把 player 表的 jumpHeight 改成 2.5，再跳一下，跳得更高（不用重启）。
4. WorkBuddy 对话验收：在新对话里发 04 §13.9.3 的提示词（合并并更新 Skills 之后）。
