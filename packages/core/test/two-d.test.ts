import { describe, expect, it } from 'vitest';
import { applyTileEdits, decodeLayer, encodeRows, getComponentDef, mergeTileColliders, normalizeComponent, normalizeTileset, parseTileset, TileEditError, TileGrid, tileCollideOf, tilePixelRect, tilesetGrid } from '../src';

describe('Tilemap 存储', () => {
  it('行编码：按 y 降序、去掉首尾空格子、空格子写 .', () => {
    const cells = new Map<string, number>([['0,0', 1], ['1,0', 1], ['3,0', 2], ['-2,5', 7]]);
    const rows = encodeRows(cells);
    expect(Object.keys(rows)).toEqual(['y5', 'y0']);
    expect(rows.y0).toBe('0: 1 1 . 2');
    expect(rows.y5).toBe('-2: 7');
    expect([...decodeLayer({ rows }).entries()].sort()).toEqual([...cells.entries()].sort());
  });
  it('组件校验：坏的行、未知字段报错，规范化后可以往返', () => {
    const def = getComponentDef('Tilemap')!;
    const ok = normalizeComponent(def, { layers: [{ name: 'g', rows: { y0: '0: 1 1 1' } }] }, 'Tilemap');
    expect(ok.issues).toEqual([]);
    expect((ok.value.layers as { collide: boolean }[])[0]!.collide).toBe(true);
    const bad = normalizeComponent(def, { layers: [{ name: 'g', rows: { row0: '0: 1', y1: 'x' }, foo: 1 }] }, 'Tilemap');
    expect(bad.issues.map((i) => i.path)).toEqual(expect.arrayContaining(['Tilemap.layers[0].foo', 'Tilemap.layers[0].rows.row0', 'Tilemap.layers[0].rows.y1']));
  });
  it('编辑：set / fill / erase / flood / layer，参数错误整批不生效', () => {
    const g = new TileGrid([{ name: 'ground', z: 0, collide: true, visible: true, tint: '#ffffff', rows: {} }]);
    const r = applyTileEdits(g, [
      { op: 'fill', rect: [0, 0, 9, 0], tile: 1 },
      { op: 'set', cells: [[3, 1, 2], [4, 1, 2]] },
      { op: 'erase', cells: [[5, 0]] },
      { op: 'layer', action: 'add', name: 'deco', set: { collide: false, z: 0.1 } },
      { op: 'fill', layer: 'deco', rect: [0, 3, 2, 3], tile: 4 },
    ], { tileCount: 16 });
    expect(r.cells).toBe(10 + 2 + 1 + 3);
    expect(g.get(0, 5, 0)).toBe(-1);
    expect(g.toLayers()[0]!.rows).toEqual({ y1: '3: 2 2', y0: '0: 1 1 1 1 1 . 1 1 1 1' });
    // 油漆桶：把 ground 的 y=0 一段（0～4）换成 3，被空格子隔开的 6～9 不变
    applyTileEdits(g, [{ op: 'flood', at: [0, 0], tile: 3 }]);
    expect(g.toLayers()[0]!.rows.y0).toBe('0: 3 3 3 3 3 . 1 1 1 1');
    const before = JSON.stringify(g.toLayers());
    expect(() => applyTileEdits(g, [{ op: 'set', cells: [[0, 0, 99]] }], { tileCount: 16 })).toThrow(TileEditError);
    expect(() => applyTileEdits(g, [{ op: 'fill', layer: 'nope', rect: [0, 0, 1, 1], tile: 1 }])).toThrow(/没有这个图层/);
    expect(JSON.stringify(g.toLayers())).toBe(before);
  });
  it('碰撞合并：实心格子横向 + 纵向合并，单向平台只横向合并', () => {
    const cells: [number, number, number][] = [];
    for (let x = 0; x < 10; x++) for (let y = 0; y < 3; y++) cells.push([x, y, 0]);
    cells.push([20, 5, 1], [21, 5, 1], [22, 5, 1], [21, 6, 1]);
    cells.push([30, 0, 2]);
    const rects = mergeTileColliders(cells, (t) => (t === 0 ? 'solid' : t === 1 ? 'oneway' : null));
    expect(rects.filter((r) => r.kind === 'solid')).toEqual([{ x: 0, y: 0, w: 10, h: 3, kind: 'solid' }]);
    expect(rects.filter((r) => r.kind === 'oneway').length).toBe(2);
    expect(rects.length).toBe(3);
  });
});

describe('图块集', () => {
  it('校验、碰撞类型、像素矩形、按贴图算格子数', () => {
    const issues: { path: string; reason: string }[] = [];
    const ts = normalizeTileset({ format: 'aige.tileset/1', texture: 'a_x', tileSize: [16, 16], columns: 4, count: 8, collide: 'solid', tiles: { 5: { collide: 'oneway', tags: ['platform'] }, 6: { collide: 'none' } } }, issues);
    expect(issues).toEqual([]);
    expect(tileCollideOf(ts, 0)).toBe('solid');
    expect(tileCollideOf(ts, 5)).toBe('oneway');
    expect(tileCollideOf(ts, 6)).toBeNull();
    expect(tilePixelRect(ts, 5)).toEqual([16, 16, 16, 16]);
    expect(tilesetGrid(64, 32, [16, 16])).toEqual({ columns: 4, rows: 2, count: 8 });
    const bad: { path: string; reason: string }[] = [];
    parseTileset('{"tileSize":[0,1],"tiles":{"a":{}},"x":1}', bad);
    expect(bad.map((i) => i.path)).toEqual(expect.arrayContaining(['x', 'tileSize', 'tiles.a']));
  });
});
