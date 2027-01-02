// 脚本闭环的 Core 侧（docs/04 第 13 节、docs/07 第 8 节）：监听 scripts/**、构建调度、诊断进问题列表、
// 运行时报错映射成“文件:行”、script.check / run.input / run.eval，以及 run.start / run.observe / project.status 的增强。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DEFAULT_INPUT_CONFIG, describeComponents, fillSceneDefaults, getComponentDef, listComponentDefs, parseInputConfig, type InputConfig } from '@aige/core';
import { checkEvalExpr, ScriptBuilder, TypeChecker, writeTsconfigBase, type BuildResult, type Diagnostic, type PublishedBuild } from '@aige/scripting';
import { CoreError, type ErrorDetail } from '../errors';
import type { CoreServer, LogEntry, Method } from '../server';

const DEBOUNCE_MS = 150;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface ScriptErrorEntry {
  file: string; line: number; col: number; system: string; message: string;
  count: number; firstFrame: number; lastFrame: number; systemDisabled: boolean; buildId: number;
}

/** 诊断 → 错误详情（SCRIPT_ERROR 的 details：既有通用的 path / reason，也保留诊断的全部字段） */
const toDetail = (d: Diagnostic): ErrorDetail => ({ path: d.file + ':' + d.line + ':' + d.col, reason: d.message, ...d } as ErrorDetail);
const blocking = (r: BuildResult | null) => (r?.diagnostics ?? []).filter((d) => d.severity === 'error');

export class ScriptService {
  readonly builder: ScriptBuilder;
  private tsc: TypeChecker;
  private tsState: { hash: string; diags: Diagnostic[]; done: boolean; promise: Promise<void> | null; message?: string } = { hash: '', diags: [], done: false, promise: null };
  appliedToRun: number | null = null;
  readonly scriptErrors = new Map<string, ScriptErrorEntry & { log: LogEntry }>();
  private timer: NodeJS.Timeout | null = null;
  private lastLoggedDiag = '';
  private hook = (rel: string) => this.onFile(rel);

  constructor(private server: CoreServer, readonly engineHome: string) {
    this.builder = new ScriptBuilder({ root: server.project.root, engineHome, onPublished: (b) => this.onPublished(b) });
    this.tsc = new TypeChecker(server.project.root, engineHome);
  }

  private get project() { return this.server.project; }

  async start(): Promise<void> {
    await this.builder.loadPrevious();
    await writeTsconfigBase(this.project.root, this.engineHome).catch(() => {});
    this.project.fileHooks.add(this.hook);
    // 打开项目时做一次全量构建（不阻塞 Core 启动）
    void this.rebuild().catch((e) => this.server.pushLog('error', '脚本构建失败：' + ((e as Error)?.message ?? e), 'core'));
  }

  async stop(): Promise<void> {
    this.project.fileHooks.delete(this.hook);
    if (this.timer) clearTimeout(this.timer);
    this.tsc.cancel();
    await this.builder.dispose();
  }

  private onFile(rel: string): void {
    if (rel === 'scripts' || rel.startsWith('scripts/') || rel === 'project.json' || rel === 'modules' || rel.startsWith('modules/')) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => { this.timer = null; void this.rebuild().catch(() => {}); }, DEBOUNCE_MS);
    } else if (rel === 'settings/input.json' || rel === 'settings') {
      void this.inputConfig().then((input) => this.server.broadcast({ type: 'input.changed', input }));
    }
  }

  /** 有还没构建的改动就构建（script_check、run_start 先调用它，避免“刚写完文件监听还没触发”的竞态） */
  async rebuild(): Promise<BuildResult> {
    const r = await this.builder.ensureBuilt();
    if (r.rebuilt) this.afterBuild(r);
    return r;
  }

  private afterBuild(r: BuildResult): void {
    const errs = blocking(r);
    // 问题列表：阻止发布的错误 + 场景里用到了未定义的组件
    const list: { key: string; problem: { kind: 'script'; file: string; message: string; at: string } }[] = [];
    const at = new Date().toISOString();
    errs.slice(0, 20).forEach((d, i) => list.push({ key: 'scripts#' + i, problem: { kind: 'script', file: d.file + ':' + d.line + ':' + d.col, message: '[' + (d.code ?? d.source) + '] ' + d.message, at } }));
    for (const [name, n] of this.undefinedComponents()) list.push({ key: 'scripts#undef:' + name, problem: { kind: 'script', file: this.project.activeScene, message: '未定义的组件 ' + name + '（' + n + ' 个实体）', at } });
    this.project.setProblems('scripts#', list);
    // 构建失败：错误带位置写进日志（同样的诊断不重复写）
    const sig = JSON.stringify(errs.map((d) => [d.file, d.line, d.col, d.message]));
    if (errs.length && sig !== this.lastLoggedDiag) {
      for (const d of errs.slice(0, 10)) this.server.pushLog('error', '脚本构建失败：' + d.message + (d.code ? '（' + d.code + '）' : ''), 'build', { file: d.file, line: d.line, col: d.col });
      if (this.server.running) this.server.pushLog('warn', '游戏继续用旧版本运行（build ' + (this.appliedToRun ?? '无') + '）', 'build', { file: errs[0]!.file, line: errs[0]!.line, col: errs[0]!.col });
    }
    this.lastLoggedDiag = errs.length ? sig : '';
    // 类型检查在后台并行跑（只报告不阻止）
    void this.typecheck().catch(() => {});
  }

  private onPublished(b: PublishedBuild): void {
    // 组件登记后，已加载场景里没写全的项目 / 模块组件字段补默认值（只改内存；编辑器页面在 registerComponents 时同样补）
    for (const st of this.project.scenes.values()) fillSceneDefaults(st.doc);
    this.server.pushLog('info', '脚本构建完成：build ' + b.id + '，' + b.manifest.components.length + ' 个组件，' + b.manifest.systems.length + ' 个系统', 'core');
    this.server.broadcast({ type: 'scripts.built', id: b.id, components: b.manifest.components, systems: b.manifest.systems, running: !!this.server.running });
  }

  /** 场景里用到了、但现在没有定义的组件 → 实体数 */
  private undefinedComponents(): Map<string, number> {
    const out = new Map<string, number>();
    for (const st of this.project.scenes.values()) for (const e of st.doc.entities) for (const k of Object.keys(e.components)) if (!getComponentDef(k)) out.set(k, (out.get(k) ?? 0) + 1);
    return out;
  }

  bundle(): { id: number; code: string; components: unknown[] } | null {
    const c = this.builder.current;
    return c ? { id: c.id, code: c.code, components: c.manifest.components } : null;
  }

  async inputConfig(): Promise<InputConfig> {
    try {
      const text = await fs.readFile(path.join(this.project.root, 'settings', 'input.json'), 'utf8');
      const r = parseInputConfig(JSON.parse(text));
      if (r.issues.length) this.server.pushLog('warn', 'settings/input.json：' + r.issues.join('；'), 'core');
      return r.config;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.server.pushLog('warn', 'settings/input.json 读取失败，使用默认动作：' + (e as Error).message, 'core');
      return DEFAULT_INPUT_CONFIG;
    }
  }

  /** 类型检查：同一份脚本内容只跑一次；新一轮开始时取消上一轮 */
  async typecheck(): Promise<{ diags: Diagnostic[]; message?: string }> {
    const hash = (await this.builder.diskHash()).hash;
    const st = this.tsState;
    if (st.hash !== hash) {
      const s = { hash, diags: [] as Diagnostic[], done: false, promise: null as Promise<void> | null, message: undefined as string | undefined };
      s.promise = this.tsc.run().then((r) => { s.diags = r.diagnostics; s.message = r.ok ? undefined : r.message; s.done = true; });
      this.tsState = s;
    }
    await this.tsState.promise;
    return { diags: this.tsState.diags, message: this.tsState.message };
  }

  /** 运行时报错：映射成“文件:行”，同一个（文件、行、消息）只累加 count */
  async onRuntimeError(p: { buildId: number; system: string; phase: string; message: string; stack: string; frame: number }): Promise<void> {
    const m = await this.builder.mapRuntimeStack(Number(p.buildId), String(p.stack ?? ''));
    const sys = this.builder.current?.manifest.systems.find((s) => s.name === p.system);
    const top = m.top ?? (sys ? { file: sys.file, line: sys.line, col: 1 } : { file: 'scripts', line: 1, col: 1 });
    const key = top.file + '|' + top.line + '|' + p.message;
    const old = this.scriptErrors.get(key);
    if (old) {
      old.count++; old.lastFrame = p.frame; old.log.count = old.count;
      return;
    }
    // 第一帧标成“系统名.阶段”，例如 scripts/pickup.ts:14:22 Pickup.update
    const stack = m.frames.map((f, i) => (i === 0 && f !== '(引擎)' ? f.split(' ')[0] + ' ' + p.system + '.' + p.phase : f));
    const log = this.server.pushLog('error', '系统 ' + p.system + ' 出错已停用：' + p.message, 'script', { file: top.file, line: top.line, col: top.col, system: p.system, buildId: p.buildId, count: 1, stack });
    this.scriptErrors.set(key, { file: top.file, line: top.line, col: top.col, system: p.system, message: p.message, count: 1, firstFrame: p.frame, lastFrame: p.frame, systemDisabled: true, buildId: p.buildId, log });
  }

  /** debug.* 和 console.* 的日志 */
  async onRuntimeLog(p: { buildId: number; level: string; msg: string; stack: string; system: string | null; count?: number }): Promise<void> {
    const m = await this.builder.mapRuntimeStack(Number(p.buildId), String(p.stack ?? ''));
    const level = (['log', 'info', 'warn', 'error'] as const).find((x) => x === p.level) ?? 'log';
    const top = m.top ?? { file: 'scripts', line: 1, col: 1 };
    this.server.pushLog(level, String(p.msg ?? ''), 'script', { file: top.file, line: top.line, col: top.col, ...(p.system ? { system: p.system } : {}), buildId: p.buildId, ...(level === 'error' ? { stack: m.frames } : {}) });
  }

  /** 编辑器页面报告运行中的游戏换到了哪个版本：旧版本的错误不再计入 scriptErrors */
  onApplied(buildId: number): void {
    if (this.appliedToRun === buildId) return;
    this.appliedToRun = buildId;
    for (const [k, e] of this.scriptErrors) if (e.buildId !== buildId) this.scriptErrors.delete(k);
  }

  buildInfo() {
    const r = this.builder.last;
    return { id: this.builder.current?.id ?? null, status: r ? r.status : 'ok', appliedToRun: this.server.running ? this.appliedToRun : null };
  }

  scriptErrorList(): ScriptErrorEntry[] {
    return [...this.scriptErrors.values()].filter((e) => e.buildId === this.appliedToRun).map(({ log: _log, ...e }) => e);
  }
}

/**
 * 运行开始前的脚本准备（视口内运行和独立运行时共用）：有未构建的改动先构建（最多等 5 秒），
 * 有阻止运行的错误抛 SCRIPT_ERROR；清掉上一次运行的脚本报错，记下这次运行用的 build。
 */
export async function prepareScriptsForRun(server: CoreServer): Promise<{ bundle: ReturnType<ScriptService['bundle']>; input: Awaited<ReturnType<ScriptService['inputConfig']>>; build: { id: number | null; systems: number; components: number }; actions: string[] }> {
  const S = server.scripts;
  const r = await Promise.race([S.rebuild(), sleep(5000).then(() => null)]);
  const errs = blocking(r ?? S.builder.last);
  if (errs.length) throw new CoreError('SCRIPT_ERROR', '脚本有阻止运行的错误（' + errs.length + ' 个）', errs.slice(0, 50).map(toDetail), ['按 details 修改 ' + errs[0]!.file + ':' + errs[0]!.line + '，script_check 的 errors 为 0 后再 run_start']);
  const bundle = S.bundle();
  const input = await S.inputConfig();
  // 先清掉上一次运行的错误：页面在回复之前就可能报告新运行里的脚本错误
  S.scriptErrors.clear();
  S.appliedToRun = bundle?.id ?? null;
  const m = S.builder.current?.manifest;
  return { bundle, input, build: { id: bundle?.id ?? null, systems: m?.systems.length ?? 0, components: m?.components.length ?? 0 }, actions: Object.keys(input.actions) };
}

/** 脚本相关的 RPC 方法；base 是 Core 原有的方法（用来包装 project.status） */
export function scriptHandlers(server: CoreServer, base: Record<string, Method>): Record<string, Method> {
  const S = server.scripts;
  const p = server.project;
  const requireRunning = () => {
    if (!server.running) throw new CoreError('NOT_RUNNING', '游戏没有在运行', [], ['先调用 run_start']);
    return server.runTarget();
  };
  return {
    'script.check': async (params) => {
      const r = await S.rebuild();
      const files = Array.isArray(params.files) ? params.files.map(String) : null;
      let diags = [...r.diagnostics];
      let tsMessage: string | undefined;
      if (params.typecheck !== false) {
        const t = await S.typecheck();
        // 同一行已经有构建或 lint 错误时，不再重复报告类型错误（例如导入 three 时类型检查还会报“找不到模块”）
        const taken = new Set(diags.filter((d) => d.severity === 'error').map((d) => d.file + ':' + d.line));
        diags.push(...t.diags.filter((d) => !taken.has(d.file + ':' + d.line)));
        tsMessage = t.message;
      }
      if (files) diags = diags.filter((d) => files.includes(d.file));
      diags.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1) || a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col);
      const errors = diags.filter((d) => d.severity === 'error').length;
      const manifest = r.manifest;
      const used = new Set<string>();
      for (const st of p.scenes.values()) for (const e of st.doc.entities) for (const k of Object.keys(e.components)) used.add(k);
      return {
        build: { id: r.id, status: r.status, durationMs: r.durationMs, appliedToRun: server.running ? S.appliedToRun : null },
        errors, warnings: diags.length - errors,
        diagnostics: diags.slice(0, 50),
        components: manifest?.components.map((c) => c.name) ?? [],
        systems: manifest?.systems.map((s) => ({ name: s.name, phase: s.phase, file: s.file, line: s.line })) ?? [],
        stale: r.stale, truncated: diags.length > 50,
        unusedComponents: (manifest?.components ?? []).map((c) => c.name).filter((n) => !used.has(n)),
        running: !!server.running,
        ...(tsMessage ? { typecheckNote: tsMessage } : {}),
      };
    },
    'script.bundle': async () => ({ bundle: S.bundle(), input: await S.inputConfig() }),
    'scripts.applied': async (params) => { S.onApplied(Number(params.buildId)); return null; },
    'runtime.scriptError': async (params) => { await S.onRuntimeError(params as never); return null; },
    'runtime.scriptLog': async (params) => { await S.onRuntimeLog(params as never); return null; },
    'run.start': async (params, c) => {
      // 编辑器页面自己的 ▶ 也会调 run.start：必须把 ui.run 发回发起调用的那一页，
      // 不能按 visible/lastActive 排到预览面板里的旧标签页去（MCP / Core 内部调用仍走 editors() 排序）。
      const ed = c.role === 'editor' ? c : server.requireEditor();
      const scene = (typeof params.scene === 'string' && params.scene) || p.activeScene;
      await p.getScene(scene);
      const { bundle, input } = await prepareScriptsForRun(server);
      server.running = { scene, since: new Date().toISOString() };
      const paused = params.paused === true;
      let started: { frame?: number } = {};
      // device / orientation / touch：编辑器视口的设备预览（docs/05 第 3.2 节）
      const dev = Object.fromEntries((['device', 'orientation', 'touch'] as const).filter((k) => params[k] !== undefined).map((k) => [k, params[k]]));
      try { started = ((await server.request(ed, 'ui.run', { action: 'start', scene, seed: params.seed ?? 1, timeScale: params.timeScale ?? 1, scripts: bundle, input, paused, ...dev }, 30000)) ?? {}) as { frame?: number; device?: unknown }; }
      catch (e) { server.running = null; throw e; }
      server.pushLog('info', '运行开始：' + scene + (bundle ? '（脚本 build ' + bundle.id + '）' : ''), 'core');
      const m = S.builder.current?.manifest;
      return {
        running: true, scene, editor: ed.name, seed: params.seed ?? 1,
        build: { id: bundle?.id ?? null, systems: m?.systems.length ?? 0, components: m?.components.length ?? 0 },
        actions: Object.keys(input.actions),
        ...(paused ? { paused: true, frame: started.frame ?? 0 } : {}),
        ...((started as { device?: unknown }).device ? { device: (started as { device?: unknown }).device } : {}),
      };
    },
    'run.observe': async (params, c) => {
      const state = params.state as Record<string, unknown> | undefined;
      const out = (await base['run.observe']!({ ...params, state: undefined }, c)) as Record<string, unknown>;
      if (state) out.state = await server.request(server.runTarget(), 'ui.state', state);
      out.build = S.buildInfo();
      out.scriptErrors = server.running ? S.scriptErrorList() : [];
      if (server.running) {
        const ed = server.runTargetOrNull();
        out.watches = ed ? await server.request(ed, 'ui.watches', {}, 2000).catch(() => ({})) : {};
      }
      return out;
    },
    'run.input': async (params) => {
      const ed = requireRunning();
      const cursor = server.logSeq;
      const steps = Array.isArray(params.steps) ? params.steps : [];
      const wait = params.wait !== false;
      const req = server.request(ed, 'ui.input', { steps, realtime: params.realtime !== false, wait }, 240000);
      let r: Record<string, unknown>;
      try { r = (await req) as Record<string, unknown>; } catch (e) {
        if (/没有在运行/.test((e as Error).message)) throw new CoreError('NOT_RUNNING', '游戏没有在运行', [], ['先调用 run_start']);
        throw e;
      }
      if (Array.isArray(r.issues) && r.issues.length) throw new CoreError('VALIDATION_FAILED', 'run_input 的步骤不合法（' + r.issues.length + ' 处）', r.issues as ErrorDetail[], ['按 details 修正；动作名见 run_start 返回的 actions']);
      await sleep(40); // 等运行时的报错通知先到
      const newErrors = server.logs.filter((l) => l.seq > cursor && l.level === 'error').length;
      return { ...r, newErrors, logCursor: server.logSeq, sinceCursor: cursor };
    },
    'run.eval': async (params) => {
      const expr = String(params.expr ?? '');
      const issues = checkEvalExpr(expr);
      if (issues.length) throw new CoreError('EVAL_REJECTED', '表达式用了不允许的写法', issues.map((i) => ({ path: 'expr:' + i.col, reason: i.reason, col: i.col } as ErrorDetail)), ['按 details 改写；可用名字：find、get、query、count、time、input、events、watches、metrics、tables、camera']);
      const ed = requireRunning();
      try { return await server.request(ed, 'ui.eval', { expr }); } catch (e) {
        const msg = (e as Error).message;
        if (/没有在运行/.test(msg)) throw new CoreError('NOT_RUNNING', '游戏没有在运行', [], ['先调用 run_start']);
        throw new CoreError('EVAL_FAILED', msg, [], ['检查实体名和字段名，或者用 run_observe 的 state 查看']);
      }
    },
    'project.status': async (params, c) => {
      const out = (await base['project.status']!(params, c)) as Record<string, unknown> & { hints: string[] };
      const r = S.builder.last;
      const errs = blocking(r);
      out.scripts = { build: S.buildInfo(), errors: errs.length, runtimeErrors: server.running ? S.scriptErrorList().length : 0,
        warnings: (r?.diagnostics.length ?? 0) - errs.length, components: S.builder.manifest?.components.length ?? 0, systems: S.builder.manifest?.systems.length ?? 0 };
      if (errs.length) out.hints.unshift('脚本有 ' + errs.length + ' 个错误：先修改 ' + errs[0]!.file + ':' + errs[0]!.line + '，再调用 script_check');
      return out;
    },
    'docs.components': async () => {
      const defs = listComponentDefs();
      return { markdown: describeComponents(defs), projectComponents: defs.filter((d) => !d.builtin).map((d) => ({ name: d.name, source: d.source ?? null, line: d.line ?? null })) };
    },
    'docs.input': async () => ({ input: await S.inputConfig() }),
  };
}
