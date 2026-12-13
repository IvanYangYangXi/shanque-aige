// 工作流（docs/08 第 3 节、docs/03 第 4.7 节）：七个阶段、每个阶段的检查清单、推进 / 回退 / 跳过 / 人工确认。
// 阶段和检查项的定义在 workflow-stages.json（数据文件）；检查器按 kind 注册，其他模块（脚本、导航、模拟、性能、构建）可以接进来。
import path from 'node:path';
import { toFileText } from '@aige/core';
import STAGES from './workflow-stages.json';
import { CoreError } from './errors';
import { atomicWrite, readTextIfExists } from './fsutil';
import type { TxnSource } from './history';
import type { ProjectService } from './project';

export const WORKFLOW_FORMAT = 'aige.workflow/1';
export const WORKFLOW_FILE = 'design/workflow.json';

export interface CheckDef { id: string; label: string; kind: string; [k: string]: unknown }
export interface StageDef { id: string; label: string; output: string; checks: CheckDef[] }
export const STAGE_DEFS: StageDef[] = (STAGES as { stages: StageDef[] }).stages;

/** 早期模板用过的阶段别名：老项目的 design/workflow.json 读出来时原地归一，不再报「stage 不是已知阶段」。 */
const STAGE_ALIASES: Record<string, string> = { core: 'core-gameplay' };
const canonicalStage = (id: string): string => STAGE_ALIASES[id] ?? id;

export type CheckStatus = 'pass' | 'fail' | 'pending' | 'unavailable';
export interface CheckResult { id: string; label: string; kind: string; manual: boolean; status: CheckStatus; detail?: string }

/** 检查器：返回 pass / fail（带说明）；还没有接入的能力返回 unavailable */
export type WorkflowChecker = (project: ProjectService, def: CheckDef) => Promise<{ status: CheckStatus; detail?: string }>;
const checkers = new Map<string, WorkflowChecker>();

/** 注册检查器（同名覆盖）。例如导航模块注册 navmesh-coverage，模拟模块注册 sim-clear */
export function registerWorkflowCheck(kind: string, fn: WorkflowChecker): void {
  checkers.set(kind, fn);
}

/** 按项目替换某个阶段的检查清单（例如 2D 项目换掉导航类检查，见 workflow-2d.ts）；返回 null 用默认清单 */
export type StageChecksOverride = (project: ProjectService, stage: StageDef) => CheckDef[] | null;
let stageOverride: StageChecksOverride | null = null;
export function registerStageChecks(fn: StageChecksOverride): void { stageOverride = fn; }
/** 3D 项目按实际能力选择专项检查。模板把选项写入项目，未配置时保留通用检查。 */
export const WORKFLOW_FEATURES = ['tables', 'navigation', 'startPath', 'procedural', 'models', 'timedClear', 'mortality'] as const;
type Feature = typeof WORKFLOW_FEATURES[number];

function validFeatures(value: unknown): value is Feature[] {
  return Array.isArray(value) && value.every((v) => WORKFLOW_FEATURES.includes(v)) && new Set(value).size === value.length;
}

const requiresFeature = new Map<string, Feature>([
  ['tables-exist', 'tables'], ['nav-coverage', 'navigation'], ['spawn-to-exit', 'startPath'],
  ['level-chain', 'procedural'], ['placeholder-ratio', 'models'], ['bot-clear', 'timedClear'],
  ['sim-balance', 'mortality'],
]);

export function stageChecksFor(project: ProjectService, stage: StageDef, doc?: WorkflowDoc): CheckDef[] {
  const override = stageOverride?.(project, stage);
  if (override || project.manifest.dimension === '2d') return override ?? stage.checks;
  const features = doc?.features ?? [];
  const checks = stage.checks.filter((c) => {
    const feature = requiresFeature.get(c.id);
    return !feature || features.includes(feature);
  });
  const review = (id: string, label: string) => checks.push({ id, label, kind: 'manual' });
  if (stage.id === 'level' && !features.includes('procedural')) review('flow-review', '完成一次核心流程并验证重试或继续路径');
  if (stage.id === 'polish' && !features.includes('mortality')) review('goal-review', '用实测数据或交互记录核对立项目标');
  return checks;
}

export interface StageState { status: 'pending' | 'active' | 'done' | 'skipped'; doneAt?: string; checks?: Record<string, string>; reason?: string }
export interface WorkflowDoc {
  features?: Feature[];
  format: typeof WORKFLOW_FORMAT;
  stage: string;
  stages: Record<string, StageState>;
  log?: { at: string; action: string; from?: string; to?: string; check?: string; reason?: string; by: TxnSource }[];
}

export class WorkflowService {
  constructor(readonly project: ProjectService) {}

  private get file(): string { return path.join(this.project.root, WORKFLOW_FILE); }

  async read(): Promise<{ doc: WorkflowDoc; text: string | null; error?: string }> {
    const text = await readTextIfExists(this.file);
    const fresh = (): WorkflowDoc => ({ format: WORKFLOW_FORMAT, stage: STAGE_DEFS[0]!.id, stages: { [STAGE_DEFS[0]!.id]: { status: 'active' } } });
    if (text === null) return { doc: fresh(), text };
    try {
      const d = JSON.parse(text) as WorkflowDoc;
      if (!d || typeof d !== 'object' || typeof d.stage !== 'string') return { doc: fresh(), text, error: 'workflow.json 的 stage 不是已知阶段（' + STAGE_DEFS.map((s) => s.id).join(' / ') + '）' };
      // 归一旧模板的非法阶段名（core → core-gameplay）：stage、stages 的键和 log 里的 from/to 一起改。
      // 只在内存里归一，下一次 workflow_update 的 save() 会把文件写成合法阶段；read() 本身不写盘。
      if (d.features !== undefined && !validFeatures(d.features)) throw new Error('features 必须是无重复的能力列表：' + WORKFLOW_FEATURES.join(', '));
      d.stage = canonicalStage(d.stage);
      if (!STAGE_DEFS.some((s) => s.id === d.stage)) return { doc: fresh(), text, error: 'workflow.json 的 stage 不是已知阶段（' + STAGE_DEFS.map((s) => s.id).join(' / ') + '）' };
      d.format = WORKFLOW_FORMAT;
      d.stages ??= {};
      for (const [k, v] of Object.entries(d.stages)) {
        const id = canonicalStage(k);
        if (id === k) continue;
        delete d.stages[k];
        d.stages[id] ??= v;
      }
      if (Array.isArray(d.log)) for (const e of d.log) {
        if (e.from) e.from = canonicalStage(e.from);
        if (e.to) e.to = canonicalStage(e.to);
      }
      return { doc: d, text };
    } catch (e) {
      return { doc: fresh(), text, error: 'workflow.json 不是合法 JSON：' + (e as Error).message };
    }
  }

  async runChecks(stageId: string, doc: WorkflowDoc): Promise<CheckResult[]> {
    const def = STAGE_DEFS.find((s) => s.id === stageId);
    if (!def) return [];
    const saved = doc.stages[stageId]?.checks ?? {};
    const out: CheckResult[] = [];
    for (const c of stageChecksFor(this.project, def, doc)) {
      if (c.kind === 'manual') { out.push({ id: c.id, label: c.label, kind: c.kind, manual: true, status: saved[c.id] === 'pass' ? 'pass' : 'pending', detail: saved[c.id] === 'pass' ? undefined : '需要询问用户后用 workflow_update(action="confirm", check="' + c.id + '") 标记' }); continue; }
      const fn = checkers.get(c.kind);
      if (!fn) { out.push({ id: c.id, label: c.label, kind: c.kind, manual: false, status: 'unavailable', detail: '引擎还没有提供这项自动检查（' + c.kind + '）；可以由用户确认后 workflow_update(action="confirm") 标记' + (saved[c.id] === 'pass' ? '（已人工确认）' : '') }); if (saved[c.id] === 'pass') out[out.length - 1]!.status = 'pass'; continue; }
      try {
        const r = await fn(this.project, c);
        // 自动检查器暂时拿不到结果时，允许人工确认兜底
        if (r.status === 'unavailable' && saved[c.id] === 'pass') r.status = 'pass';
        out.push({ id: c.id, label: c.label, kind: c.kind, manual: false, ...r });
      } catch (e) {
        out.push({ id: c.id, label: c.label, kind: c.kind, manual: false, status: 'fail', detail: '检查出错：' + (e as Error).message });
      }
    }
    return out;
  }

  /** 当前阶段、检查清单和下一步建议（project_status 用） */
  async status() {
    const { doc, error } = await this.read();
    const idx = STAGE_DEFS.findIndex((s) => s.id === doc.stage);
    const def = STAGE_DEFS[idx]!;
    const checks = await this.runChecks(doc.stage, doc);
    const blocking = checks.filter((c) => c.status !== 'pass');
    const hints: string[] = [];
    if (error) hints.push(error);
    if (blocking.length) hints.push('当前阶段「' + def.label + '」还缺：' + blocking.map((c) => c.label + (c.status === 'fail' && c.detail ? '（' + c.detail + '）' : '')).join('；'));
    else if (idx < STAGE_DEFS.length - 1) hints.push('阶段「' + def.label + '」的检查已全部通过：用 workflow_update(action="advance") 进入「' + STAGE_DEFS[idx + 1]!.label + '」');
    return {
      ...(this.project.manifest.dimension === '2d' ? {} : { features: doc.features ?? [], availableFeatures: WORKFLOW_FEATURES }),
      stage: doc.stage, label: def.label, index: idx + 1, total: STAGE_DEFS.length, output: def.output,
      stages: STAGE_DEFS.map((s) => ({ id: s.id, label: s.label, status: doc.stages[s.id]?.status ?? (s.id === doc.stage ? 'active' : 'pending') })),
      checks, blocking: blocking.map((c) => c.id), log: (doc.log ?? []).slice(-5), hints, error,
    };
  }

  private async save(label: string, source: TxnSource, before: string | null, doc: WorkflowDoc): Promise<string> {
    const text = toFileText(doc);
    const write = async (t: string | null) => {
      if (t === null) { const { rm } = await import('node:fs/promises'); await rm(this.file, { force: true }); }
      else await atomicWrite(this.file, t);
      this.project.emitEvent({ type: 'workflow.changed' });
    };
    await write(text);
    const txn = this.project.history.push({ label: source === 'ai' ? 'AI：' + label : label, source, scene: '', changes: [], custom: { undo: () => write(before), redo: () => write(text) } });
    this.project.emitEvent({ type: 'history.changed' });
    return txn.id;
  }

  /**
   * workflow_update：
   * - advance：当前阶段的检查全部通过后进入下一阶段（force=true 时可以带着未通过项推进，必须写 reason）
   * - back / goto：回到指定阶段（必须写 reason）
   * - skip：跳过当前阶段（必须写 reason）
   * - confirm / unconfirm：人工确认（或取消）当前阶段的某个检查项
   */
  async update(o: { action: string; features?: unknown; stage?: string; check?: string; reason?: string; force?: boolean }, source: TxnSource) {
    const { doc, text, error } = await this.read();
    if (error) throw new CoreError('VALIDATION_FAILED', error);
    if (o.features !== undefined && o.action !== 'configure') throw new CoreError('VALIDATION_FAILED', '设置 features 请用 configure');
    const at = new Date().toISOString();
    const idx = STAGE_DEFS.findIndex((s) => s.id === doc.stage);
    const cur = STAGE_DEFS[idx]!;
    const reason = typeof o.reason === 'string' ? o.reason.trim() : '';
    const log = (doc.log ??= []);
    const st = (id: string) => (doc.stages[id] ??= { status: 'pending' });
    let label = '';
    switch (o.action) {
      case 'configure': {
        if (this.project.manifest.dimension === '2d') throw new CoreError('VALIDATION_FAILED', '2D 项目沿用原检查清单');
        if (!validFeatures(o.features)) throw new CoreError('VALIDATION_FAILED', 'features 需传完整列表，不能重复，可用：' + WORKFLOW_FEATURES.join(', '));
        if (!reason) throw new CoreError('VALIDATION_FAILED', '调整检查清单必须提供 reason');
        doc.features = o.features;
        for (const stage of STAGE_DEFS) {
          const saved = doc.stages[stage.id]?.checks;
          if (!saved) continue;
          const active = new Set(stageChecksFor(this.project, stage, doc).map((c) => c.id));
          for (const key of Object.keys(saved)) if (!active.has(key)) delete saved[key];
        }
        label = '调整验收能力：' + (o.features.join(', ') || '通用');
        log.push({ at, action: 'configure', from: doc.stage, reason: label + '。' + reason, by: source });
        break;
      }
      case 'confirm':
      case 'unconfirm': {
        const stageId = o.stage ?? doc.stage;
        const sd = STAGE_DEFS.find((s) => s.id === stageId);
        const c = sd ? stageChecksFor(this.project, sd, doc).find((x) => x.id === o.check) : undefined;
        if (!sd || !c) throw new CoreError('NOT_FOUND', '检查项不存在：' + String(o.check), [], ['当前阶段的检查项：' + stageChecksFor(this.project, cur, doc).map((x) => x.id + '（' + x.label + '）').join('、')]);
        const checks = (st(stageId).checks ??= {});
        if (o.action === 'confirm') checks[c.id] = 'pass'; else delete checks[c.id];
        log.push({ at, action: o.action, check: c.id, reason: reason || undefined, by: source });
        label = (o.action === 'confirm' ? '确认检查项：' : '取消确认：') + c.label;
        break;
      }
      case 'advance':
      case 'skip': {
        if (idx >= STAGE_DEFS.length - 1 && o.action === 'advance') {
          const checks = await this.runChecks(doc.stage, doc);
          const bad = checks.filter((c) => c.status !== 'pass');
          if (bad.length && !o.force) throw new CoreError('VALIDATION_FAILED', '最后一个阶段的检查还没有全部通过', bad.map((c) => ({ path: c.id, reason: c.label + '：' + c.status + (c.detail ? '，' + c.detail : '') })));
          st(doc.stage).status = 'done'; st(doc.stage).doneAt = at;
          log.push({ at, action: 'advance', from: doc.stage, reason: reason || undefined, by: source });
          label = '完成阶段「' + cur.label + '」';
          break;
        }
        const next = STAGE_DEFS[idx + 1]!;
        if (o.action === 'skip' || o.force) {
          if (!reason) throw new CoreError('VALIDATION_FAILED', (o.action === 'skip' ? '跳过阶段' : '强制推进') + '必须写原因', [{ path: 'reason', reason: '例如“用户决定先做关卡，配表后面补”' }]);
        }
        const checks = await this.runChecks(doc.stage, doc);
        const bad = checks.filter((c) => c.status !== 'pass');
        if (o.action === 'advance' && bad.length && !o.force) {
          throw new CoreError('VALIDATION_FAILED', '阶段「' + cur.label + '」还有 ' + bad.length + ' 项检查没有通过', bad.map((c) => ({ path: c.id, reason: c.label + '：' + c.status + (c.detail ? '，' + c.detail : '') })),
            ['先完成这些检查项；需要人工确认的先问用户，再 workflow_update(action="confirm")', '确实要先往下走：带 force=true 和 reason 推进（会记录原因）']);
        }
        const s = st(doc.stage);
        s.status = o.action === 'skip' ? 'skipped' : 'done';
        s.doneAt = at;
        if (reason) s.reason = reason;
        const checksMap = (s.checks ??= {});
        for (const c of checks) if (!c.manual) checksMap[c.id] = c.status;
        st(next.id).status = 'active';
        doc.stage = next.id;
        log.push({ at, action: o.action + (o.force ? '(force)' : ''), from: cur.id, to: next.id, reason: reason || undefined, by: source });
        label = (o.action === 'skip' ? '跳过阶段「' + cur.label + '」' : '进入阶段「' + next.label + '」');
        break;
      }
      case 'back':
      case 'goto': {
        const target = o.action === 'back' && !o.stage ? STAGE_DEFS[idx - 1] : STAGE_DEFS.find((s) => s.id === o.stage);
        if (!target) throw new CoreError('NOT_FOUND', '阶段不存在：' + String(o.stage ?? '（已经是第一个阶段）'), [], ['阶段：' + STAGE_DEFS.map((s) => s.id + '（' + s.label + '）').join('、')]);
        if (!reason) throw new CoreError('VALIDATION_FAILED', '回退或跳转阶段必须写原因', [{ path: 'reason', reason: '例如“试玩后要改核心玩法”' }]);
        const ti = STAGE_DEFS.indexOf(target);
        if (ti === idx) throw new CoreError('VALIDATION_FAILED', '已经在阶段「' + target.label + '」');
        // 回退：目标之后的阶段恢复为未开始；跳到后面：中间的阶段记为跳过
        STAGE_DEFS.forEach((s, i) => {
          if (i === ti) { st(s.id).status = 'active'; delete st(s.id).doneAt; }
          else if (i > ti && ti < idx && i <= idx) st(s.id).status = 'pending';
          else if (i >= idx && i < ti) { st(s.id).status = 'skipped'; st(s.id).reason = reason; }
        });
        doc.stage = target.id;
        log.push({ at, action: o.action, from: cur.id, to: target.id, reason, by: source });
        label = (ti < idx ? '回退到阶段「' : '跳到阶段「') + target.label + '」';
        break;
      }
      default:
        throw new CoreError('VALIDATION_FAILED', '未知操作：' + String(o.action), [{ path: 'action', reason: '可用：configure、advance、back、goto、skip、confirm、unconfirm' }]);
    }
    if (log.length > 200) log.splice(0, log.length - 200);
    const txn = await this.save(label, source, text, doc);
    return { txn, label, status: await this.status() };
  }
}