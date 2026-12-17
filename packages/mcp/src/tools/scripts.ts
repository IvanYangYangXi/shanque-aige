// 脚本闭环的 MCP 工具（docs/07 第 8 节）：script_check、run_input、run_eval，以及 sdk_docs(topic=sdk) 的内容。
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { CoreClient } from '../core-client';

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export interface ToolResult { content: Content[]; isError?: boolean; [k: string]: unknown }

export interface ToolContext {
  core: () => Promise<CoreClient>;
  ok: (data: unknown, next?: string[], extra?: { warnings?: string[]; txn?: string | null }) => ToolResult;
  wrap: <A>(fn: (a: A) => Promise<ToolResult>) => (a: A) => Promise<ToolResult>;
}

export const SDK_DOC = `# @aige/sdk（脚本 API，docs/04 第 13.2 节）

脚本放在 scripts/**/*.ts，只能从 '@aige/sdk' 导入（脚本之间可以用相对路径互相导入）。在文件顶层调用 defineComponent / defineSystem 就完成注册。
玩法 = 自定义组件 + 系统；游戏状态只能放在组件里（模块级变量热重载后会重置）。

## 组件
\`\`\`ts
import { defineComponent, defineSystem, t, input, events, debug, time, rng, Transform } from \"@aige/sdk\"; // 所有 API 都从 @aige/sdk 导入
export const Score = defineComponent('Score', { value: t.number(0, { min: 0 }) }, { label: '分数' });
\`\`\`
字段：t.number(默认, {label,description,min,max,step}) / t.string / t.bool / t.vec2 / t.vec3 / t.color('#rrggbb') / t.enum(['a','b'], 'a') / t.assetRef(kind) / t.assetMap(kind) / t.rowRef(table) / t.entityRef()；修饰 .optional() / .describe(text)。
组件名大驼峰、项目内唯一、不能和内置组件（Transform、Primitive、Model、Light、Camera、RigidBody、Collider、SkyLight）重名。给场景实体加组件用 scene_edit：{ "op": "update", "id": "…", "components": { "Score": {} } }。

## 系统
\`\`\`ts
defineSystem({
  name: 'PlayerMove', phase: 'logic',      // 只能用 'logic' 或 'post-logic'
  query: [PlayerMove, 'Transform'],        // entities = 同时有这些组件的实体
  after: ['Other'],                        // 可选 before / after
  init(world) {}, dispose(world) {},       // init 在运行开始和每次热重载后各调用一次：只做“没有才创建”的事
  update({ world, entities, dt }) {        // dt 固定 1/60
    for (const e of entities) {
      const [x, y] = input.axis2('move');  // x 向右，y 向上（W）为正
      const tr = e.get(Transform)!;
      tr.pos[0] += x * e.get(PlayerMove)!.speed * dt;
      tr.pos[2] -= y * e.get(PlayerMove)!.speed * dt;  // 前方是 -Z
    }
  },
});
\`\`\`
update 抛异常时只停用这个系统，报错带“文件:行”（run_observe 的 scriptErrors）；保存修改后自动热重载并恢复。

## 世界和实体
| API | 说明 |
|---|---|
| world.query([A, B]) | 同时有这些组件的实体 |
| world.find(nameOrId) | 第一个匹配的实体；找不到返回 undefined（用之前先判断） |
| world.findAll({ name?, tag?, components? }) | 多条件筛选 |
| world.spawn({ name, components: { Transform: { pos: [0,0,0] }, Primitive: { shape: 'sphere' } }, tags?, parent? }) | 立即创建 |
| world.destroy(e) / e.destroy() | 立刻从查询里消失，固定步结束时移除 |
| e.id / e.name / e.tags / e.alive | 只读 |
| e.get(C) | 组件数据本身（直接改就生效），没有时 undefined |
| e.add(C, partial?) / e.has(C) / e.remove(C) | |

## 配表（只读，docs/04 第 4 节；先用 table_query 看表结构）
| API | 说明 |
|---|---|
| tables.get(table, id) / tables.require(table, id) | 一行（冻结的对象）；不存在时 undefined / 抛错 |
| tables.rows(table) / tables.has(table, id?) / tables.names() | 全部行（按 id 排序）、是否存在、全部表名 |
| tables.version / tables.onChange(cb) | 数据版本；配表热更新回调（返回取消函数） |
| evalCurve(curve, t) | curve 列 [[t, 值], ...] 线性插值 |
配表运行中改动（table_write 或外部修改）立即生效：每次用时 tables.get，不要把行缓存到组件或模块变量里。组件字段引用配表行用 t.rowRef(表名)。

## 模块级对象（只能在系统的 init / update / dispose 里用）
| API | 说明 |
|---|---|
| time.dt / time.elapsed / time.frame | 固定步长、游戏秒数、固定步序号（不提供真实时间） |
| rng.next() / range(min,max) / int(min,max) / chance(p) / pick(arr) / fork(label) | 由 run_start 的 seed 决定，可复现 |
| input.axis2(a) / axis(a) / held(a) / pressed(a) / released(a) | 动作名见 settings/input.json；不存在时抛错 |
| 触屏（settings/input.json 的 touch 段） | 手机上自动显示虚拟摇杆（绑定 axis2 动作）和按钮（绑定 button 动作），值和键盘合并，脚本照常读 input.*。格式：{ enabled: 'auto' \| 'always' \| 'off', hand: 'right' \| 'left', autoHide, opacity, scale, controls: [{ type: 'stick' \| 'button', action, label?, side?: 'left' \| 'right', pos?: [距下角横, 竖], size? }] }；不写 controls 时自动生成（move → 左下摇杆，其他按钮动作 → 右下，只绑数字键的不生成）。推荐屏幕方向写在 project.json 的 orientation |
| input.pointer() / pointerRay() / pointerGround(y = 0) | 鼠标：视口像素坐标、从主相机出发的世界射线 { origin, dir }、和水平面 y 的交点（点地面建造 / 移动）；鼠标不在视口、无头模拟时为 null。鼠标左键是按键 Mouse0（在 input.json 里配成按钮动作） |
| input.setPointerLock(on) / pointerLocked() / pointerDelta() | 可选的视口鼠标锁定；锁定时指针位于中心，读取本固定步累计相对位移 [dx,dy]（右、下为正），未锁定时为 [0,0]。Esc 或失焦后点击视口重新获取；菜单打开时传 false |
| events.emit(type, data?) / events.read(type) | 事件保留两个固定步，每个系统每个事件只读到一次；type 写成“模块.事件” |
| debug.log / info / warn / error(...) / assert(cond, msg) | 写入运行日志，自动带“文件:行” |
| debug.watch(key, value) | 监视栏、run_observe.watches、run_eval 的 watches |
| debug.line(from, to, color?, seconds?) / debug.sphere(center, r, color?, seconds?) | 辅助线 |

## 运行时能力（docs/04 第 9.1 节；无头模拟里也能调用：不出声、存档存内存，物理查询用真实 Rapier，ui.cards / ui.dialog 的选择交给 Bot）
| API | 说明 |
|---|---|
| audio.play(clipGuid, { bus?, volume?, pitch?, loop?, at?: Vec3 或实体名 }) → handle.stop() | 音效、音乐；setBusVolume / getBusVolume / stopAll / setMuted |
| ui.screen('hud').set('gold', 120) / .set({ a, b }) / .get(k) / .show() / .hide() / .toggle() | 游戏界面（ui/<名字>.ui.json，用 ui_edit 搭；控件绑定 var:<变量> 或 entity:<实体> <组件>.<字段>）。按钮、动作栏、卡片、对话框被点击时发事件：events.read<{ screen, id, index? }>('aige.ui.click')。详见 sdk_docs(topic="ui") |
| ui.bar(id, { value, max, color?, label?, follow? }) / ui.text(id, text, o?) / ui.toast(text, s?) / ui.remove(id) / ui.clear() | 数值条、文字、提示 |
| ui.actionBar(id, slots, onUse?) / await ui.cards({ options }) / await ui.dialog({ text, buttons? }) | 动作栏、选择卡片、对话框（返回序号） |
| await save.get(key) / save.set(key, value) / save.delete(key) / save.list() | 存档（Web 版 IndexedDB） |
| physics.raycast(origin, dir, max?, filter?) / overlapSphere / overlapBox / move(entity, delta) / jump(entity, speed) / setPosition(entity, pos) | 物理查询；move 配合 CharacterController 组件（每个固定步只调用一次，重力由控制器处理）；jump 在落地时把竖直速度设成 speed（米/秒），跳跃高度 h 对应 speed = √(2·gravity·h） |
| scene.current() / await scene.load(path, { spawn?, keep? }) / scene.teleport(entity, spawnName 或坐标) / scene.onLoaded(cb) | 场景切换、传送（SpawnPoint、Portal 组件） |
| animation.setParam / trigger / play(entity, state) / state / onEvent / clips；defineAnimGraph({ name, initial, states, transitions }) | 动画图（Animator 组件的 graph 填名字） |
| camera.setAim(dir) / orbit(dyaw, dpitch) / shake(strength, seconds) / yaw() | CameraFollow 组件的相机；yaw() 是当前方位角（度），第三人称移动按相机朝向：前方 [-sin, 0, -cos]、右方 [cos, 0, -sin] |
| perf.tier() / setTier('auto' 或 'T0'～'T3') / onTierChange(cb) / settings() | 性能档位 |
内置组件：CameraFollow、Highlight、AudioSource、Animator、CharacterController、SpawnPoint、Portal、HudBar、Spline、RegionVolume。

## 寻路和区域（docs/04 第 6 节；先 navmesh_bake，运行中可用）
| API | 说明 |
|---|---|
| navigation.available | 是否已加载导航网格（没有时其他方法抛错） |
| navigation.findPath(from, to) / closestPoint(p) / randomPoint(center?, r?) | 路径点（含起终点），不可达返回 null |
| navigation.addAgent(e, { speed?, radius? }) / moveTo(e, target) / agent(e) / stop(e) / removeAgent(e) | 导航代理（群体避让），引擎每个固定步移动它的 Transform；agent(e).arrived 表示到达 |
| navigation.addObstacle(pos, r, h?) / removeObstacle(id) | 动态障碍 |
| events.read('aige.region.enter') / events.read('aige.region.exit') | RegionVolume 的进入 / 离开事件，数据 { region: { id, name, kind, label }, entity: { id, name }, frame } |
| regions.onEnter(cb) / regions.onExit(cb) | 同上的回调形式（在 init 里注册，dispose 里取消） |

## 指标和 Bot（docs/04 第 11.2、11.3 节；sim_run 无头模拟用）
| API | 说明 |
|---|---|
| metrics.count(name, n = 1, by?) / metrics.sum(name, value, by?) | 累计；by 是细分键，汇总给出各键占比（例如能力使用次数、伤害来源占比） |
| metrics.set(name, value) / metrics.observe(name, value) | 最后值 / 样本（汇总给分位数和分布） |
| metrics.finish(outcome, data?) | 本局结束（例如 'win' / 'lose'）；sim_run 收到后结束这一局；通关时间、死亡率由它统计 |
| defineBot({ name, think(bot), choose?(bot, req), init?, params?, description? }) | 文件顶层注册 Bot；bot.moveTo / attackNearest / keepDistance / moveAway / wander / hold / press / nearest / all / choose；只能通过 input.json 的动作操作游戏 |

## Web 扩展与账号（可选）
在系统 init 里用 const h = web.current()；无头返回 null。h.window 提供 DOM、localStorage、原生计时器等，h.container 挂 UI，h.canvas 为游戏画布，h.three / h.scene / h.camera() / h.object(id) 复用渲染器。dispose 释放监听和资源。任意 HTTP / WS 用 http.fetch(url, options) / http.socket(url)，真实时间 clock.now()，取消延时 const cancel = clock.after(ms, fn)。
用 cloud_settings({project:{enabled:true}}) 启用山雀云，再运行或构建：await auth.register(name,password) / login / guest() / current() / logout()；推荐 const file = await openSave(() => ({ gold: 10 })); file.data.gold++; file.changed() 自动保存，退出前 await file.flush()，dispose 时 file.dispose()。自行控制版本时 const s = await cloud.load('main'); await cloud.save(data, s.revision, 'main')，409 需重读。排行榜 leaderboard.submit(board,score) / top(board,limit) / me(board)，stats.track(metric,amount) / get()、rewards.checkIn()、achievements.unlock(id) / list()、profile.set(nickname,avatar) / get()、friends.add(id) / list() / remove(id)。以上均返回 Promise。完整示例选 farm-3d。自有兼容服务用 gameServices(base)。用 Node 24 启动构建目录的 server.mjs。

## 确定性脚本的裸全局限制（浏览器需求使用上面的扩展）
导入 @aige/sdk 以外的模块（three、node:*、DOM）；window / document / fetch 等全局；Math.random（用 rng）；Date.now / new Date() / performance.now（用 time）；setTimeout 等定时器（在组件里存倒计时）；eval / new Function；在函数里调用 defineComponent / defineSystem。console.* 和顶层 let / 可变对象给警告。
`;

const stepSchema = z.object({
  do: z.enum(['hold', 'press', 'wait', 'moveTo', 'key', 'pointer']),
  action: z.string().optional().describe('动作名（settings/input.json）；moveTo 默认 move'),
  value: z.union([z.boolean(), z.number(), z.tuple([z.number(), z.number()])]).optional().describe('hold 的值：axis2 写 [x, y]，axis 写数字，按钮不写'),
  seconds: z.number().min(0).optional().describe('游戏时间（秒），按 1/60 换算成固定步'),
  entity: z.string().optional().describe('moveTo：要移动的实体名或 ID'),
  to: z.union([z.string(), z.tuple([z.number(), z.number(), z.number()])]).optional().describe('moveTo：目标坐标或实体名 / ID'),
  tolerance: z.number().min(0).optional().describe('moveTo：到达距离，默认 0.3'),
  timeout: z.number().min(0).optional().describe('moveTo：超时秒数，默认 10'),
  code: z.string().optional().describe('key：KeyboardEvent.code，例如 KeyW'),
  also: z.record(z.string(), z.union([z.literal(true), z.literal('hold'), z.number(), z.tuple([z.number(), z.number()])])).optional()
    .describe('hold / moveTo：同时注入的其他动作。按钮写 true（本步第一个固定步按一下，例如跑动中起跳 {"jump":true}）或 "hold"（整段按住）；axis 写数字、axis2 写 [x, y]（整段保持）'),
  space: z.enum(['world', 'camera']).optional().describe('moveTo：world（默认，move 的 x → 世界 +X、y → 世界 -Z）；camera 按运行时 camera.yaw() 换算（第三人称、按相机朝向移动的角色用）'),
  world: z.tuple([z.number(), z.number(), z.number()]).nullable().optional().describe('pointer：鼠标指向的世界坐标（null = 移出视口）；之后一直保持到再次设置或整段结束。脚本里 input.pointerGround(y) 得到从主相机射向这一点的射线和 y 平面的交点（点在 y 平面上时就是这一点）'),
  pointer: z.tuple([z.number(), z.number(), z.number()]).nullable().optional().describe('任意步骤：这一步开始时先把鼠标指向这个世界坐标（等价于在前面加一步 { do: "pointer", world }），例如 { do: "press", action: "place", pointer: [x, 0, z] } 是点地面'),
});

export function registerScriptTools(server: McpServer, ctx: ToolContext): void {
  const { core, ok, wrap } = ctx;

  server.registerTool('script_check', {
    title: '检查脚本',
    description: '构建 scripts/**/*.ts 并做 lint 和类型检查，返回带文件和行列的诊断（error 在前）。有还没构建的改动会先构建；不写项目文件。errors 为 0 后再 run_start；运行中修改脚本会自动热重载。',
    inputSchema: {
      files: z.array(z.string()).optional().describe('只返回这些文件的诊断，例如 ["scripts/pickup.ts"]'),
      typecheck: z.boolean().default(true).describe('是否等类型检查（false 时 300ms 内返回）'),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const r = await (await core()).call('script.check', a, 60000);
    const next: string[] = [];
    if (r.errors > 0) { const d = r.diagnostics.find((x: { severity: string }) => x.severity === 'error'); next.push('按 diagnostics 修改 ' + d.file + ':' + d.line + '，再调用 script_check'); }
    else if (r.running) next.push('已热重载到运行中的游戏（build ' + r.build.id + '），用 run_input / run_eval 验证');
    else {
      if (r.unusedComponents.length) next.push('当前场景里还没有实体使用的组件：' + r.unusedComponents.join('、') + '，用 scene_edit 加上后再 run_start');
      next.push('用 run_start 运行，再用 run_observe 查看 scriptErrors');
    }
    const { unusedComponents: _u, running: _r, ...data } = r;
    return ok(data, next);
  }));

  server.registerTool('run_input', {
    title: '模拟输入',
    description: '向运行中的游戏注入动作序列（1～100 步，总时长 ≤ 120 秒游戏时间）。do：hold（按住按钮或让轴保持 value）、press（按一下）、wait、moveTo（闭环移动 entity 到 to，按 XZ 方向设置 axis2 动作，距离 ≤ tolerance 结束；space=camera 按相机方位角换算）、key（按住原始按键）、pointer（把鼠标指向世界坐标 world，seconds 默认 0；任意步骤也可以带 pointer 字段，脚本用 input.pointerGround / pointerRay 读取）。hold / moveTo 可以带 also 同时注入其他动作（例如按住移动的同时起跳）。执行期间屏蔽真实键盘鼠标；新的 run_input 会中止上一段。realtime=false 时不等真实时间连续执行固定步（页面在后台也能跑，结果可复现；run_start(paused=true) 或 run_control 暂停时也能推进，推进完保持暂停）。',
    inputSchema: {
      steps: z.array(stepSchema).min(1).max(100),
      realtime: z.boolean().default(true).describe('false：不等真实时间，连续执行固定步'),
      wait: z.boolean().default(true).describe('等整段执行完再返回'),
    },
  }, wrap(async (a) => {
    const r = await (await core()).call('run.input', a, 250000);
    const next: string[] = [];
    if (r.stalled) next.push('页面在后台被暂停：用 realtime=false 重试');
    if (r.paused) next.push('运行处于暂停状态：用 realtime=false 推进，或 run_control(pause=false) 继续后再用实时输入');
    if (r.newErrors > 0) next.push('执行期间新增 ' + r.newErrors + ' 条报错：用 run_observe(logsSince=' + r.sinceCursor + ') 查看');
    if (Array.isArray(r.steps) && r.steps.some((s: { status: string }) => s.status === 'timeout')) next.push('有步骤超时：用 run_eval 看实体位置，或者加大 timeout');
    next.push('用 run_eval 读取结果，或 run_observe(screenshot=true) 截图');
    const { sinceCursor: _s, ...data } = r;
    return ok(data, next);
  }));

  server.registerTool('run_eval', {
    title: '读取运行状态',
    description: '在运行中的游戏里求值一个只读 JavaScript 表达式（≤ 2000 字符）。可用：find(nameOrId) → 实体副本 { id, name, tags, alive, <组件名>: {…} }；get(nameOrId, 组件) → 组件数据；query(...组件) → 实体副本数组；count(...组件)；time { elapsed, frame }；input（各动作当前值）；events(type?)（最近 120 步的事件）；watches；metrics；tables.get / rows；camera { entity, yaw, pitch, position, forward }（只读，yaw 是脚本里 camera.yaw() 的值，pitch / position / forward 来自主相机）；Math（random 除外）、Object.keys/values/entries、JSON.stringify、Number、String、Array.isArray。可用简写箭头函数和 map/filter/find/some/every/reduce/slice/includes/indexOf/join/at/flat/toFixed 等只读方法；不能赋值、new、定义 function。例如 get(\'Player\',\'Score\').value、count(\'Coin\')、query(\'Coin\').map(e => e.Transform.pos)。',
    inputSchema: { expr: z.string().max(2000) },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => ok(await (await core()).call('run.eval', a))));
}
