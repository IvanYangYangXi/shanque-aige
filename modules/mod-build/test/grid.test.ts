import { describe, expect, it } from 'vitest';
import { cellAt, cellCenter, checkPlacement, flowField, indexOf, kindAt, layoutRows, nextCell, pathFrom, setCellKind, type GridSpec } from '../src/grid';

// 6×4 的小地图：S 在左上，G 在右下；中间一块空地（o）可走可建
const G: GridSpec = { cols: 6, rows: 4, cellSize: 2, layout: 'S##...' + '/' + '..#...' + '/' + '..oo#.' + '/' + 'x...#G' };

describe('mod-build 放置网格', () => {
  it('解析布局和格子类型', () => {
    expect(layoutRows(G.layout)).toHaveLength(4);
    expect(kindAt(G, 0, 0)).toBe('spawn');
    expect(kindAt(G, 5, 3)).toBe('goal');
    expect(kindAt(G, 2, 2)).toBe('open');
    expect(kindAt(G, 0, 3)).toBe('block');
    expect(kindAt(G, 6, 0)).toBeNull();
  });

  it('格子和世界坐标互相转换（网格中心在原点，第 0 行在 -Z）', () => {
    expect(cellCenter(G, 0, 0)).toEqual([-5, -3]);
    expect(cellAt(G, -5, -3)).toEqual([0, 0]);
    expect(cellAt(G, 5.9, 3.9)).toEqual([5, 3]);
    expect(cellAt(G, 6.1, 0)).toBeNull();
    const g2 = { ...G, center: [10, 20] as [number, number] };
    expect(cellAt(g2, ...cellCenter(g2, 3, 2))).toEqual([3, 2]);
  });

  it('流场：每格到终点的步数，路线从出怪点走到终点', () => {
    const d = flowField(G, new Set());
    expect(d[indexOf(G, 5, 3)]).toBe(0);
    expect(d[indexOf(G, 3, 0)]).toBe(-1); // 可建造格不可走
    const p = pathFrom(G, d, [0, 0])!;
    expect(p[0]).toEqual([0, 0]);
    expect(p[p.length - 1]).toEqual([5, 3]);
    for (let i = 1; i < p.length; i++) expect(Math.abs(p[i]![0] - p[i - 1]![0]) + Math.abs(p[i]![1] - p[i - 1]![1])).toBe(1);
    expect(nextCell(G, d, 5, 3)).toBeNull();
  });

  it('建造检查：路径不能建、空地能建、占用、堵路', () => {
    expect(checkPlacement(G, new Set(), 3, 0)).toBe('ok');
    expect(checkPlacement(G, new Set(), 1, 0)).toBe('not-buildable');
    expect(checkPlacement(G, new Set(), 0, 3)).toBe('not-buildable');
    expect(checkPlacement(G, new Set([indexOf(G, 3, 0)]), 3, 0)).toBe('occupied');
    expect(checkPlacement(G, new Set(), 9, 9)).toBe('out-of-bounds');
    // 空地 (3,2) 在唯一路线上：建了就堵死
    const d = flowField(G, new Set());
    const route = pathFrom(G, d, [0, 0])!.map(([c, r]) => c + ',' + r);
    expect(route).toContain('3,2');
    expect(checkPlacement(G, new Set(), 3, 2)).toBe('blocks-path');
  });

  it('有绕路时在空地上建造会改路线', () => {
    const open: GridSpec = { cols: 5, rows: 3, cellSize: 1, layout: 'Sooo.' + '/' + 'ooooG' + '/' + '.....' };
    const before = pathFrom(open, flowField(open, new Set()), [0, 0])!;
    expect(checkPlacement(open, new Set(), 1, 1)).toBe('ok');
    const occ = new Set([indexOf(open, 1, 1), indexOf(open, 2, 1)]);
    const after = pathFrom(open, flowField(open, occ), [0, 0])!;
    expect(after.length).toBeGreaterThanOrEqual(before.length);
    expect(after.some(([c, r]) => occ.has(indexOf(open, c, r)))).toBe(false);
  });

  it('setCellKind 改一格的类型', () => {
    const l = setCellKind(G, 3, 0, 'block');
    expect(layoutRows(l)[0]).toBe('S##x..');
    expect(kindAt({ ...G, layout: l }, 3, 0)).toBe('block');
  });
});
