// 各功能之间的交叉点：脚本诊断、资产规范检查、导航和区域接入 project_validate（docs/07 第 9.3 节）；
// 工作流检查“脚本构建 0 错误”“导航覆盖率”“构建 0 错误”“包体 ≤ 预算”；scene_manage 新建大场景改走 world.create。
// 校验器和工作流检查器是进程级注册表，按 ProjectService 找到对应的 Core（同一进程里可能有多个 Core，例如单测）。
import { registerValidator, type ValidationIssue } from '../validate';
import { registerWorkflowCheck } from '../workflow';
import { validateAssets } from '../pipeline/pipeline';
import type { ProjectService } from '../project';
import type { CoreServer } from '../server';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CoreError } from '../errors';
import { getComponentDef, worldSettingsOf, type EntityData, type SceneDoc } from '@aige/core';
import { expandForRuntime, tablesExt } from '../tables-ext';
import { NAV_POINT_TAG } from '../world/prefab-nav-check';
import { navmeshStatus } from './world';
import { LAST_BUILD_FILE } from './product';

const servers = new WeakMap<ProjectService, CoreServer>();

/** Core 启动时调用一次 */
export function attachCrossChecks(server: CoreServer): void {
  servers.set(server.project, server);
}

/** 脚本诊断：构建 + lint 错误、类型检查（同一行已有构建/lint 错误时不重复报类型错误）、本次运行的运行时报错 */
async function scriptIssues(p: ProjectService, typecheck = true): Promise<ValidationIssue[]> {
  const server = servers.get(p);
  if (!server) return [];
  const S = server.scripts;
  const r = await S.rebuild();
  const diags = [...r.diagnostics];
  if (typecheck) {
    const t = await S.typecheck();
    const taken = new Set(diags.filter((d) => d.severity === 'error').map((d) => d.file + ':' + d.line));
    diags.push(...t.diags.filter((d) => !taken.has(d.file + ':' + d.line)));
  }
  const out: ValidationIssue[] = diags.map((d) => ({ severity: d.severity, file: d.file, path: d.line + ':' + d.col, reason: '[' + (d.code ?? d.source) + '] ' + d.message }));
  for (const e of S.scriptErrors.values()) out.push({ severity: 'error', file: e.file, path: e.line + ':' + e.col, reason: '运行时报错（' + e.system + '，' + e.count + ' 次）：' + e.message });
  return out;
}

registerValidator({ id: 'scripts', label: '脚本（构建、lint、类型检查、运行时报错）', run: (p) => scriptIssues(p) });

registerValidator({
  id: 'assets',
  label: '资产规范检查',
  async run(p) {
    const r = await validateAssets(p.assets, { status: ['warn', 'fail'] });
    const out: ValidationIssue[] = [];
    for (const a of r.items) {
      const items = a.items.filter((i) => i.level === 'fail' || i.level === 'warn');
      if (!items.length) out.push({ severity: a.status === 'fail' ? 'error' : 'warning', file: a.path, path: a.preset ?? a.type, reason: '资产检查 ' + a.status });
      for (const i of items) out.push({ severity: i.level === 'fail' ? 'error' : 'warning', file: a.path, path: i.code, reason: i.message + (i.fix ? '（可自动修复：' + i.fix + '）' : '') });
    }
    return out;
  },
});

registerWorkflowCheck('scripts-no-errors', async (p) => {
  if (!servers.get(p)) return { status: 'unavailable', detail: '脚本服务没有启动' };
  const errs = (await scriptIssues(p, false)).filter((i) => i.severity === 'error' && !i.reason.startsWith('运行时报错'));
  return errs.length ? { status: 'fail', detail: '脚本有 ' + errs.length + ' 个错误，例如 ' + errs.slice(0, 2).map((i) => i.file + ':' + i.path + ' ' + i.reason).join('；') } : { status: 'pass' };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
// ---------------- 导航、区域、样条（world）----------------

/** 脚本里是否用到了寻路 API（粗略：源码里出现 navigation.） */
async function scriptsUseNavigation(root: string): Promise<string | null> {
  const walk = async (dir: string): Promise<string[]> => {
    const out: string[] = [];
    for (const d of await fs.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => [])) {
      const rel = dir + '/' + d.name;
      if (d.isDirectory()) out.push(...(await walk(rel)));
      else if (/\.ts$/.test(d.name) && !d.name.endsWith('.d.ts')) out.push(rel);
    }
    return out;
  };
  for (const f of await walk('scripts')) if (/\bnavigation\s*\.\s*(findPath|addAgent|moveTo|closestPoint|randomPoint)\b/.test(await fs.readFile(path.join(root, f), 'utf8').catch(() => ''))) return f;
  return null;
}

registerValidator({
  id: 'world',
  label: '导航网格、区域、样条',
  async run(p) {
    const out: ValidationIssue[] = [];
    const scenes = await p.listScenes();
    for (const rel of scenes) {
      let st;
      try { st = await p.getScene(rel); } catch { continue; } // 场景文件坏了由 scenes 校验器报告
      for (const e of st.doc.entities) {
        const rv = e.components.RegionVolume as { shape?: string; points?: unknown[] } | undefined;
        if (rv && getComponentDef('RegionVolume') && rv.shape === 'polygon' && (!Array.isArray(rv.points) || rv.points.length < 3)) out.push({ severity: 'error', file: rel, path: e.name + '.RegionVolume.points', reason: '多边形区域至少需要 3 个顶点（现在 ' + (Array.isArray(rv.points) ? rv.points.length : 0) + ' 个）' });
        const sp = e.components.Spline as { points?: unknown[] } | undefined;
        if (sp && (!Array.isArray(sp.points) || sp.points.length < 2)) out.push({ severity: 'warning', file: rel, path: e.name + '.Spline.points', reason: '样条少于 2 个控制点，不会显示' });
      }
      const nav = await navmeshStatus(p, rel).catch(() => null);
      if (nav?.stale) out.push({ severity: 'warning', file: rel, path: 'navmesh', reason: '导航网格已过期（地形、碰撞体或导航参数在烘焙后改过）：重新 navmesh_bake' });
      const ws = worldSettingsOf(st.doc);
      if (ws && !ws.chunks.length) out.push({ severity: 'error', file: rel, path: 'settings.world.chunks', reason: '大场景没有区块' });
    }
    const user = await scriptsUseNavigation(p.root);
    if (user) {
      const start = p.manifest.startScene;
      const nav = await navmeshStatus(p, start).catch(() => null);
      if (!nav?.baked) out.push({ severity: 'warning', file: user, path: 'navigation', reason: '脚本用到了寻路，但启动场景 ' + start + ' 还没有烘焙导航网格（运行时 navigation 会抛错）：先 navmesh_bake' });
    }
    return out;
  },
});

registerWorkflowCheck('navmesh-coverage', async (p, def) => {
  const min = typeof def.min === 'number' ? def.min : 0.95;
  const rows: string[] = [];
  let baked = 0, low = 0, unknown = 0;
  for (const rel of await p.listScenes()) {
    const s = await navmeshStatus(p, rel).catch(() => null);
    if (!s?.baked) continue;
    baked++;
    if (s.coverage === null) { unknown++; continue; }
    rows.push(rel + ' ' + Math.round(s.coverage * 1000) / 10 + '%' + (s.stale ? '（已过期）' : ''));
    if (s.coverage < min || s.stale) low++;
  }
  if (!baked) return { status: 'fail', detail: '还没有烘焙导航网格：用 navmesh_bake' };
  if (baked === unknown) return { status: 'unavailable', detail: '烘焙过的都是普通场景，没有覆盖率统计（只有大场景按地形面积计算）；由用户确认后人工标记' };
  return low ? { status: 'fail', detail: '覆盖率低于 ' + min * 100 + '% 或已过期：' + rows.join('；') } : { status: 'pass', detail: rows.join('；') };
});

/** 展开后实体的世界坐标（只累加平移，与 prefab-nav-check 的 posOf 同口径） */
function worldPosOf(list: EntityData[], e: EntityData): [number, number, number] {
  const byId = new Map(list.map((x) => [x.id, x]));
  let p: [number, number, number] = [0, 0, 0];
  for (let cur: EntityData | undefined = e, g = 0; cur && g < 32; cur = cur.parent ? byId.get(cur.parent) : undefined, g++) {
    const t = (cur.components.Transform as { pos?: number[] } | undefined)?.pos ?? [0, 0, 0];
    p = [p[0] + (t[0] ?? 0), p[1] + (t[1] ?? 0), p[2] + (t[2] ?? 0)];
  }
  return p;
}

/**
 * 出生点 → 出口可达（docs/08 第 3 节）：用 navmesh_bake 写进缓存的每个连通区域的 XZ 包围盒判定。
 * 起终点沿用 2D tile-reachable 的约定（SpawnPoint / Goal 组件、player / goal 标签、名字），
 * 3D 模板里没有这些组件时用预制体自带的 nav-point 标记点（第一个 / 最后一个）。
 */
registerWorkflowCheck('nav-reachable', async (p) => {
  const rel = p.manifest.startScene;
  const nav = await navmeshStatus(p, rel).catch(() => null);
  if (!nav?.baked) return { status: 'fail', detail: '启动场景 ' + rel + ' 还没有烘焙导航网格：用 navmesh_bake' };
  if (!nav.islandBounds?.length) return { status: 'fail', detail: '导航缓存是旧版本（没有连通区域信息）：重新 navmesh_bake 后再检查' };
  if (nav.stale) return { status: 'fail', detail: '导航网格已过期（地形、碰撞体或导航参数在烘焙后改过）：重新 navmesh_bake' };
  const st = await p.getScene(rel);
  await tablesExt(p).ready.catch(() => undefined);
  const doc: SceneDoc = await expandForRuntime(p, st.rel, st.doc);
  const es = doc.entities;
  const spawn = es.find((e) => !!e.components.SpawnPoint) ?? es.find((e) => e.tags?.includes('player') || e.name === 'Player');
  const goal = es.find((e) => !!e.components.Goal) ?? es.find((e) => e.tags?.includes('goal') || /^(goal|exit|终点|出口)/i.test(e.name));
  const marks = es.filter((e) => e.tags?.includes(NAV_POINT_TAG));
  const start = spawn ?? marks[0];
  const end = goal ?? marks[marks.length - 1];
  if (!start || !end || start === end) return { status: 'fail', detail: '找不到出生点和出口：放 SpawnPoint / Goal 组件（或 player / goal 标签），3D 项目也可以在预制体里放至少两个 ' + NAV_POINT_TAG + ' 标记点' };
  const sp = worldPosOf(es, start), gp = worldPosOf(es, end);
  const tol = 0.6; // 约一个角色半径：标记点通常不精确落在网格三角形上
  const islandAt = (x: number, z: number) => nav.islandBounds!.findIndex((g) => x >= g.min[0] - tol && x <= g.max[0] + tol && z >= g.min[1] - tol && z <= g.max[1] + tol);
  const i0 = islandAt(sp[0], sp[2]), i1 = islandAt(gp[0], gp[2]);
  const where = start.name + ' [' + sp.map((v) => Math.round(v * 10) / 10).join(', ') + '] → ' + end.name + ' [' + gp.map((v) => Math.round(v * 10) / 10).join(', ') + ']';
  const info = '连通区域 ' + nav.islands + ' 块，最大一块占 ' + Math.round((nav.largestIslandRatio ?? 0) * 100) + '%（按连通区域 XZ 包围盒判定）';
  if (i0 < 0 || i1 < 0) return { status: 'fail', detail: where + '：有端点不在任何可行走区域；' + info };
  if (i0 !== i1) return { status: 'fail', detail: where + '：分别在区域 ' + i0 + ' 和 ' + i1 + '，走不过去；' + info };
  return { status: 'pass', detail: where + '：同属连通区域 ' + i0 + '（' + nav.islandBounds[i0]!.area + 'm²）；' + info };
});

// ---------------- 构建（product）----------------

async function lastBuild(p: ProjectService): Promise<{ at: string; ok: boolean; bytes?: number; files?: number; warnings?: number; error?: string } | null> {
  try { return JSON.parse(await fs.readFile(path.join(p.root, LAST_BUILD_FILE), 'utf8')); } catch { return null; }
}

registerWorkflowCheck('build-ok', async (p) => {
  const b = await lastBuild(p);
  if (!b) return { status: 'fail', detail: '还没有构建过：用 project_build' };
  return b.ok ? { status: 'pass', detail: '最近一次构建 ' + b.at + '：' + b.files + ' 个文件' + (b.warnings ? '，' + b.warnings + ' 条警告' : '') } : { status: 'fail', detail: '最近一次构建失败：' + b.error };
});

/** 包体预算：settings/build.json 的 maxSizeMB，默认 64MB（Web 版；播放器本身约 5MB） */
registerWorkflowCheck('bundle-size', async (p) => {
  const b = await lastBuild(p);
  if (!b?.ok || typeof b.bytes !== 'number') return { status: 'fail', detail: '还没有成功的构建：先 project_build' };
  let maxMB = 64;
  try { const cfg = JSON.parse(await fs.readFile(path.join(p.root, 'settings', 'build.json'), 'utf8')); if (typeof cfg.maxSizeMB === 'number' && cfg.maxSizeMB > 0) maxMB = cfg.maxSizeMB; } catch { /* 没有设置用默认值 */ }
  const mb = Math.round((b.bytes / 1048576) * 10) / 10;
  return mb <= maxMB ? { status: 'pass', detail: mb + ' MB ≤ ' + maxMB + ' MB' } : { status: 'fail', detail: mb + ' MB 超过预算 ' + maxMB + ' MB（settings/build.json 的 maxSizeMB）' };
});

type Method = (params: Record<string, unknown>, client: any) => Promise<unknown>;

/**
 * 覆盖到方法表上的交叉方法：
 * - scene.manage create large=true 改为调用大场景模块的 world.create（区块、地形、太阳、天光都建好），
 *   并补一个可撤销事务：撤销时把 scenes/<名字>/ 整个目录移到 .aige/trash，重做时移回来。
 */
export function crossMethods(server: CoreServer, methods: Record<string, Method>): Record<string, Method> {
  const manage = methods['scene.manage'];
  const worldCreate = methods['world.create'];
  if (!manage || !worldCreate) return {};
  const p = server.project;
  return {
    'scene.manage': async (params, c) => {
      if (params.action !== 'create' || params.large !== true) return manage(params, c);
      const raw = String(params.path ?? params.scene ?? '').trim().replace(/^\.\//, '').replace(/^scenes\//, '').replace(/\/scene\.json$/, '').replace(/\.scene\.json$/, '');
      if (!/^[a-z0-9_-]+$/i.test(raw)) throw new CoreError('VALIDATION_FAILED', '大场景名字只能是字母、数字、- 或 _（作为 scenes/<名字>/ 目录名）', [{ path: 'path', reason: '例如 wild 或 scenes/wild' }]);
      const prevActive = p.activeScene;
      const activate = params.activate !== false;
      const r = await worldCreate({ name: raw, sourceScene: params.sourceScene, chunks: params.chunks, chunkSize: params.chunkSize, noise: params.noise, baseHeight: params.baseHeight, setActive: activate }, c) as { scene: string } & Record<string, unknown>;
      const rel = r.scene;
      const dir = path.posix.dirname(rel);
      const abs = (f: string) => path.join(p.root, f);
      let trash = '';
      const del = async () => {
        await p.flush();
        if (p.activeScene === rel) await p.setActiveScene(prevActive === rel ? p.manifest.startScene : prevActive);
        p.dropSceneState(rel);
        trash = '.aige/trash/' + new Date().toISOString().replace(/[:.]/g, '-') + '/' + dir;
        await fs.mkdir(path.dirname(abs(trash)), { recursive: true });
        await fs.rename(abs(dir), abs(trash));
        p.emitEvent({ type: 'project.changed' });
      };
      const restore = async () => {
        await fs.mkdir(path.dirname(abs(dir)), { recursive: true });
        await fs.rename(abs(trash), abs(dir));
        if (activate) await p.setActiveScene(rel);
        p.emitEvent({ type: 'project.changed' });
      };
      const label = '新建大场景 ' + rel;
      const src = c.role === 'mcp' ? 'ai' : 'user';
      const t = p.history.push({ label: src === 'ai' ? 'AI：' + label : label, source: src, scene: '', changes: [], custom: { undo: del, redo: restore } });
      p.emitEvent({ type: 'history.changed' });
      return { ...r, txn: t.id, id: undefined, activeScene: p.activeScene, large: true };
    },
  };
}