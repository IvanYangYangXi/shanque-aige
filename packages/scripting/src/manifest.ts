// 清单提取（docs/04 第 13.4 节第 5 步）：在 node:vm 的新上下文里执行 bundle（超时 1 秒），
// 只运行顶层代码，收集组件定义和系统定义。
import vm from 'node:vm';
import * as sdk from '@aige/sdk';
import { beginCollect, endCollect } from '@aige/sdk/host';
import { componentDefToJson, getComponentDef, type BotDef, type ComponentDef, type SystemDef } from '@aige/core';
import type { Diagnostic } from './diagnostics';
import { mapStack, type BundleMap } from './sourcemap';

/** 项目系统只开放这两个阶段（docs/04 第 13.2.2 节） */
export const SCRIPT_PHASES = ['logic', 'post-logic'] as const;

export interface SystemInfo { name: string; phase: string; query: string[]; before: string[]; after: string[]; file: string; line: number }
/** defineBot 注册的 Bot 策略（无头模拟用，docs/04 第 11.3 节） */
export interface BotInfo { name: string; description: string; params: Record<string, { default?: unknown; description?: string }>; file: string; line: number }
export interface ScriptManifest { buildId: number; components: ComponentDef[]; systems: SystemInfo[]; bots?: BotInfo[] }

const diag = (file: string, line: number, col: number, message: string, hint?: string): Diagnostic => ({
  file, line, col, endLine: line, endCol: col, severity: 'error', source: 'manifest', code: 'aige/manifest', message, ...(hint ? { hint } : {}),
});

export function extractManifest(code: string, bundleName: string, map: BundleMap | null): { manifest: Omit<ScriptManifest, 'buildId'> | null; diagnostics: Diagnostic[] } {
  const comps: { def: ComponentDef; file: string; line: number }[] = [];
  const systems: { def: SystemDef; file: string; line: number }[] = [];
  const bots: { def: BotDef; file: string; line: number }[] = [];
  const where = (stack: string) => mapStack(stack, bundleName, map).top ?? { file: 'scripts', line: 1, col: 1 };
  const out: Diagnostic[] = [];
  beginCollect({
    component(def, stack) { const p = where(stack); comps.push({ def, file: p.file, line: p.line }); },
    system(def, stack) { const p = where(stack); systems.push({ def, file: p.file, line: p.line }); },
    bot(def, stack) { const p = where(stack); bots.push({ def, file: p.file, line: p.line }); },
  });
  try {
    const ctx = vm.createContext({ __aige_sdk: sdk, console: { log() {}, info() {}, warn() {}, error() {}, debug() {} } });
    vm.runInContext(code, ctx, { filename: bundleName, timeout: 1000 });
  } catch (e) {
    const err = e as Error & { code?: string };
    if (err?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') out.push(diag('scripts', 1, 1, '脚本顶层代码执行超过 1 秒（可能有死循环）', '顶层只放 defineComponent / defineSystem 和常量'));
    else {
      const p = mapStack(String(err?.stack ?? ''), bundleName, map).top;
      out.push(diag(p?.file ?? 'scripts', p?.line ?? 1, p?.col ?? 1, '脚本顶层代码抛出异常：' + (err?.message ?? String(e)), '顶层只放 defineComponent / defineSystem 和常量；time、rng、input、events、debug 只能在系统里使用'));
    }
  } finally {
    endCollect();
  }
  if (out.length) return { manifest: null, diagnostics: out };

  const names = new Map<string, { file: string; line: number }>();
  for (const c of comps) {
    if (getComponentDef(c.def.name)?.builtin) { out.push(diag(c.file, c.line, 1, '组件名 ' + c.def.name + ' 和内置组件重名', '换一个名字')); continue; }
    const prev = names.get(c.def.name);
    if (prev) { out.push(diag(c.file, c.line, 1, '组件 ' + c.def.name + ' 重复定义（另一处在 ' + prev.file + ':' + prev.line + '）', '组件名在项目里必须唯一；需要共用时从另一个脚本 import')); continue; }
    names.set(c.def.name, c);
  }
  const sysNames = new Map<string, { file: string; line: number }>();
  for (const s of systems) {
    const d = s.def;
    const prev = sysNames.get(d.name);
    if (prev) out.push(diag(s.file, s.line, 1, '系统 ' + d.name + ' 重复定义（另一处在 ' + prev.file + ':' + prev.line + '）', '系统名在项目里必须唯一'));
    else sysNames.set(d.name, s);
    if (d.name.startsWith('aige.')) out.push(diag(s.file, s.line, 1, '系统名不能以 aige. 开头（留给引擎）'));
    if (!(SCRIPT_PHASES as readonly string[]).includes(d.phase)) out.push(diag(s.file, s.line, 1, '系统 ' + d.name + ' 的 phase 不合法：' + String(d.phase), "项目系统只能用 'logic' 或 'post-logic'"));
    for (const q of d.query ?? []) {
      const n = typeof q === 'string' ? q : (q as ComponentDef | undefined)?.name;
      if (!n || (!names.has(n) && !getComponentDef(n)?.builtin)) out.push(diag(s.file, s.line, 1, '系统 ' + d.name + ' 的 query 里有未定义的组件：' + String(n), '先用 defineComponent 定义，或者从定义它的脚本 import'));
    }
  }
  const botNames = new Map<string, { file: string; line: number }>();
  for (const b of bots) {
    const prev = botNames.get(b.def.name);
    if (prev) out.push(diag(b.file, b.line, 1, 'Bot ' + b.def.name + ' 重复定义（另一处在 ' + prev.file + ':' + prev.line + '）', 'Bot 名在项目里必须唯一'));
    else botNames.set(b.def.name, b);
    if (b.def.name.startsWith('aige.')) out.push(diag(b.file, b.line, 1, 'Bot 名不能以 aige. 开头（留给引擎内置策略）'));
  }
  if (out.length) return { manifest: null, diagnostics: out };
  return {
    manifest: {
      components: comps.map((c) => ({ ...componentDefToJson(c.def), source: c.file, line: c.line })),
      systems: systems.map((s) => ({
        name: s.def.name, phase: s.def.phase,
        query: (s.def.query ?? []).map((q) => (typeof q === 'string' ? q : q.name)),
        before: [...(s.def.before ?? [])], after: [...(s.def.after ?? [])], file: s.file, line: s.line,
      })),
      bots: bots.map((b) => ({ name: b.def.name, description: b.def.description ?? '', params: JSON.parse(JSON.stringify(b.def.params ?? {})) as BotInfo['params'], file: b.file, line: b.line })),
    },
    diagnostics: [],
  };
}
