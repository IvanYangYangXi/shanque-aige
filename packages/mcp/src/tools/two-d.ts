// MCP 工具：tilemap_edit（docs/07 第 3.12 节）和 sdk_docs(topic="2d") 的内容。server.ts 里一行注册：registerTwoDTools(server, { core, ok, wrap })。
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolContext } from './scripts';

const F = '\x60\x60\x60';
export const TWO_D_DOC = String.raw`# 2D 游戏（project.json "dimension": "2d"）

## 坐标和单位
- XY 平面：+X 向右、+Y 向上；Z 只用于排序（越大越靠前）。单位仍是米；project.json 的 pixelsPerUnit（默认 32）= 1 米多少像素，决定精灵的自动尺寸、相机像素对齐和编辑器网格吸附。
- 旋转只用 Transform.rot 的 Z（度）。编辑器打开 2D 项目时视口是正交 2D 视图（中键 / 右键拖动平移、滚轮缩放）。

## 组件（字段表见 sdk_docs(topic="components")，分类“2D”“2D 物理”）
| 组件 | 用途 |
|---|---|
| Sprite | 贴图或图集里的一帧：texture、grid [列, 行]、frame、size（[0,0] 按像素 / pixelsPerUnit）、pivot（[0.5, 0] 底边中点）、color、opacity、flipX / flipY、sortingLayer（background < back < default < front < foreground）、order |
| SpriteAnimator | 帧动画片段 clips: [{ name, frames: [帧序号], fps, loop, events: [{ frame, name }] }]、clip（默认片段）、playing、speed |
| Tilemap | 图块地图：tileset（图块集 GUID）、cellSize（每格米数，默认 [1,1]）、layers（多个图层，稀疏存储）。用 **tilemap_edit** 修改，不要手写 rows |
| Camera2D | 正交相机：height（竖直视野米数）、zoom、follow（跟随实体）、offset、smoothing、deadZone、bounded + min / max（限制范围）、pixelSnap、main |
| Parallax | 视差：factor [x, y]（1 = 随世界，0 = 固定在屏幕，0.3 = 远景） |
| RigidBody2D | 2D 刚体：fixed / dynamic / kinematic、mass、gravityScale、lockRotation、ccd |
| Collider2D | box / circle / capsule / polygon（points 凸多边形）、size、offset、friction、restitution、sensor、oneWay（单向平台，只支持 box） |
| CharacterController2D | 2D 角色控制器：gravity、maxFallSpeed、maxSlope、snapToGround、skin。配合 Collider2D（box 推荐，offset 让轴心在脚底）；斜坡上横向速度不打折 |
| Joint2D | 2D 关节：type（fixed 固定 / revolute 转轴 / spring 弹簧 / prismatic 滑轨 / rope 绳索）、target（另一个实体，空 = 世界固定点）、anchor（本实体本地锚点）、targetAnchor（目标的本地锚点；没有目标时是相对本实体锚点的世界偏移）、axis、limitsEnabled + limits、length、stiffness、damping、motorSpeed、collideConnected。本实体通常是 dynamic 刚体 |

## 图块集（assets/tilesets/<名字>.tileset.json，资产类型 tileset）
${F}json
{ "format": "aige.tileset/1", "texture": "<贴图 GUID>", "tileSize": [16, 16], "columns": 8, "count": 32, "margin": 0, "spacing": 0,
  "collide": "solid", "tiles": { "8": { "collide": "oneway", "tags": ["platform"] }, "12": { "collide": "none", "tags": ["coin"] }, "20": { "shape": "slopeRight" } },
  "rules": [{ "name": "grass", "template": "16", "tiles": [16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31] }] }
${F}
- 图块序号从 0 开始，从左到右、从上到下。collide：solid（实心）、oneway（单向平台：从下面能跳上来）、none（不碰撞，装饰）。tags 给脚本 tilemap.find / tilemap.tags 用。
- shape（每格碰撞形状，格子本地 0～1）：full（默认）、slopeRight（往右升高的 45° 斜坡）、slopeLeft、halfTop、halfBottom，或凸多边形 [[x, y], ...]。
- rules（规则图块 / 自动拼接）：template "16" 看上下左右（掩码 上 1、右 2、下 4、左 8，tiles 按掩码 0～15 排）；"47" 看 8 邻接（角只在相邻两边都相连时算，规整后 47 种，tiles 按掩码从小到大排）；variants: { "<槽位>": [[图块, 权重], ...] } 随机变体。规则里的图块就是“同一种地形”。
- Tilemap 参与碰撞的图层（layer.collide=true）按每格的 collide 自动生成碰撞体：整格合并成矩形、半格按行合并、斜坡 / 自定义形状是凸多边形；运行中 tilemap.set 改图块，下一个固定步碰撞就更新。

## tilemap_edit 操作（一次调用 = 一个可撤销事务）
| op | 参数 | 说明 |
|---|---|---|
| set | layer?, cells: [[x, y, 图块], ...], random?, seed? | 逐格设置；图块 -1 或 null 擦除；给了 random 时每格按权重随机 |
| fill | layer?, rect: [x0, y0, x1, y1], tile 或 random: [[图块, 权重], ...], seed? | 矩形填充（含两端）；tile -1 擦除；random 是随机笔刷（按坐标确定，重画结果不变） |
| rule | layer?, rule: 规则名, cells?: [[x, y], ...], rect?, erase? | 规则图块：画（或擦除）一种地形，这些格子和周围 8 邻接按掩码自动选图块 |
| erase | layer?, rect? / cells? | 擦除矩形或格子；都不写清空整个图层 |
| flood | layer?, at: [x, y], tile, bound? | 油漆桶：和 at 相连、图块相同的格子（范围是现有格子的包围盒外扩 bound 格） |
| layer | action: add / remove / update / move, name, set?: { name, z, collide, visible, tint }, index? | 图层管理 |

格子 (x, y) 覆盖 Tilemap 实体本地 [x·宽, (x+1)·宽) × [y·高, (y+1)·高)：例如地面顶面在 y=0 时，地面格子是 y=-1。layer 不写表示第一个图层。

## 存储格式（diff 友好）
${F}json
"layers": [{ "name": "ground", "z": 0, "collide": true, "visible": true, "tint": "#ffffff",
  "rows": { "y2": "4: 8 8 8", "y-1": "-10: 1 1 1 1 1 . . 1 1 1" } }]
${F}
每行一个键 y<行号>（按 y 从大到小），值 "<起始 x>: 图块 图块 ..."，"." 是空格子。改一格只改一行。

## 脚本 API（physics2d、sprites、tilemap、camera2d，都从 @aige/sdk 导入）
| API | 说明 |
|---|---|
| physics2d.move(e, [dx, dy] 或 dx) → { grounded, ceiling, wall, moved, hits, vy } | 2D 角色控制器移动（这一步的位移 = 速度 × dt），重力、斜坡、单向平台由引擎处理 |
| physics2d.jump(e, speed) / dropThrough(e, 秒) / grounded(e) | 起跳；从单向平台落下（按下 + 跳）；是否着地 |
| physics2d.raycast(origin, dir, max?, { exclude }) / overlapBox(center, half) / overlapCircle(center, r) | 查询（返回实体 ID；Tilemap 的碰撞属于 Tilemap 实体） |
| physics2d.velocity / setVelocity / applyImpulse / setPosition | 动态刚体和角色 |
| sprites.play(e, 片段, restart?) / stop / clip / finished / setFrame / flip(e, x?, y?) | 帧动画；帧事件 events.read('aige.sprite.event') → { entity, clip, event, frame }，非循环片段播完 'aige.sprite.end' |
| tilemap.get(map, x, y, layer?) / set(map, x, y, tile, layer?) / fill / cellAt(map, [x, y]) / cellCenter / tags(map, tile) / find(map, tag) | 读写图块（-1 = 空），运行中修改即时生效（碰撞 + 画面） |
| camera2d.follow(e) / setZoom / zoom / shake(强度, 秒) / position / moveTo | 2D 相机 |
| events.read('aige.collision2d.enter' / 'aige.collision2d.exit') → { a: { id, name }, b: { id, name }, sensor, frame } | 2D 碰撞事件：碰撞体开始 / 结束接触（实心之间、触发器重叠、和 Tilemap 的接触都算；a、b 按 ID 排序，同一对只发一次） |
| collisions2d.onEnter(e 或 null, fn) / onExit / onStay；collisions2d.other(ev, self) | 碰撞回调（停留只有回调）；返回取消订阅函数 |
| physics2d.contacts(e) | 当前接触的实体 ID |

例：玩家碰到金币（Collider2D sensor）就收集
${F}ts
for (const h of events.read<{ a: { id: string }; b: { id: string } }>(COLLISION2D_ENTER)) {
  const other = world.find(collisions2d.other(h, player) ?? '');
  if (other?.get(Coin)) { /* 加分 */ world.destroy(other); }
}
${F}

无头模拟（sim_run）里 2D 物理、帧动画、Tilemap 和相机跟随照常运行。

## 模板
project_create(template="platformer-2d")：2D 平台跳跃（规则图块地形、斜坡、单向平台、转轴关节摆锤、碰撞事件收金币、巡逻的史莱姆、终点、HUD、配表参数、Bot 通关）。

## 编辑器
- Tilemap 面板：调色板单选图块；Ctrl+点击把多个图块加进随机笔刷（再点权重 +1，Alt+点击移出）；“规则图块”一栏选规则后笔刷 / 矩形 / 橡皮按规则自动拼接。
- Details 面板 SpriteAnimator 的“编辑动画…”：片段列表、从图集选帧、拖动排序、fps、循环、帧事件、预览播放；每次修改一个可撤销事务。MCP 改片段用 scene_edit：{ op: "update", id, set: { "components.SpriteAnimator.clips": [...] } }。
- 精灵按贴图 + 排序层 + 混合模式合批（InstancedMesh），几千个动画精灵的 Draw Call 只随贴图数增长。
`;

const cell3 = z.tuple([z.number().int(), z.number().int(), z.number().int().nullable()]);
const rect = z.tuple([z.number().int(), z.number().int(), z.number().int(), z.number().int()]);

export function registerTwoDTools(server: McpServer, ctx: ToolContext): void {
  const { core, ok, wrap } = ctx;
  server.registerTool('tilemap_edit', {
    title: '编辑 Tilemap',
    description: '编辑 2D 场景里的 Tilemap（图块地图）：逐格设置、矩形填充、规则图块自动拼接、随机笔刷、擦除、油漆桶、图层增删改、换图块集。整次调用是一个可撤销事务（editor_undo），编辑器和运行中的游戏立即更新。\n' +
      '- ops：{ op: "set", layer?, cells: [[x, y, 图块], ...] }、{ op: "fill", layer?, rect: [x0, y0, x1, y1], tile }、{ op: "rule", layer?, rule: "<tileset.rules 的规则名>", rect? | cells?: [[x, y], ...], erase? }、{ op: "erase", layer?, rect? | cells? }、{ op: "flood", layer?, at: [x, y], tile }、{ op: "layer", action: "add" | "remove" | "update" | "move", name, set?: { z, collide, visible, tint } }\n' +
      '- 随机笔刷：set / fill 传 random: [[图块, 权重], ...]（代替 tile，按坐标确定性随机）；画地形优先用 rule（边角自动拼接）\n' +
      '- 图块序号从 0 开始（tileset 里从左到右、从上到下），-1 擦除；格子 (x, y) 覆盖实体本地 [x, x+1) × [y, y+1)（cellSize=[1,1] 时）\n' +
      '- entity 不写时取场景里第一个 Tilemap；没有 Tilemap 时传 create: { name, tileset, pos } 新建\n' +
      '- 只读查看：dry_run=true 或 scene_query。格式、图块集和脚本 API：sdk_docs(topic="2d")',
    inputSchema: {
      scene: z.string().optional().describe('场景路径，默认当前场景'),
      entity: z.string().optional().describe('Tilemap 实体的名字或 ID'),
      create: z.object({ name: z.string().optional(), tileset: z.string().optional(), pos: z.array(z.number()).optional(), cellSize: z.tuple([z.number(), z.number()]).optional() }).optional().describe('实体不存在时新建'),
      tileset: z.string().optional().describe('换图块集（tileset 资产 GUID）'),
      cellSize: z.tuple([z.number(), z.number()]).optional().describe('每格的世界尺寸（米）'),
      ops: z.array(z.object({
        op: z.enum(['set', 'fill', 'rule', 'erase', 'flood', 'layer']),
        rule: z.string().optional().describe('op=rule：图块集 rules 里的规则名'),
        erase: z.boolean().optional().describe('op=rule：擦除这种地形（周围重新拼接）'),
        random: z.array(z.tuple([z.number().int(), z.number()])).optional().describe('op=set / fill：随机笔刷 [[图块, 权重], ...]'),
        seed: z.number().int().optional().describe('随机笔刷 / 规则变体的种子，默认 0'),
        layer: z.union([z.string(), z.number().int()]).optional(),
        cells: z.array(z.union([cell3, z.tuple([z.number().int(), z.number().int()])])).optional(),
        rect: rect.optional(),
        tile: z.number().int().nullable().optional(),
        at: z.tuple([z.number().int(), z.number().int()]).optional(),
        bound: z.number().int().optional(),
        action: z.enum(['add', 'remove', 'update', 'move']).optional(),
        name: z.string().optional(),
        set: z.record(z.string(), z.unknown()).optional(),
        index: z.number().int().optional(),
      })).default([]).describe('按顺序执行，一批全部成功或全部不生效'),
      label: z.string().optional().describe('撤销历史里的说明'),
      dry_run: z.boolean().optional().describe('只校验并返回结果，不写盘'),
    },
  }, wrap(async (a) => {
    const c = await core();
    const r = await c.call('tilemap.edit', { scene: a.scene, entity: a.entity, create: a.create, tileset: a.tileset, cellSize: a.cellSize, ops: a.ops, label: a.label, dryRun: a.dry_run });
    const next = r.txn
      ? ['不满意可以 editor_undo(txn="' + r.txn + '") 撤销', '用 editor_view 截图检查（2D 视图）', '运行中的游戏已经更新碰撞和画面']
      : a.dry_run ? ['校验通过（dry_run 没有写盘）：去掉 dry_run 再调用'] : ['没有变化'];
    return ok(r, next, { txn: r.txn });
  }));
}