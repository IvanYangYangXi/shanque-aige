---
name: aige-debug-loop
description: 山雀-AI游戏编辑器（AIGE）的“运行、观察、修复”调试闭环，以及无头模拟验证数值。在山雀项目里需要试玩验证、排查运行时报错或行为异常、暂停单步查看、自动测试关卡，或者用 Bot 跑数值平衡时使用。不适用于 Unreal/UE 或其他引擎的调试。
metadata:
  agent_created: "true"
---

# 山雀 · 调试闭环

先在当前 Agent 的工具列表和按需发现入口查找 `project_status`；缺少时按 aige-guide 第 0 节定位当前平台的连接方式。涉及 Supabase、云存档或云端授权时先按 aige-cloud 检查独立的云连接。

## 本地编辑器后台

制作或修改游戏时，尽早打开目标工程的山雀编辑器，复用已有窗口。让用户在视口看到改动和试玩过程。交付前用 `project_status` 核对当前场景和 `editorPages[].visible`，确认实际画面后保留窗口。无头模拟可以补充验证。用户明确要求无头运行时遵从其选择。

在会随任务清理子进程的环境里，不要用一次性命令 `aige open` 托管调试。CLI 的 `--detach` 不能保证子进程在宿主回收后存活。优先复用项目已在线的 Core。否则由桌面端或常驻进程管理器保持 `aige launcher` 和 `aige core --project "<项目目录>" --idle-exit 0 --log-file` 运行，复用项目原端口，不要重复拉起。空闲退出设置只影响 Core 自己的计时器。

若默认启动器属于另一份引擎，给当前构建的常驻启动器指定独立端口，同时在直接启动 Core 的进程环境设置相同的 AIGE_LAUNCHER_PORT。不要停止其他项目使用的启动器。

启动命令返回后，另一次检查启动器的 /api/ping 和编辑器连接。在线时从后台状态重启并验证同一页面重新连上。离线时先恢复独立启动器，再点启动后台。若再次退出，核查项目 .aige/core.log 与宿主进程记录，不要仅凭断线认定崩溃原因。

## 1. 行为验证闭环

1. **运行**：`script_check` 的 errors 为 0 后调用 `run_start`。
   - `seed`：需要可复现时固定种子。
   - `paused: true`：启动后停在第 0 帧（返回 `paused: true, frame: 0`）。确定性回放、逐位对比两遍结果时用它：之后全部用 `run_input(realtime=false)` 推进（推进完保持暂停），同种子同输入两遍的状态（含位置）完全相同；要实时玩时 `run_control(pause=false)`。暂停中发实时 `run_input` 会立即返回 `paused: true` 和提示。
   - `mode`：`viewport`（默认，编辑器视口内运行，需要编辑器页面打开）/ `window`（独立窗口，干净的运行时，更接近发布后）/ `browser`（返回播放器 url，打开后开始运行）。三种方式后面的工具用法相同。
   - 返回 `build`（脚本版本、系统数、组件数）和 `actions`（input.json 里的动作名）。返回 SCRIPT_ERROR 时按 details 修改后重试。
2. **先看报错**：`run_observe`。先看 `scriptErrors`（每条有 file、line、col、system、message、count、systemDisabled），有就按“文件:行”修改脚本；保存后自动热重载，**不要 run_stop**；再 `run_observe` 确认 scriptErrors 为空。
   - 日志增量读取：记下返回的 `logCursor`，下次传 `logsSince`。
   - 状态快照：`state: { names: ["Player"], components: ["Transform"] }`。
   - `watches` 是脚本 `debug.watch` 的最新值；运行中还会返回 `frameTime`（最近约 10 秒的帧时间）。
3. **注入操作**：`run_input` 的 steps（1～100 步，总时长 ≤ 120 秒游戏时间）：
   - `{ "do": "moveTo", "entity": "Player", "to": "Coin_1" }`（闭环走到目标，tolerance 默认 0.3，timeout 默认 10 秒；实体和目标按世界坐标算，预制体实例里的子实体也行）
   - 按相机朝向移动的角色（第三人称，脚本用 `camera.yaw()` 换算方向）加 `"space": "camera"`：按当前相机方位角换算输入，转过视角也能走到；默认 `"world"` 是俯视映射（x → +X、y → −Z），只适合不随相机转的操控
   - 同时按多个动作用 `also`：`{ "do": "hold", "action": "move", "value": [0, 1], "seconds": 0.6, "also": { "jump": true } }` 是跑动中起跳（按钮写 true 只在第一个固定步按一下，写 "hold" 整段按住；轴写数字或 [x, y] 整段保持）。串行的 hold → press 在起跳那一步 move 是 0，平台跳跃要用 also
   - `{ "do": "hold", "action": "move", "value": [1, 0], "seconds": 1 }`、`{ "do": "press", "action": "attack" }`、`{ "do": "wait", "seconds": 0.5 }`、`{ "do": "key", "code": "KeyE", "seconds": 0.2 }`
   - 鼠标指向：`{ "do": "pointer", "world": [x, y, z] }` 把鼠标指向世界坐标（一直保持到再次设置或整段结束），脚本的 `input.pointerGround(y)` 读到的就是这一点；任意步骤也可以带 `"pointer": [x, y, z]`，点地面写成 `{ "do": "press", "action": "place", "pointer": [x, 0, z] }`（place 是 input.json 里配成 Mouse0 的动作）
   - 需要可复现或页面可能在后台时用 `realtime: false`。返回 `stalled` 时改用 realtime=false 重试；某步 `timeout` 时用 `run_eval` 看位置或加大 timeout；`newErrors > 0` 时用 `run_observe(logsSince=…)` 看新报错。
4. **读结果**：`run_eval` 求值单个只读表达式，例如 `get('Player','Score').value`、`count('Coin')`、`query('Coin').map(e => e.Transform.pos)`、`events('pickup.collected').length`、`input.move`、`watches`、`time.frame`。
   - 可用名字：find、get、query、count、time、input、events、watches、metrics、tables.get / rows、camera、Math（random 除外）、JSON.stringify 等；可以用箭头函数和 map / filter / reduce 等只读方法。
   - `camera` 是运行时相机（只读）：`{ entity, yaw, pitch, position, forward }`，yaw 就是脚本里 `camera.yaw()` 的值（验证转视角、按相机换算方向时读它），pitch / position / forward 来自主相机。
   - 不能赋值、new、定义 function：EVAL_REJECTED 时按 details 改写；EVAL_FAILED 时检查实体名和组件名。
5. **留证据**：`run_observe(screenshot=true)` 截图。
6. **修复**：改脚本（热重载）、`table_write` 改配表（运行中立即生效）、`scene_edit` 改场景（下次 `run_start` 生效），然后回到第 2 步。
7. 验证完 `run_stop`（运行的是场景副本，停止后编辑数据不变）。

**同一个问题最多修 3 轮。** 3 轮后还没解决，就停下来，向用户汇报：现象、证据（run_observe 的报错原文和“文件:行”、run_eval 结果、截图）、已经尝试过的办法、怀疑的原因。

汇报修复结果时写清：改了哪些文件、报错原文（文件:行）、怎么修的、验证证据（run_eval 的结果和截图）。

## 2. 暂停、单步和可视化

`run_control`（需要先 `run_start`，只影响这次运行，不改项目数据）：

| 参数 | 用途 |
|---|---|
| `pause: true / false` | 暂停 / 继续 |
| `step: N` | 暂停并推进 N 个固定步（1/60 秒），配合 `run_eval` 逐帧看状态 |
| `timeScale` | 0.05～10 倍速：慢放看动作，快进等结果 |
| `colliders: true`、`triggers: true` | 显示碰撞体和触发区，再截图检查“打不中”“进不去” |
| `tier: "T0"～"T3" / "auto"` | 切性能档位（性能问题交给 aige-render-perf） |

脚本里的调试手段：`debug.watch(key, value)`（run_observe.watches、编辑器监视栏）、`debug.log`（带文件行号）、`debug.line / sphere`（截图里可见）。

## 3. 数值验证（无头模拟）

1. 先 `sim_run(action="bots")` 看有哪些 Bot（内置 aige.idle、aige.wander、aige.seek、aige.fight，加上项目用 defineBot 注册的）和参数。
2. `sim_run`：`runs`（默认 10，平衡验证用 100）、`seed` 或 `seeds`、`duration`（每局最长游戏秒数，默认 120）、`bot: { name, params }`、可选 `metrics`（从事件派生指标，不用改脚本）、`end`（额外结束条件）、`watches`。
3. 返回 job：`job_status(job_id, wait_ms=30000)` 取结果，或 `sim_run` 直接带 `wait_ms`。
4. 读 summary：`outcomes`（各结局次数、比例、用时分布）、totals / values 的分位数、`shares`（细分占比）、`scriptErrors`（有就先修脚本再看指标）、`speed`。完整结果在返回的 report 文件里。
5. 汇报关键指标和目标区间的对比（例如死亡率、通关时间、各能力的伤害占比），给出调参建议；用 `table_write` 调整后**用同样的种子**再跑一轮，对比前后变化。
6. 超过一半是 timeout：检查脚本是否调用 `metrics.finish`、`end` 参数或 Bot 策略。

`job_status` 不传 job_id 列出最近的任务；`cancel: true` 取消。同类任务正在跑时再发起会返回 BUSY。

## 4. 常见情况

| 现象 | 先查什么 |
|---|---|
| 角色不动 | `run_eval` 看 `input` 里动作值；实体是否有系统 query 的全部组件；`scriptErrors` 里系统是否被停用；动作名是否和 `run_start` 返回的 actions 一致 |
| 改了没生效 | `script_check` 是否有 error（构建失败时运行的是旧版本）；日志里有没有“脚本已热重载”；改的是场景数据时要重新 `run_start` |
| 敌人或代理卡住 | 是否 `navmesh_bake` 过、是否过期（`project_validate` 报“导航网格已过期”）；刷怪点是否在导航网格上（`navigation.closestPoint`） |
| 打不中 / 进不去触发区 | `run_control(colliders=true, triggers=true)` 截图；碰撞体 sensor、尺寸和偏移 |
| 掉出地面 | 地面有没有 Collider；大场景地形高度场是否已加载（看位置所在区块） |
| 同种子结果不一样 | 是否 `run_start(paused=true)` 起步、`run_input` 是否都用了 realtime=false（实时帧数不固定，位置会有 1e-4 米级差别）；脚本有没有绕过 rng / time（lint 会报） |
| 跑动中跳不起来 / 自动测试在平台边掉下去 | `run_input` 用 `also` 同时按移动和跳跃；脚本是否做了跳跃缓冲和土狼时间（aige-scripting） |
| 转过视角后 moveTo 走偏 | 角色按相机朝向移动时 moveTo 要加 `space: "camera"`；`run_eval('camera.yaw')` 看当前方位角 |
| HUD 被挡住或位置和发布后不一样 | 编辑器里游戏 UI 从顶部 48 像素开始（调试栏的安全区），发布后没有；不要把 HUD 往下挪来躲调试栏 |
| 数值改了没效果 | 脚本是否把配表行缓存到了组件或模块变量里（应每次 `tables.get`） |
## 自定义模拟验收

`sim_run` 可传 targets 数组（1～32 项）。每项包含 source、name 和至少一个边界 min / max，边界包含等号。outcomes 以次数除以总局数，范围 0～1。totals 用每局累计值的均值（漏报局计零），values 用每局终值均值（缺局会失败），samples 用全部采样均值。数值使用 summary 的精度。缺失的自定义结局或指标按未观测处理，内置 timeout、error 未出现按零次。

如果脚本已经上报指标，省略 metrics 参数，不能传指标名称数组。仅从事件派生指标时传 metrics 对象数组。

例如每局结束上报余额 cash 后，可传 `targets: [{"source":"values","name":"cash","min":0,"max":100}]` 检查平均余额。若要求每局都不破产，请另行上报破产次数或检查逐局数据。查看 job.result.assessment 的 pass、clean 和 checks。脚本或模拟错误会导致整体不通过。
