// mod-roomgraph 的编辑器扩展（docs/09 第 6 节）：
//   - 手柄：房间边界（RoomBounds 的框）、门的朝向箭头（RoomDoor；运行中开着的门是绿色）、玩家进门点；
//   - 面板“房间图”：输入种子、选生物群系，就能看生成结果（和运行时用同一个生成函数）；点房间跳到地牢场景里对应的房间实例并选中；
//   - 命令 roomgraph.generate { seed, biome? } → { nodes, signature, graph }（MCP 的 editor_command 也能调用）。
import { planRoute } from './route';
import { registerCommand, registerGizmo, registerPanel, type EditorContext } from '@aige/editor-sdk';
import { generateRoomGraph, graphSignature, type BiomeRow, type RoomGraph, type RoomRow } from '../src/graph';

const DIR_YAW: Readonly<Record<string, number>> = Object.freeze({ north: 0, west: 90, south: 180, east: -90 });
const TYPE_COLOR: Readonly<Record<string, string>> = Object.freeze({ combat: '#3ddc97', reward: '#7cc7ff', shop: '#ffd166', boss: '#ff4d6d', elite: '#c77dff' });

registerGizmo({
  id: 'roomgraph.bounds',
  component: 'RoomBounds',
  when: 'edit',
  draw(g, e) {
    const b = e.components.RoomBounds as { size: [number, number, number] };
    g.box([e.worldPos[0], 0.05, e.worldPos[2]], [b.size[0], 0.1, b.size[2]], '#5c677d', e.worldYaw);
  },
});

registerGizmo({
  id: 'roomgraph.doors',
  component: 'RoomDoor',
  draw(g, e) {
    const d = e.components.RoomDoor as { dir: string; kind: string; radius: number; open?: boolean };
    const color = d.kind === 'entry' ? '#7cc7ff' : d.open ? '#3ddc97' : '#ffd166';
    const p: [number, number, number] = [e.worldPos[0], 0.4, e.worldPos[2]];
    g.arrow(p, (DIR_YAW[d.dir] ?? 0) + e.worldYaw - (e.components.Transform?.rot?.[1] ?? 0), 2.2, color);
    g.circle([p[0], 0.05, p[2]], d.radius, color, 20);
  },
});

registerGizmo({
  id: 'roomgraph.spawn',
  component: 'PlayerSpawn',
  when: 'edit',
  draw(g, e) {
    g.circle([e.worldPos[0], 0.05, e.worldPos[2]], 0.6, '#4cc9f0', 16);
    g.arrow([e.worldPos[0], 0.05, e.worldPos[2]], e.worldYaw, 1.2, '#4cc9f0');
  },
});

async function makeGraph(ctx: EditorContext, seed: number, biomeId?: string): Promise<{ graph: RoomGraph; biome: BiomeRow; rooms: RoomRow[] } | null> {
  const biomes = (await ctx.tables.rows('biomes')) as unknown as BiomeRow[];
  const rooms = (await ctx.tables.rows('rooms')) as unknown as RoomRow[];
  const biome = biomes.find((b) => b.id === biomeId) ?? biomes[0];
  if (!biome) return null;
  return { graph: generateRoomGraph(biome, rooms, seed), biome, rooms };
}

registerCommand({
  id: 'roomgraph.planRoute',
  label: '预览固定路线和配表参数',
  description: '只读。例 { biome: "crypt", route: ["combat","reward","boss"], seed: 1 }。battles 列出各战斗房的候选、波数和本种子选择。可传 waveCounts: [1,null,1] 校验所有候选。核对 graph 后把 tableWrite 原样传给 table_write，覆盖原必出房间并关闭分支。',
  async run(ctx, args) {
    const [biomes, rooms, encounters] = await Promise.all(['biomes', 'rooms', 'encounters'].map((name) => ctx.tables.rows(name)));
    return planRoute(args ?? {}, biomes as BiomeRow[], rooms as RoomRow[], encounters!);
  },
});

registerCommand({
  id: 'roomgraph.generate',
  label: '生成房间图（预览）',
  menu: '房间图',
  description: '参数 { seed: 数字, biome?: biomes 表的 id }；返回 { nodes, signature, graph }，和运行时同一个生成函数（同种子同结果）',
  async run(ctx, args) {
    const seed = Math.floor(Number(args?.seed ?? 1)) >>> 0;
    const r = await makeGraph(ctx, seed, args?.biome as string | undefined);
    if (!r) throw new Error('biomes 表是空的');
    return { biome: r.biome.id, seed, nodes: r.graph.nodes.length, signature: graphSignature(r.graph), graph: r.graph };
  },
});

/** 在场景里找某个房间（rooms 行）的实例；不在当前场景时切到 rooms 所在的地牢场景 */
async function revealRoom(ctx: EditorContext, roomId: string): Promise<void> {
  const find = () => ctx.scene().entities.find((e) => (e.components.RoomBounds as { room?: string } | undefined)?.room === roomId);
  let hit = find();
  if (!hit) {
    for (const p of ['scenes/dungeon.scene.json']) { await ctx.openScene(p).catch(() => {}); hit = find(); if (hit) break; }
  }
  if (hit) { ctx.select([hit.id]); ctx.focus([hit.id]); }
  else ctx.log('场景里没有房间 ' + roomId + ' 的实例（把 prefabs/rooms 里的预制体摆进地牢场景）', 'warn');
}

registerPanel({
  id: 'roomgraph.preview',
  title: '房间图',
  render(host, ctx) {
    host.style.cssText = 'padding:8px;font-size:12px;display:flex;flex-direction:column;gap:6px;height:100%;box-sizing:border-box;overflow:auto';
    const bar = document.createElement('div');
    bar.style.cssText = 'display:flex;gap:8px;align-items:center';
    bar.innerHTML = '<label>种子 <input type="number" value="7" style="width:90px"></label><label>生物群系 <select></select></label><button>生成</button><button>随机种子</button><span class="muted"></span>';
    host.appendChild(bar);
    const [seedIn, biomeSel] = [bar.querySelector('input')!, bar.querySelector('select')!];
    const [genBtn, rndBtn] = Array.from(bar.querySelectorAll('button'));
    const info = bar.querySelector('span')!;
    const view = document.createElement('div');
    host.appendChild(view);
    let alive = true;
    const draw = async () => {
      const r = await makeGraph(ctx, Number(seedIn.value) >>> 0, biomeSel.value || undefined).catch((e) => { info.textContent = String(e); return null; });
      if (!alive || !r) return;
      const g = r.graph;
      const maxDepth = Math.max(...g.nodes.map((n) => n.depth));
      const X = (d: number) => 40 + d * 110, Y = (n: { branch?: boolean }) => (n.branch ? 110 : 50);
      const W = X(maxDepth) + 60;
      let svg = '<svg width="' + W + '" height="160" style="background:#16181d;border-radius:6px">';
      for (const n of g.nodes) for (const t of n.next) { const m = g.nodes[t]!; svg += '<line x1="' + X(n.depth) + '" y1="' + Y(n) + '" x2="' + X(m.depth) + '" y2="' + Y(m) + '" stroke="#555" stroke-width="2"/>'; }
      for (const n of g.nodes) {
        const room = r.rooms.find((x) => x.id === n.room);
        svg += '<g data-room="' + n.room + '" style="cursor:pointer"><circle cx="' + X(n.depth) + '" cy="' + Y(n) + '" r="20" fill="' + (TYPE_COLOR[n.type] ?? '#999') + '"/>' +
          '<text x="' + X(n.depth) + '" y="' + (Y(n) + 4) + '" text-anchor="middle" font-size="11" fill="#111">' + n.id + '</text>' +
          '<text x="' + X(n.depth) + '" y="' + (Y(n) + 36) + '" text-anchor="middle" font-size="10" fill="#bbb">' + (room?.name ?? n.room) + '</text><title>' + n.type + ' · ' + n.room + '（点击定位到房间实例）</title></g>';
      }
      svg += '</svg>';
      view.innerHTML = svg;
      info.textContent = r.biome.id + '：' + g.nodes.length + ' 个房间（主路径 ' + (maxDepth + 1) + '），签名 ' + graphSignature(g).length + ' 字符';
      view.querySelectorAll('g[data-room]').forEach((el) => el.addEventListener('click', () => void revealRoom(ctx, (el as HTMLElement).dataset.room!)));
    };
    void ctx.tables.rows('biomes').then((rows) => {
      if (!alive) return;
      biomeSel.innerHTML = rows.map((b) => '<option value="' + b.id + '">' + (b.name ?? b.id) + '</option>').join('');
      void draw();
    });
    genBtn!.onclick = () => void draw();
    rndBtn!.onclick = () => { seedIn.value = String(Math.floor(Math.random() * 1e6)); void draw(); };
    seedIn.onchange = () => void draw();
    biomeSel.onchange = () => void draw();
    return () => { alive = false; };
  },
});
