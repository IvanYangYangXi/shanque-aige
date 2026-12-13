// 工作流 level 阶段的 spawn-to-exit（nav-reachable）：用烘焙缓存里的连通区域包围盒判起点/终点是否同岛。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProject, ProjectService, WorkflowService, type CheckResult } from '@aige/editor-core';

const TEMPLATE = path.resolve(__dirname, '../../../templates/blank-3d');
const SCENE = 'scenes/main.scene.json';
let dir: string, p: ProjectService;

const check = async (): Promise<CheckResult> => {
  const r = await new WorkflowService(p).runChecks('level', { format: 'aige.workflow/1', stage: 'level', features: ['startPath'], stages: {} });
  return r.find((c) => c.id === 'spawn-to-exit')!;
};

beforeAll(async () => {
  dir = await createProject({ templateDir: TEMPLATE, dest: path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'aige-nav-')), 'demo'), name: 'demo' });
  p = await ProjectService.open(dir);
  await fs.mkdir(path.join(dir, '.aige/cache/nav'), { recursive: true });
  // 两块不连通的可行走区域：起点在区域 0，终点先在区域 0、后移到区域 1
  await fs.writeFile(path.join(dir, '.aige/cache/nav/scenes_main_scene_json.json'), JSON.stringify({
    scene: SCENE, bakedAt: new Date().toISOString(),
    stats: { tiles: 2, polygons: 8, walkableArea: 20, coverage: null, islands: 2, largestIslandRatio: 0.5,
      islandBounds: [{ min: [-5, -5], max: [5, 5], area: 10 }, { min: [20, -5], max: [30, 5], area: 10 }] },
  }));
});
afterAll(async () => { await p?.close(); });

describe('nav-reachable 工作流检查', () => {
  it('检查器已接入（不再是 unavailable），同岛 pass 并给出起终点与连通区域信息', async () => {
    const doc = JSON.parse(await fs.readFile(path.join(dir, SCENE), 'utf8'));
    doc.entities.push(
      { id: 'e_spawn_00000000000000000001', name: 'Player', parent: null, tags: ['player'], components: { Transform: { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] } } },
      { id: 'e_goal_000000000000000000001', name: 'Exit', parent: null, tags: ['goal'], components: { Transform: { pos: [2, 0, 2], rot: [0, 0, 0], scale: [1, 1, 1] } } },
    );
    await fs.writeFile(path.join(dir, SCENE), JSON.stringify(doc, null, 2));
    p.scenes.clear(); // ProjectService 的场景缓存：让检查器读到刚写的实体
    const c = await check();
    expect(c.status).not.toBe('unavailable');
    expect(c.status).toBe('pass');
    expect(c.detail).toContain('Player');
    expect(c.detail).toContain('Exit');
    expect(c.detail).toContain('同属连通区域 0');
  });

  it('终点落到另一块连通区域时 fail，detail 指出两个区域编号', async () => {
    const doc = JSON.parse(await fs.readFile(path.join(dir, SCENE), 'utf8'));
    doc.entities.find((e: { name: string }) => e.name === 'Exit').components.Transform.pos = [25, 0, 0];
    await fs.writeFile(path.join(dir, SCENE), JSON.stringify(doc, null, 2));
    p.scenes.clear();
    const c = await check();
    expect(c.status).toBe('fail');
    expect(c.detail).toContain('区域 0 和 1');
  });
});
