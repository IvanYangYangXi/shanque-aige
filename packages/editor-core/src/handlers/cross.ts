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
import { getComponentDef, worldSettingsOf } from '@aige/core';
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
      const r = await worldCreate({ name: raw, chunks: params.chunks, chunkSize: params.chunkSize, noise: params.noise, baseHeight: params.baseHeight, setActive: activate }, c) as { scene: string } & Record<string, unknown>;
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