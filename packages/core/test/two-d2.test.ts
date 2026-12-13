// 2d2：规则图块（16 / 47 格掩码）、随机笔刷、斜坡碰撞合并、图块集新字段校验。
import { describe, expect, it } from 'vitest';
import { applyTileEdits, mergeTileColliders, normalizeTileset, paintRule, reduceMask47, RULE47_MASKS, ruleSlot, TileGrid, TileEditError, tileShapeOf, type TileRule, type TilesetDoc } from '../src';

const R16: TileRule = { name: 'dirt', template: '16', tiles: Array.from({ length: 16 }, (_, i) => 100 + i) };
const TS: TilesetDoc = { ...normalizeTileset({ format: 'aige.tileset/1', columns: 16, count: 200, tileSize: [16, 16] }), rules: [R16, { name: 'blob', template: '47', tiles: Array.from({ length: 47 }, (_, i) => 150 + i) }] };
const grid = () => new TileGrid([{ name: 'g', z: 0, collide: true, visible: true, tint: '#ffffff', rows: {} }]);

describe('规则图块掩码', () => {
  it('47 格模板：规整后正好 47 种；角只在两条相邻边都相连时计入', () => {
    expect(RULE47_MASKS.length).toBe(47);
    expect(RULE47_MASKS[0]).toBe(0);
    expect(RULE47_MASKS[46]).toBe(255);
    expect(reduceMask47(2)).toBe(0); // 只有右上角：不算
    expect(reduceMask47(1 | 2 | 4)).toBe(7);
  });
  it('16 格模板：上 1、右 2、下 4、左 8', () => {
    const at = new Set(['0,1', '1,0']);
    expect(ruleSlot(R16, (dx, dy) => at.has(dx + ',' + dy))).toBe(3);
  });
  it('画一个 3×3 的规则块：四角、四边、中心各自选对图块；擦掉中心后周围重新拼接', () => {
    const g = grid();
    const n = paintRule(g, 0, R16, [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1], [0, 2], [1, 2], [2, 2]]);
    expect(n).toBe(9);
    expect(g.get(0, 1, 1)).toBe(115); // 四邻都有
    expect(g.get(0, 0, 0)).toBe(100 + 1 + 2); // 左下角：上、右
    expect(g.get(0, 2, 2)).toBe(100 + 4 + 8); // 右上角：下、左
    expect(g.get(0, 1, 2)).toBe(100 + 2 + 4 + 8); // 上边中间
    paintRule(g, 0, R16, [[1, 1]], true);
    expect(g.get(0, 1, 1)).toBe(-1);
    expect(g.get(0, 1, 2)).toBe(100 + 2 + 8); // 下面空了
  });
  it('tilemap_edit 的 rule 操作（rect 和 cells）、规则不存在时报错', () => {
    const g = grid();
    const r = applyTileEdits(g, [{ op: 'rule', rule: 'blob', rect: [0, 0, 4, 2] }], { tileset: TS });
    expect(r.cells).toBe(15);
    const mid = RULE47_MASKS.indexOf(255);
    expect(g.get(0, 2, 1)).toBe(150 + mid);
    applyTileEdits(g, [{ op: 'rule', rule: 'blob', cells: [[5, 1]] }], { tileset: TS });
    // (4,1) 右边接上新格子：上、右、下、左下、左、左上相连（右上、右下没有）
    expect(g.get(0, 4, 1)).toBe(150 + RULE47_MASKS.indexOf(reduceMask47(1 | 4 | 16 | 32 | 64 | 128)));
    expect(() => applyTileEdits(g, [{ op: 'rule', rule: 'nope', cells: [[0, 0]] }], { tileset: TS })).toThrow(TileEditError);
  });
});

describe('随机笔刷', () => {
  it('按权重随机，坐标确定（重画结果不变），fill 和 set 都支持', () => {
    const g1 = grid(), g2 = grid();
    applyTileEdits(g1, [{ op: 'fill', rect: [0, 0, 39, 39], random: [[1, 3], [2, 1]] }], { tileset: TS });
    applyTileEdits(g2, [{ op: 'fill', rect: [0, 0, 39, 39], random: [[1, 3], [2, 1]] }], { tileset: TS });
    expect(g1.toLayers()).toEqual(g2.toLayers());
    let ones = 0;
    for (const t of g1.layers[0]!.cells.values()) if (t === 1) ones++;
    expect(ones / 1600).toBeGreaterThan(0.68);
    expect(ones / 1600).toBeLessThan(0.82);
    const g3 = grid();
    applyTileEdits(g3, [{ op: 'set', cells: [[0, 0, null], [1, 0, null]], random: [[5, 1]] }], { tileset: TS });
    expect(g3.get(0, 1, 0)).toBe(5);
    expect(() => applyTileEdits(grid(), [{ op: 'fill', rect: [0, 0, 1, 1], random: [[1, 0]] }])).toThrow(TileEditError);
  });
});

describe('斜坡碰撞合并', () => {
  it('整格合并成矩形，斜坡单独多边形，半格按行合并', () => {
    const shapes: Record<number, string> = { 1: 'slopeRight', 2: 'slopeLeft', 3: 'halfTop' };
    const cells: [number, number, number][] = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 1], [4, 0, 2], [5, 0, 3], [6, 0, 3], [8, 0, 3]];
    const out = mergeTileColliders(cells, () => 'solid', (t) => (shapes[t] ?? 'full') as never);
    const polys = out.filter((r) => r.poly);
    expect(polys.length).toBe(2);
    expect(polys.find((r) => r.x === 3)!.poly).toEqual([[3, 0], [4, 0], [4, 1]]);
    expect(out.filter((r) => !r.poly && r.h === 1)).toEqual([{ x: 0, y: 0, w: 3, h: 1, kind: 'solid' }]);
    expect(out.filter((r) => r.h === 0.5).map((r) => [r.x, r.y, r.w])).toEqual([[5, 0.5, 2], [8, 0.5, 1]]);
  });
  it('图块集 shape 字段校验：名称、自定义多边形、非法值', () => {
    const issues: { path: string; reason: string }[] = [];
    const ts = normalizeTileset({ format: 'aige.tileset/1', count: 4, tiles: { 0: { shape: 'slopeLeft' }, 1: { shape: [[0, 0], [1, 0], [0.5, 1]] }, 2: { shape: 'round' } }, rules: [{ name: 'x', template: '16', tiles: [0, 1] }] }, issues);
    expect(tileShapeOf(ts, 0)).toBe('slopeLeft');
    expect(tileShapeOf(ts, 1)).toEqual([[0, 0], [1, 0], [0.5, 1]]);
    expect(tileShapeOf(ts, 3)).toBe('full');
    expect(issues.some((i) => i.path === 'tiles.2.shape')).toBe(true);
    expect(issues.some((i) => i.path === 'rules[0].tiles')).toBe(true);
  });
});