// 导出问题报告（docs/05 第 11 节）：zip 里有日志、环境信息、项目摘要，不含任何资产文件内容。
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ENGINE_VERSION } from '@aige/core';
import type { ProjectService } from '../project';
import { readRecentErrors, readUserConfig, reportUrl, userDir } from './logs';
import { createZip, type ZipEntry } from './zip';

export interface ReportOptions {
  /** 有项目时写项目摘要，报告放 <项目>/build/reports/；否则放 ~/.aige/reports/ */
  project?: ProjectService | null;
  /** Core 内存里的最近日志（运行时、编辑器、Core） */
  recentLogs?: unknown[];
  /** 编辑器页面上报的渲染后端和 GPU */
  client?: Record<string, unknown>;
  /** 用户填写的问题描述 */
  note?: string;
  /** 配置了上报地址时是否同时上传 */
  upload?: boolean;
  outDir?: string;
}

export interface ReportResult {
  path: string;
  bytes: number;
  files: string[];
  uploaded: boolean | null;
  uploadError?: string;
}

const tail = (s: string, n: number) => (s.length > n ? '…（前面省略）\n' + s.slice(-n) : s);

export function environmentInfo(client?: Record<string, unknown>): Record<string, unknown> {
  const cpus = os.cpus();
  return {
    engineVersion: ENGINE_VERSION,
    os: { platform: process.platform, release: os.release(), arch: process.arch, version: typeof os.version === 'function' ? os.version() : undefined },
    cpu: { model: cpus[0]?.model, count: cpus.length },
    memoryGB: Math.round((os.totalmem() / 2 ** 30) * 10) / 10,
    node: process.version,
    electron: process.versions.electron ?? null,
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    at: new Date().toISOString(),
    client: client ?? null,
  };
}

async function walkFiles(root: string, rel: string, filter: (p: string) => boolean): Promise<string[]> {
  const out: string[] = [];
  let items: import('node:fs').Dirent[];
  try { items = await fs.readdir(path.join(root, rel), { withFileTypes: true }); } catch { return out; }
  for (const it of items) {
    const r = rel ? rel + '/' + it.name : it.name;
    if (it.isDirectory()) out.push(...(await walkFiles(root, r, filter)));
    else if (filter(r)) out.push(r);
  }
  return out;
}

/** 项目摘要：只有结构和数量，没有资产内容 */
export async function projectSummary(p: ProjectService): Promise<Record<string, unknown>> {
  const scenes: { path: string; entities: number | null; bytes: number | null }[] = [];
  for (const rel of await p.listScenes()) {
    const st = await p.getScene(rel).catch(() => null);
    const size = await fs.stat(path.join(p.root, rel)).then((s) => s.size).catch(() => null);
    scenes.push({ path: rel, entities: st ? st.doc.entities.length : null, bytes: size });
  }
  const byType: Record<string, { count: number; bytes: number }> = {};
  for (const a of p.assets.index.values()) {
    const t = (byType[a.type] ??= { count: 0, bytes: 0 });
    t.count++;
    t.bytes += a.size;
  }
  const scripts = await walkFiles(p.root, 'scripts', (r) => r.endsWith('.ts'));
  const tables = await walkFiles(p.root, 'tables', (r) => r.endsWith('.json'));
  return {
    name: p.manifest.name,
    displayName: p.manifest.displayName,
    startScene: p.manifest.startScene,
    activeScene: p.activeScene,
    scenes,
    assets: { total: p.assets.index.size, byType, problems: [...p.assets.index.values()].filter((a) => a.problems?.length).map((a) => ({ path: a.path, problems: a.problems })) },
    scripts,
    tables,
    problems: [...p.problems.values()],
    history: p.history.list(20).map((t) => ({ id: t.id, label: t.label, source: t.source, at: t.at })),
  };
}

export async function exportReport(o: ReportOptions): Promise<ReportResult> {
  const p = o.project ?? null;
  const entries: ZipEntry[] = [];
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  entries.push({ name: 'README.txt', data: '山雀（AIGE）问题报告 ' + stamp + '\n\n' + (o.note ? '问题描述：' + o.note + '\n\n' : '') + '包含：env.json（环境信息）、logs/（本地错误日志、Core 日志、最近运行日志）' + (p ? '、project/（项目摘要，不含资产文件）' : '') + '\n' });
  entries.push({ name: 'env.json', data: JSON.stringify(environmentInfo(o.client), null, 2) });
  for (const f of await readRecentErrors(7, p?.root)) entries.push({ name: 'logs/' + f.file.replace(/\.log$/, '.jsonl'), data: f.entries.map((e) => JSON.stringify(e)).join('\n') + '\n' });
  if (o.recentLogs?.length) entries.push({ name: 'logs/recent-run.json', data: JSON.stringify(o.recentLogs, null, 2) });
  if (p) {
    const coreLog = await fs.readFile(path.join(p.root, '.aige', 'core.log'), 'utf8').catch(() => null);
    if (coreLog) entries.push({ name: 'logs/core.log', data: tail(coreLog, 512 * 1024) });
    entries.push({ name: 'project/project.json', data: JSON.stringify(p.manifest, null, 2) });
    entries.push({ name: 'project/summary.json', data: JSON.stringify(await projectSummary(p), null, 2) });
    const wf = await fs.readFile(path.join(p.root, 'design', 'workflow.json'), 'utf8').catch(() => null);
    if (wf) entries.push({ name: 'project/workflow.json', data: wf });
  }
  const zip = createZip(entries);
  const dir = o.outDir ?? (p ? path.join(p.root, 'build', 'reports') : path.join(userDir(), 'reports'));
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'aige-report-' + stamp + '.zip');
  await fs.writeFile(file, zip);
  const result: ReportResult = { path: file, bytes: zip.length, files: entries.map((e) => e.name), uploaded: null };
  if (o.upload) {
    const url = reportUrl(await readUserConfig());
    if (!url) { result.uploaded = false; result.uploadError = '没有配置上报地址（~/.aige/config.json 的 errorReport.enabled / url，或环境变量 AIGE_REPORT_URL）'; }
    else {
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/zip', 'x-aige-report': path.basename(file) }, body: new Uint8Array(zip), signal: AbortSignal.timeout(15000) });
        result.uploaded = r.ok;
        if (!r.ok) result.uploadError = 'HTTP ' + r.status;
      } catch (e) { result.uploaded = false; result.uploadError = (e as Error).message; }
    }
  }
  return result;
}
