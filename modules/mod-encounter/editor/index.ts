// mod-encounter 的编辑器扩展（docs/09 第 4 节）：刷怪点工具。
//   - 手柄：刷怪点（EnemySpawn 的圆，半径 = 随机半径）、刷怪区（SpawnArea 的框和激活距离）；运行中再画出所属遭遇的进度；
//   - 视口工具“放刷怪点”：点击地面就新建一个 EnemySpawn；点在房间里时挂到这个房间（预制体实例时挂到场景里的实例下）；
//   - 命令 encounter.addSpawn { pos: [x, y, z], parent?: 实体 id }（MCP 的 editor_command 也能调用）。
import { registerCommand, registerGizmo, registerTool, type EditorContext, type Vec3 } from '@aige/editor-sdk';

registerGizmo({
  id: 'encounter.spawns',
  component: 'EnemySpawn',
  draw(g, e) {
    const s = e.components.EnemySpawn as { radius: number };
    const p: Vec3 = [e.worldPos[0], 0.05, e.worldPos[2]];
    g.circle(p, Math.max(0.3, s.radius), '#ff7a59', 20);
    g.line([p[0] - 0.3, 0.05, p[2]], [p[0] + 0.3, 0.05, p[2]], '#ff7a59');
    g.line([p[0], 0.05, p[2] - 0.3], [p[0], 0.05, p[2] + 0.3], '#ff7a59');
  },
});

registerGizmo({
  id: 'encounter.areas',
  component: 'SpawnArea',
  draw(g, e) {
    const a = e.components.SpawnArea as { size: Vec3; activateDistance: number; despawnDistance: number };
    g.box([e.worldPos[0], 0.1, e.worldPos[2]], [a.size[0], 0.2, a.size[2]], '#ff7a59', e.worldYaw);
    g.circle([e.worldPos[0], 0.05, e.worldPos[2]], a.activateDistance, '#ffd166', 48);
    g.circle([e.worldPos[0], 0.05, e.worldPos[2]], a.despawnDistance, '#6c757d', 48);
  },
});

/** 点所在的房间（RoomBounds 的范围包含这个点） */
function roomAt(ctx: EditorContext, p: Vec3): string | null {
  for (const e of ctx.scene().entities) {
    const b = e.components.RoomBounds as { size: Vec3 } | undefined;
    if (b && Math.abs(p[0] - e.worldPos[0]) <= b.size[0] / 2 && Math.abs(p[2] - e.worldPos[2]) <= b.size[2] / 2) return e.id;
  }
  return null;
}

async function addSpawn(ctx: EditorContext, pos: Vec3, parent: string | null) {
  const par = parent ? ctx.scene().entities.find((e) => e.id === parent) : undefined;
  // 挂到房间下时用局部坐标（只考虑平移和绕 Y 旋转）
  let local: Vec3 = [pos[0], 0, pos[2]];
  if (par) {
    const r = (-par.worldYaw * Math.PI) / 180, dx = pos[0] - par.worldPos[0], dz = pos[2] - par.worldPos[2];
    local = [Math.round((dx * Math.cos(r) + dz * Math.sin(r)) * 100) / 100, 0, Math.round((-dx * Math.sin(r) + dz * Math.cos(r)) * 100) / 100];
  }
  const n = ctx.scene().entities.filter((e) => 'EnemySpawn' in e.components).length + 1;
  const r = await ctx.edit('放刷怪点', [{ op: 'create', ref: 's', name: 'EnemySpawn_' + n, parent: par ? par.id : null, components: { Transform: { pos: local }, EnemySpawn: { radius: 1 } } }]);
  const id = r?.refs?.s ?? null;
  if (id) ctx.select([id]);
  return { id, parent: par?.id ?? null, pos: local };
}

registerTool({
  id: 'encounter.spawnTool',
  label: '放刷怪点',
  hint: '点击地面新建一个刷怪点（EnemySpawn）；点在房间范围里时挂到这个房间',
  async onClick(ctx) { await addSpawn(ctx, ctx.point, roomAt(ctx, ctx.point)); },
});

registerCommand({
  id: 'encounter.addSpawn',
  label: '新建刷怪点',
  description: '参数 { pos: [x, y, z], parent?: 实体 id }；不写 parent 时自动挂到 pos 所在的房间',
  async run(ctx, args) {
    const pos = (Array.isArray(args?.pos) ? args!.pos : [0, 0, 0]) as Vec3;
    return addSpawn(ctx, pos, (args?.parent as string | undefined) ?? roomAt(ctx, pos));
  },
});
