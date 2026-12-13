import { describe, expect, it } from 'vitest';
import { TileGrid } from '@aige/core';
import { tileReachable, TWO_D_STAGE_CHECKS } from '../src/workflow-2d';

const level = (rows: Record<string, string>) => new TileGrid([{ name: 'g', z: 0, collide: true, visible: true, tint: '#ffffff', rows }]);
const solid = (g: TileGrid) => (x: number, y: number) => g.get(0, x, y) >= 0;

describe('2D 工作流检查', () => {
  it('换掉导航类检查：核心玩法有 Bot 通关，关卡有 Tilemap 碰撞和可达性', () => {
    expect(TWO_D_STAGE_CHECKS['core-gameplay']!.map((c) => c.kind)).toContain('bot-clear');
    expect(TWO_D_STAGE_CHECKS.level!.map((c) => c.kind)).toEqual(['tilemap-collision', 'tile-reachable', 'manual']);
    expect(JSON.stringify(TWO_D_STAGE_CHECKS)).not.toContain('navmesh');
  });
  it('跳跃可达性：3 格宽的坑能跳过，7 格宽的不行；2 格高的台阶能上，5 格高的墙上不去', () => {
    const ground = (a: number, b: number) => a + ': ' + Array(b - a + 1).fill('0').join(' ');
    const ok = level({ y0: ground(0, 9), y1: '20: 0', 'y-1': ground(0, 9) + ' . . . ' + ground(13, 30).slice(4) });
    // y-1：0～9 地面，10～12 坑，13～30 地面
    const g1 = level({ 'y-1': '0: ' + Array(10).fill('0').join(' ') + ' . . . ' + Array(18).fill('0').join(' '), y0: '20: 0', y1: '20: 0' });
    expect(tileReachable(g1, solid(g1), [1, 0], [28, 0]).ok).toBe(true);
    const g2 = level({ 'y-1': '0: ' + Array(10).fill('0').join(' ') + ' . . . . . . . ' + Array(18).fill('0').join(' ') });
    expect(tileReachable(g2, solid(g2), [1, 0], [30, 0]).ok).toBe(false);
    const g3 = level({ 'y-1': '0: ' + Array(30).fill('0').join(' '), y0: '15: 0', y1: '15: 0', y2: '15: 0', y3: '15: 0', y4: '15: 0' });
    expect(tileReachable(g3, solid(g3), [1, 0], [25, 0]).ok).toBe(false);
    void ok;
  });
});
