// 错误上报（docs/05 第 11 节）：编辑器、运行时的未捕获异常和 Core 崩溃写入本地日志；
// 可配置上报地址（默认关闭）。
import { appendFileSync, mkdirSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ErrorEntry {
  at: string;
  level: 'error' | 'warn' | 'info' | 'log' | 'fatal';
  /** core / editor / runtime / player / script / mcp */
  source: string;
  msg: string;
  project?: string;
  /** 同一条消息在去重窗口内重复的次数 */
  count?: number;
}

export interface UserConfig {
  errorReport?: { enabled?: boolean; url?: string };
}

/** 用户级目录：AIGE_USER_DIR，默认 ~/.aige */
export function userDir(): string {
  return process.env.AIGE_USER_DIR ? path.resolve(process.env.AIGE_USER_DIR) : path.join(os.homedir(), '.aige');
}

/** 日志目录：AIGE_LOG_DIR，默认 ~/.aige/logs */
export function logDir(): string {
  return process.env.AIGE_LOG_DIR ? path.resolve(process.env.AIGE_LOG_DIR) : path.join(userDir(), 'logs');
}

export function logFileFor(d = new Date()): string {
  const day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  return path.join(logDir(), 'aige-' + day + '.log');
}

/** 读取 ~/.aige/config.json；环境变量 AIGE_REPORT_URL 优先（设置了就视为开启） */
export async function readUserConfig(): Promise<UserConfig> {
  let cfg: UserConfig = {};
  try { cfg = JSON.parse(await fs.readFile(path.join(userDir(), 'config.json'), 'utf8')) as UserConfig; } catch { /* 没有配置文件 */ }
  const env = process.env.AIGE_REPORT_URL;
  if (env) cfg = { ...cfg, errorReport: { enabled: true, url: env } };
  return cfg;
}

export function reportUrl(cfg: UserConfig): string | null {
  const r = cfg.errorReport;
  return r?.enabled && r.url && /^https?:\/\//.test(r.url) ? r.url : null;
}

/** 同步追加一行（崩溃时进程马上退出，只能同步写） */
export function appendErrorSync(e: ErrorEntry): void {
  try {
    mkdirSync(logDir(), { recursive: true });
    appendFileSync(logFileFor(), JSON.stringify(e) + '\n', 'utf8');
  } catch { /* 写日志失败不能再抛 */ }
}

/** 本地错误日志：去重（同一条消息 10 秒内只记一次，计数累加），可选上报 */
export class ErrorLog {
  private recent = new Map<string, { at: number; entry: ErrorEntry }>();
  private cfg: Promise<UserConfig> = readUserConfig();

  constructor(readonly project?: string) {}

  append(level: ErrorEntry['level'], source: string, msg: string): void {
    const key = level + '|' + source + '|' + msg.slice(0, 300);
    const now = Date.now();
    const hit = this.recent.get(key);
    if (hit && now - hit.at < 10000) { hit.entry.count = (hit.entry.count ?? 1) + 1; return; }
    const entry: ErrorEntry = { at: new Date(now).toISOString(), level, source, msg: msg.slice(0, 8000), project: this.project };
    this.recent.set(key, { at: now, entry });
    if (this.recent.size > 200) for (const [k, v] of this.recent) if (now - v.at > 10000) this.recent.delete(k);
    appendErrorSync(entry);
    void this.upload(entry);
  }

  private async upload(entry: ErrorEntry): Promise<void> {
    const url = reportUrl(await this.cfg);
    if (!url || entry.level === 'info' || entry.level === 'log') return;
    try {
      await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'aige.error/1', ...entry, os: process.platform + ' ' + os.release() }), signal: AbortSignal.timeout(3000) });
    } catch { /* 上报失败忽略 */ }
  }
}

let installed = false;
/** 进程级崩溃记录：未捕获异常写日志后退出；未处理的 Promise 拒绝只记录 */
export function installCrashLogging(source: string, project?: string): void {
  if (installed) return;
  installed = true;
  process.on('uncaughtException', (err) => {
    appendErrorSync({ at: new Date().toISOString(), level: 'fatal', source, msg: source + ' 崩溃：' + (err?.stack ?? String(err)), project });
    process.stderr.write('[aige] 未捕获异常，已写入 ' + logFileFor() + '\n' + (err?.stack ?? String(err)) + '\n');
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    appendErrorSync({ at: new Date().toISOString(), level: 'error', source, msg: '未处理的 Promise 拒绝：' + ((reason as Error)?.stack ?? String(reason)), project });
  });
}

/** 读最近 days 天的日志行（解析失败的行跳过）；project 给定时只保留这个项目和不属于任何项目的条目 */
export async function readRecentErrors(days = 7, project?: string, maxLines = 2000): Promise<{ file: string; entries: ErrorEntry[] }[]> {
  const out: { file: string; entries: ErrorEntry[] }[] = [];
  for (let i = 0; i < days; i++) {
    const f = logFileFor(new Date(Date.now() - i * 86400000));
    let text: string;
    try { text = await fs.readFile(f, 'utf8'); } catch { continue; }
    const entries: ErrorEntry[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line) continue;
      try { const e = JSON.parse(line) as ErrorEntry; if (!project || !e.project || path.resolve(e.project) === path.resolve(project)) entries.push(e); } catch { /* 跳过 */ }
    }
    out.push({ file: path.basename(f), entries: entries.slice(-maxLines) });
  }
  return out;
}
