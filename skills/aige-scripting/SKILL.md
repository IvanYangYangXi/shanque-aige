---
name: aige-scripting
description: 山雀-AI游戏编辑器（AIGE）的 TypeScript 玩法脚本规范和热重载自测流程。在山雀项目里新增或修改组件、系统、玩法逻辑、玩法模块、编辑器扩展，读配表、用音频/UI/存档/物理/寻路/场景切换/动画/相机等运行时 API，或者修复脚本报错时使用。不适用于 Unreal/UE、Unity 或其他引擎的脚本。
metadata:
  agent_created: "true"
---

# 山雀 · 脚本规范

先在当前 Agent 的工具列表和按需发现入口查找 `project_status`；缺少时按 aige-guide 第 0 节定位当前平台的连接方式。涉及 Supabase、云存档或云端授权时先按 aige-cloud 检查独立的云连接。

## 1. 写之前

1. 先调用 `sdk_docs(topic="sdk")`：脚本 API 全文和**当前项目** `settings/input.json` 里的动作名。组件字段（含内置组件和项目脚本、模块定义的组件）用 `sdk_docs(topic="components")`。不要凭印象写 API。
2. 玩法 = **自定义组件 + 系统**。没有“给单个实体挂脚本”的 Script 组件。游戏状态只能放在组件里（加上 rng、time、events）；模块级变量和闭包热重载后会重置。
3. 数值放进配表（`tables.get`），脚本里不写死；组件字段引用配表行用 `t.rowRef(表名)`。
4. 脚本放在 `scripts/**/*.ts`；`scripts/editor/**` 是编辑器扩展，不参与游戏编译。**禁止**修改引擎目录（包括引擎自带的 `modules/`）。

## 2. 规则（lint 会拦，`script_check` 报告）

| 规则 | 级别 | 拦截什么 | 改成 |
|---|---|---|---|
| aige/no-restricted-import | error | 除 `@aige/sdk`、project.json 声明的玩法模块、scripts/ 内相对路径以外的所有导入（three、`@dimforge/*`、`node:*`、`@aige/sdk/host`、`import()`、`require()`） | 引擎能力只从 `@aige/sdk` 取 |
| aige/no-dom | error | window、document、navigator、localStorage、fetch、WebSocket、Worker、requestAnimationFrame、globalThis、process、Buffer 等全局 | 原生扩展用 web.current()?.window；自有接口用 http.fetch / http.socket；无头返回 null |
| aige/no-math-random | error | `Math.random` 的任何写法 | `rng.next()` / `rng.range()` |
| aige/no-date-now | error | `Date.now`、无参数 `new Date()`、`performance.now` | `time.elapsed` |
| aige/no-global-alias | error | 把 Math、Date、performance 赋值给变量或当参数传 | 直接写 `Math.xxx` |
| aige/no-timers | error | setTimeout、setInterval、setImmediate、queueMicrotask、requestIdleCallback | 在组件里存倒计时，每步减 dt |
| aige/no-eval | error | eval、`new Function`、`Function()` | — |
| aige/define-at-top-level | error | 在函数或代码块里调用 defineComponent / defineSystem | 放到文件顶层 |
| aige/no-console | warning | `console.*` | `debug.log`（带文件行号） |
| aige/no-module-state | warning | 顶层 let / var，顶层用数组、对象、Map、Set 初始化的 const | 状态放组件里 |

诊断处理：语法错误、lint error、清单错误（组件或系统重名、和内置组件重名、phase 不合法、query 里有未定义的组件、顶层抛异常）会**阻止发布和热重载**，`run_start` 返回 SCRIPT_ERROR；类型错误和 warning 不拦，但本技能要求 `script_check` 的 errors 为 0、warnings 尽量为 0。

## 3. 写法示例

```ts
import { defineComponent, defineSystem, t, input, events, tables, Transform } from '@aige/sdk';

export const PlayerMove = defineComponent('PlayerMove', {
  speed: t.number(4, { min: 0, label: '移速' }),
});
export const Coin = defineComponent('Coin', {
  def: t.rowRef('coins'),                     // 数值放配表：coins 表的行 id
  radius: t.number(0.8, { min: 0 }),
});

defineSystem({
  name: 'PlayerMove', phase: 'logic', query: [PlayerMove, Transform],
  update({ entities, dt }) {
    const [x, y] = input.axis2('move');       // x 向右，y 向上（W）为正
    for (const e of entities) {
      const tr = e.get(Transform)!;           // get 可能返回 undefined
      const speed = e.get(PlayerMove)!.speed;
      tr.pos[0] += x * speed * dt;
      tr.pos[2] -= y * speed * dt;            // 前方是 -Z
    }
  },
});

defineSystem({
  name: 'Pickup', phase: 'logic', query: [Coin], after: ['PlayerMove'],
  update({ world, entities }) {
    const player = world.find('Player');
    if (!player) return;                      // find 的结果先判断再用
    const p = player.get(Transform)!.pos;
    for (const e of entities) {
      const c = e.get(Coin)!, q = e.get(Transform)!.pos;
      if (Math.hypot(p[0] - q[0], p[2] - q[2]) < c.radius) {
        const row = tables.get('coins', c.def);   // 每次用时 get，不要缓存到组件里
        events.emit('pickup.collected', { value: row?.value ?? 1 });
        e.destroy();
      }
    }
  },
});
```

## 4. SDK API（全部从 `@aige/sdk` 导入；详细签名以 `sdk_docs(topic="sdk")` 为准）

**组件和系统**

| API | 要点 |
|---|---|
| `defineComponent(name, fields, meta?)` | 大驼峰、项目内唯一、不能和内置组件重名；字段 `t.number / string / bool / vec2 / vec3 / color / enum / assetRef(kind) / assetMap(kind) / rowRef(table) / entityRef()`，修饰 `.optional() / .describe()` |
| `defineSystem({ name, phase, query, before?, after?, init?, update, dispose? })` | phase 只能是 `logic` / `post-logic`；dt 固定 1/60；同阶段按 before / after 排序，其余按文件路径和定义顺序；init 在运行开始和每次热重载后都会调用，只做“没有才创建”的事；update 抛异常只停用这个系统 |
| `world.query / find / findAll / spawn / destroy` | find 找不到返回 undefined；spawn 立即可查询；destroy 立刻从查询里消失 |
| `e.id / name / tags / alive / parent`，`e.get / add / has / remove / destroy` | get 返回组件数据本身，直接改就生效；parent 是父实体 ID（没有时为 null），子实体的 Transform 是相对父实体的本地坐标 |

**模块级对象**（只能在系统的 init / update / dispose 里用，顶层调用会抛错）

| API | 要点 |
|---|---|
| `time.dt / elapsed / frame` | 游戏时间，不提供真实时间 |
| `rng.next / range / int / chance / pick / fork(label)` | 由 `run_start` 的 seed 决定；新增一处随机用新的 fork label，不打乱已有序列 |
| `input.axis2 / axis / held / pressed / released` | 动作名见 `settings/input.json`，不存在时抛错；运行中改 input.json 立即生效 |
| 触屏（手机） | 不用改脚本：虚拟摇杆和按钮直接驱动 input.json 里的动作（axis2 / button），点画布等于 Mouse0 + 指针位置。要调整按钮就改 input.json 的 `touch.controls`（`{ type: 'stick' \| 'button', action, label?, side?, pos?, size? }`），只绑数字键的动作默认不生成按钮（界面上的快捷栏本身可以点） |
| `input.pointer() / pointerRay() / pointerGround(y = 0)` | 鼠标：视口像素坐标、从主相机出发的世界射线 `{ origin, dir }`、和水平面 y 的交点（点地面建造 / 点地面移动）。鼠标不在视口里、无头模拟（sim_run）时返回 null，所以要保留键盘操作，Bot 走键盘那套动作。鼠标左键是按键 `Mouse0`，在 input.json 里配成按钮动作（例如 `"place": { "type": "button", "keys": ["Mouse0"] }`） |
| `events.emit(type, data?) / events.read(type)` | type 写成“模块.事件”，`aige.` 开头留给引擎（例如 `aige.region.enter` / `aige.region.exit`）；每个系统每个事件只读到一次 |
| `debug.log / info / warn / error / assert / watch / line / sphere` | 日志自动带“文件:行”；watch 的值在 `run_observe` 的 watches 和 `run_eval` 里可读；line / sphere 在截图里可见 |

**配表**（只读；拿到的行是冻结的，配表热更新后要重新 get）

| API | 要点 |
|---|---|
| `tables.get(表, id)` / `tables.require(表, id)` | 不存在时 undefined / 抛错 |
| `tables.rows(表) / has(表, id?) / names() / version / onChange(cb)` | onChange 返回取消函数 |
| `evalCurve(curve, t)` | 曲线列 `[[t, 值], ...]` 线性插值 |

**运行时能力**（无头模拟里也能调用：不出声、存档存内存）

| 模块 | API |
|---|---|
| audio | `audio.play(clipGuid, { bus?, volume?, pitch?, loop?, at? })` → handle.stop()；`stopAll / setBusVolume / getBusVolume / setMuted`；组件 AudioSource |
| ui（界面文件） | 界面的样子在 `ui/<名字>.ui.json`（用 `ui_edit` 搭，见 aige-guide 的 references/ui.md）。脚本只做两件事：`ui.screen('hud').set('gold', 120)` / `.set({ a, b })` / `.get(k)` / `.show()` / `.hide()` / `.toggle()`；读点击 `for (const e of events.read<{ screen: string; id: string; index?: number }>('aige.ui.click')) { if (e.screen === 'hud' && e.id === 'pauseBtn') … }`（Button、ActionBar 格子和快捷键、Cards、Dialog 按钮都发这个事件）。组件字段能直接绑定（`entity:Player Health.current`）就不要每帧 set。值必须能 JSON 序列化；无头模拟里是空实现，不报错 |
| ui（代码式，旧） | `ui.bar(id, { value, max, ... }) / text(id, 文字, { x, y })（x、y 是百分比）/ toast / remove / clear / actionBar(id, slots, onUse?)`；`await ui.cards({ options })`、`await ui.dialog({ text, buttons? })` 返回序号；组件 HudBar。**安全区**：编辑器视口里运行时顶部有调试栏，游戏 UI 层整体从顶部 48 像素开始，百分比按剩下的区域算，所以 HUD 不会被挡住；独立运行和发布后没有这 48 像素。HUD 顶部留 2%～5% 的边距即可，不要为了避开调试栏把文字放到 y = 15% 以下 |
| save | `await save.get(key) / set / delete / list`（Web 版 IndexedDB） |
| physics | `physics.raycast / overlapSphere / overlapBox / move(entity, delta) / jump(entity, speed) / setPosition`；move 配合 CharacterController 组件，每个固定步只调用一次，返回 `{ grounded, moved, hits }`；`jump` 把竖直速度设成 speed（米/秒），跳跃高度 h 对应 speed = √(2·gravity·h)（gravity 取 CharacterController.gravity），着地判断用上一次 move 返回的 grounded |
| scene | `scene.current() / await scene.load(path, { spawn?, keep? }) / teleport(entity, spawnName 或坐标) / onLoaded(cb)`；组件 SpawnPoint、Portal |
| animation | `animation.setParam / getParam / trigger / play / state / onEvent / clips`；`defineAnimGraph({ name, initial, states, transitions })`，Animator 组件的 graph 填名字 |
| camera | `camera.setAim / orbit(dyaw, dpitch) / shake / yaw()`；组件 CameraFollow（mode topdown / thirdPerson）、Highlight。`yaw()` 是跟随相机当前的方位角（度，含鼠标右键拖动和 orbit），没有跟随相机时为 0 |
| perf | `perf.tier() / setTier('auto' 或 'T0'～'T3') / onTierChange(cb) / settings()` |
| navigation | 先 `navmesh_bake`；`navigation.available / findPath / closestPoint / randomPoint / addAgent / moveTo / agent / stop / removeAgent / addObstacle / removeObstacle`；`regions.onEnter / onExit`（RegionVolume） |

**2D**（2D 项目或场景里有 2D 组件时可用；完整说明 `sdk_docs(topic="2d")`）

| 模块 | API |
|---|---|
| physics2d | `physics2d.move(e, dx 或 [dx, dy])` → `{ grounded, ceiling, wall, moved, hits, vy }`（配合 CharacterController2D + Collider2D，每个固定步调用一次，传这一步的位移 = 速度 × dt，重力、斜坡、单向平台由引擎处理）；`jump(e, speed)`（跳高 h 对应 speed = √(2·gravity·h)）、`dropThrough(e, 秒)`（↓ + 跳 从单向平台落下）、`grounded / velocity / setVelocity / applyImpulse / setPosition`；查询 `raycast(origin, dir, max?, { exclude })`、`overlapBox / overlapCircle`（Tilemap 的碰撞属于 Tilemap 实体） |
| sprites | `sprites.play(e, 片段, restart?) / stop / clip / finished / setFrame / flip(e, x?, y?)`；片段在 SpriteAnimator.clips 里；帧事件 `events.read('aige.sprite.event')` → `{ entity, clip, event, frame }`，非循环片段播完 `aige.sprite.end` |
| tilemap | `tilemap.get(map, x, y, layer?)`（空 = -1）/ `set(map, x, y, tile, layer?)`（-1 擦除，碰撞和画面即时更新）/ `fill / cellAt(map, [x, y]) / cellCenter / tags(map, tile) / find(map, tag)`；图块的标签（hazard、coin……）在图块集里定义，用标签判断，不要写死图块序号 |
| camera2d | `camera2d.follow(e) / setZoom / zoom / shake(强度, 秒) / position / moveTo`；组件 Camera2D（跟随、死区、范围、像素对齐） |

2D 坐标：XY 平面，+Y 向上；Transform.rot 只用 Z。组件 Sprite、SpriteAnimator、Tilemap、Camera2D、Parallax、RigidBody2D、Collider2D、CharacterController2D 都从 `@aige/sdk` 导出。参考模板 `platformer-2d` 的 `scripts/game.ts`（加速度、土狼时间、跳跃缓冲、松键减速、踩头）。

**指标和 Bot**（无头模拟 `sim_run` 用，详见 `sdk_docs(topic="sdk")` 的“指标和 Bot”一节）

| API | 要点 |
|---|---|
| `metrics.count / sum(name, value, by?) / set / observe / finish(outcome)` | finish('win' / 'lose') 结束一局；by 是细分键，汇总给出占比 |
| `defineBot({ name, think(bot), choose?(bot, req), params? })` | 文件顶层注册；只能通过 input.json 的动作操作游戏；`aige.` 前缀留给内置 Bot。一个 think 里可以同时 `bot.moveTo(…)` 和 `bot.press('jump')`；按相机朝向移动的角色用 `bot.moveTo(目标, { space: 'camera' })` |

**第三人称和平台跳跃的写法**（参考引擎的 examples/third-person-demo）

- 按相机朝向移动：`const yaw = camera.yaw() * Math.PI / 180; const [ix, iy] = input.axis2('move');` 前方 = `[-sin(yaw), 0, -cos(yaw)]`、右方 = `[cos(yaw), 0, -sin(yaw)]`，世界速度 `vx = (cos(yaw)·ix − sin(yaw)·iy)·speed`、`vz = (−sin(yaw)·ix − cos(yaw)·iy)·speed`，再 `physics.move(e.id, [vx·dt, 0, vz·dt])`。角色朝向 `tr.rot = [0, atan2(vx, vz) 换成度, 0]`。
- 跳跃：`input.pressed('jump')` 时不要直接判断“当前着地”，要做**跳跃缓冲**（按下后 0.1～0.15 秒内落地仍起跳）和**土狼时间**（走出平台边缘 0.1 秒内仍可起跳），否则落地前一帧按的跳跃会被吞掉，自动测试里 `moveTo` 刚到达就 `press jump` 也会失败。两者都放组件里倒计时，参数放配表。
- 地面加减速、空中保留惯性（没有输入时不清零水平速度），手感更好，也让串行的 `run_input` 更稳。
- 掉出关卡（y < −10）时 `physics.setPosition` 回到复活点并清零速度。

## 5. 玩法模块（project.json 的 `modules`）

- 先看 `project_create` 的 modules 参数说明。新建时传内置包名数组，依赖自动解析。已有项目调用 `module_manage`，按 [规则与组合示例](references/rules.md) 先预览再应用。用 `script_check` 确认。状态机、延时、冷却、回放、任务、卡牌、交易、格子和计分也见该文。脚本用包名导入，未声明的模块会被 aige/no-restricted-import 拦截。
- 状态切换、计数条件、连锁事件和多阶段回合先读 [玩法规则与预演](references/rules.md)。用 `editor_command` 的 rules.preview 对成功、条件不足、重复输入分别预演，再把同一规则交给项目系统。动画过渡仍用动画图。
- 模块的组件和系统和项目脚本一样进 `sdk_docs(topic="components")`、scene_edit 校验和报错定位（报错文件显示为 `@aige/mod-xxx/src/…`）。
- 要改模块行为：优先在项目脚本里加系统或改配表；必须改模块代码时，把模块复制到项目里（例如 `modules/ability/`），project.json 改成 `"./modules/ability": "local"`，**禁止**改引擎目录里的模块。

## 6. 编辑器扩展（`scripts/editor/**/*.ts`）

- 先查已有插件和 `editor_command(list=true)`。新增自动化工具时优先用 `registerCommand` 返回结构化结果，默认不加面板。确认需要手动选点、连续调参或对比预览时，再让交互界面复用同一套逻辑。
- 从 `@aige/editor-sdk` 导入：`registerInspector`、`registerPanel`、`registerGizmo`、`registerTool`、`registerCommand` / `registerMenu`、`registerImporter`。可以用 DOM，不做脚本 lint；保存后编辑器热加载。
- 命令用 `editor_command(list=true)` 列出、`editor_command(id=…, args=…)` 执行；命令里 `ctx.edit(label, ops)` 的场景修改是可撤销事务。
- `registerImporter({ id, label, extensions: ['.csv'], import(text, ctx) })`：资产流水线认不出的格式（例如关卡数据 .csv）按扩展名交给它。用户 `asset_import` 这种文件或把它放进 `assets/_inbox/` 时，import 收到文件文本和 `ctx.file`，用 `ctx.edit` 摆实体或 `ctx.call('table.write', …)` 写配表；返回值出现在 `asset_import` 结果的 `extImported` 里，原始文件移到 `assets/data/`。需要编辑器页面打开。

## 7. 改完之后的闭环

1. 调用 `script_check`：errors 为 0 才继续，按 diagnostics 的“文件:行”和规则名修改；`typecheck: false` 可以先快速看构建和 lint。
2. 新组件要加到实体上：`script_check` 的 hints 会列出场景里还没用上的组件，用 `scene_edit` 的 update（`"components": { "Coin": {} }`）加上。
3. `run_start`，然后按 aige-debug-loop 技能验证（`run_observe` 的 scriptErrors → `run_input` → `run_eval`）。

## 8. 热重载

- 运行中保存脚本会自动构建并在两帧之间热重载（约 0.5 秒内），**不要为了生效而 run_stop**。日志出现“脚本已热重载：build N …”即生效；构建失败时游戏继续跑旧版本，错误进日志。
- 保留：实体和组件数据、物理状态、rng 状态、time、未读事件、watch 的值。重置：模块级变量和闭包；init 会再执行一次。
- 组件结构变了：新增字段填默认值；删除字段直接删；字段类型变了或 enum 当前值不在选项里重置为默认值（warn）；删除的组件数据留在实体上不再被处理。新增组件不会自动加到已有实体上（用 scene_edit 加，或脚本里 `e.add`）。
- 因为报错被停用的系统在下一次热重载成功后恢复；需要从干净状态开始时才 `run_stop` 再 `run_start`。
- 配表（`table_write` 或外部修改）运行中立即替换数据，保留游戏状态；脚本要每次 `tables.get` 才能拿到新值。
## 山雀云（可选）
先用 `cloud_settings` 读取当前游戏。需要账号、存档、排行榜时传 `project: { enabled: true }`；只传需要调整的字段。mode=inherit 继承本机默认、standalone 随包启动、remote 指向自有服务根地址。保留已有 gameId；同一项目重建不要改 ID。开启后重新启动试玩或构建。不要往配置和脚本里填密钥。
在系统 init 内确认 web.current() 非空，再用 auth.current() 或 auth.guest()；openSave(() => ({coins:0})) 返回的对象在改动后调用 changed()，退出前等待 flush()，dispose 时释放。排行榜用 leaderboard.submit / top / me，签到用 rewards.checkIn()。详细签名查 sdk_docs(topic="sdk")。真实时间 clock.now() / clock.after(ms, fn)。预置不适用时可改用自有服务。无头模拟只测试纯逻辑，登录与同步在浏览器验证。
