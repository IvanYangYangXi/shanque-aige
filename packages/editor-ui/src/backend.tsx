import { translate, useText, localizedUrl } from './i18n';
// 后台（Core）断线遮罩、后台状态和重启（docs/05 第 12 节）。
// 编辑器页面由 Core 提供，Core 停了页面还在：遮罩里的“启动后台”调用启动器（127.0.0.1:7210，跨端口 fetch，启动器只对本机来源开放 CORS），
// Core 按原来的端口和 token 起来后页面自动重连。启动器也连不上时给出不用终端的办法和 aige:// 链接。
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { useStore } from './store';

export interface LauncherInfo { build?: string; url: string; projectUrl: string; port: number; token: string }
export interface CoreInfo { pid: number; port: number; startedAt: string; engineVersion: string; idleExitSec: number; editors: number }
type ExitReason = 'idle' | 'stopped' | 'restart' | 'shutdown';

interface BackendState {
  launcher: LauncherInfo | null;
  core: CoreInfo | null;
  /** Core 退出前通知的原因；断线时没有收到通知就是崩溃或被结束 */
  exitReason: ExitReason | null;
  /** 遮罩里按钮的状态 */
  phase: 'idle' | 'starting' | 'waiting' | 'launcher-down' | 'error';
  error: string;
  statusOpen: boolean;
}

export const useBackend = create<BackendState>(() => ({ launcher: null, core: null, exitReason: null, phase: 'idle', error: '', statusOpen: false }));
const setB = (p: Partial<BackendState>) => useBackend.setState(p);

let localRestart: (() => Promise<unknown>) | undefined;
let reconnectNow: () => void = () => {};
/** main.tsx 在 hello 之后调用：记下启动器地址和 Core 信息，清掉断线状态 */
export function backendConnected(hello: { launcher?: LauncherInfo | null; core?: CoreInfo | null }, reconnect: () => void, restart?: () => Promise<unknown>): void {
  localRestart = restart;
  reconnectNow = reconnect;
  setB({ launcher: hello.launcher ?? useBackend.getState().launcher, core: hello.core ?? null, exitReason: null, phase: 'idle', error: '' });
  try { if (hello.launcher) sessionStorage.setItem('aige_launcher', JSON.stringify(hello.launcher)); } catch { /* 隐私模式 */ }
}
/** Core 的 core.exit 事件 */
export function backendExiting(reason: ExitReason): void { setB({ exitReason: reason }); }

try { const s = sessionStorage.getItem('aige_launcher'); if (s) setB({ launcher: JSON.parse(s) as LauncherInfo }); } catch { /* 忽略 */ }

async function callLauncher(api: 'start' | 'stop' | 'restart', project: string): Promise<{ url?: string; pid?: number }> {
  const L = useBackend.getState().launcher;
  if (!L) throw Object.assign(new Error(translate('不知道启动器地址')), { down: true });
  if (L.build && api !== 'stop') {
    const response=await fetch(new URL('/api/build?project='+encodeURIComponent(project),L.url), {
      headers:{'x-aige-launcher-token':L.token}, cache:'no-store', signal:AbortSignal.timeout(4000)
    }).catch(()=>null);
    if(!response) throw Object.assign(new Error(translate('当前版本的启动器未运行，请从原引擎启动项目。')),{down:true});
    const info=await response.json().catch(()=>null);
    if(!response.ok || info?.build!==L.build)
      throw new Error(translate('启动器与当前编辑器版本不一致，已取消启动。请从当前引擎目录重新打开项目。'));
  }
  let r: Response;
  try {
    r = await fetch(L.url.replace(/\/$/, '') + '/api/' + api, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aige-launcher-token': L.token }, body: JSON.stringify({ project }), signal: AbortSignal.timeout(25000) });
  } catch (e) {
    if ((e as Error).name === 'TimeoutError') throw new Error(translate('启动器响应超时，请检查项目 .aige/core.log 后重试'));
    throw Object.assign(new Error(translate('连不上启动器') + ' ' + L.url), { down: true });
  }
  const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: { message?: string }; url?: string; pid?: number };
  if (!j.ok) throw new Error(j.error?.message ?? 'HTTP ' + r.status);
  return j;
}

/** 断线遮罩上的“启动后台” */
export async function startBackend(project: string): Promise<void> {
  setB({ phase: 'starting', error: '' });
  try {
    await callLauncher('start', project);
    if (useStore.getState().conn === 'open') return;
    setB({ phase: 'waiting', exitReason: null });
    reconnectNow();
  } catch (e) {
    setB((e as { down?: boolean }).down ? { phase: 'launcher-down', error: (e as Error).message } : { phase: 'error', error: (e as Error).message });
  }
}

/** 帮助菜单 / 后台状态里的“重启后台” */
export async function restartBackend(project: string): Promise<void> {
  setB({ phase: 'starting', error: '', statusOpen: false });
  try {
    if (localRestart && useStore.getState().conn === 'open') {
      try { await localRestart(); return; }
      catch (e) {
        if (!/当前宿主需要由启动器重启|未知方法|method not found/i.test(String(e))) throw e;
      }
    }
    await callLauncher('restart', project);
    reconnectNow();
  } catch (e) {
    setB({ phase: 'error', statusOpen: true, error: (e as Error).message });
  }
}

export const openBackendStatus = () => setB({ statusOpen: true });

const REASON: Record<ExitReason | 'crash', string> = {
  idle: '没有页面连着的时间超过了空闲退出时间，后台自动退出了。',
  stopped: '后台被停止了（在启动器里点了“停止后台”，或用命令停止）。',
  restart: '正在重启后台…',
  shutdown: '后台进程被关闭了（终端里按了 Ctrl+C、结束了任务或系统关机）。',
  crash: '后台进程意外退出或被结束了。如果反复出现，用“帮助 → 导出问题报告”把日志发给开发者（项目的 .aige/core.log）。',
};

function useTick(on: boolean) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [on]);
}

/** 断线遮罩：收到退出原因时立即显示，否则断线 2.5 秒后显示（短暂抖动不打扰） */
export function BackendOverlay() {
  const tx = useText();
  const since = useStore((s) => s.disconnectedAt);
  const project = useStore((s) => s.project);
  const b = useBackend();
  useTick(since !== null);
  if (since === null) return null;
  const elapsed = Date.now() - since;
  if (!b.exitReason && elapsed < 2500 && b.phase === 'idle') return null;
  const root = project?.root ?? '';
  const restarting = (b.exitReason === 'restart' || b.phase === 'waiting' || b.phase === 'starting') && elapsed < 20000;
  const aigeLink = 'aige://open?project=' + encodeURIComponent(root);
  return (
    <div className="backend-down" role="dialog" aria-label={tx('后台已停止')}>
      <div className="backend-card">
        <div className="backend-title">{restarting ? (b.phase === 'starting' ? tx('正在启动后台…') : tx('正在连接后台…')) : tx('后台已停止')}</div>
        {!restarting && <div className="backend-reason">{tx.label(REASON[b.exitReason ?? 'crash'])}</div>}
        <div className="muted">{tx('项目：')}{project?.displayName ?? ''} <span className="mono">{root}</span></div>
        <div className="muted">{tx('已写盘的修改不会丢；后台起来后这个页面会自动重新连上（地址不变）。')}</div>
        {b.phase === 'error' && <div className="backend-err">{tx('启动失败：')}{b.error}</div>}
        {b.phase !== 'launcher-down' ? (
          <div className="backend-actions">
            <button className="on primary" disabled={b.phase === 'starting' || !root} onClick={() => void startBackend(root)}>{b.phase === 'starting' ? tx('启动中…') : tx('启动后台')}</button>
            {b.launcher && <a className="link" href={localizedUrl(b.launcher.projectUrl)} rel="noreferrer">{tx('返回 Hub')}</a>}
          </div>
        ) : (
          <div className="backend-help">
            <div className="backend-err">{tx('启动器也没有运行（')}{b.error}{tx('）。启动器由 Agent 的山雀 MCP 连接器或桌面版托管，任选一种办法：')}</div>
            <ol>
              <li>{tx('在已连接山雀的 Agent 对话里说：「打开山雀项目')} {project?.name ?? ''}」</li>
              <li>{tx('点这个链接（安装时注册了 aige:// 链接才有效）：')}<a className="link" href={aigeLink}>{tx('启动')} {project?.displayName ?? tx('项目')}</a></li>
              <li>{tx('在终端运行：')}<code>aige launcher</code> {tx('并保持运行，然后点击重试。也可以在另一个常驻终端运行')} <code>aige core --project "{root}" --idle-exit 0 --log-file</code></li>
            </ol>
            <div className="backend-actions"><button onClick={() => void startBackend(root)}>{tx('重试')}</button></div>
          </div>
        )}
      </div>
    </div>
  );
}

/** 后台状态（帮助菜单 / 工具栏连接状态点开） */
export function BackendStatus({ refresh }: { refresh: () => Promise<CoreInfo | null> }) {
  const tx = useText();
  const fmtDur = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? s + ' ' + tx('秒') : s < 3600 ? Math.floor(s / 60) + ' ' + tx('分') + ' ' + (s % 60) + ' ' + tx('秒') : Math.floor(s / 3600) + ' ' + tx('小时') + ' ' + Math.floor((s % 3600) / 60) + ' ' + tx('分'); };
  const b = useBackend();
  const conn = useStore((s) => s.conn);
  const project = useStore((s) => s.project);
  const [info, setInfo] = useState<CoreInfo | null>(null);
  const [launcherOk, setLauncherOk] = useState<boolean | null>(null);
  useTick(b.statusOpen);
  useEffect(() => {
    if (!b.statusOpen) return;
    void refresh().then(setInfo).catch(() => setInfo(null));
    setLauncherOk(null);
    if (b.launcher) void fetch(b.launcher.url.replace(/\/$/, '') + '/api/ping').then((r) => setLauncherOk(r.ok)).catch(() => setLauncherOk(false));
  }, [b.statusOpen]);
  if (!b.statusOpen) return null;
  const c = info ?? b.core;
  const close = () => setB({ statusOpen: false });
  return (
    <div className="backend-down soft" onClick={close}>
      <div className="backend-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={tx('后台状态')}>
        <div className="backend-title">{tx('后台状态')}</div>
        {b.error && <div className="backend-err" role="alert">{b.error}</div>}
        <table className="backend-table"><tbody>
          <tr><td>{tx('连接')}</td><td>{conn === 'open' ? tx('已连接') : tx('已断开')}</td></tr>
          <tr><td>{tx('进程')}</td><td className="mono">{c ? 'pid ' + c.pid + ' ' + tx('· 端口') + ' ' + c.port : '—'}</td></tr>
          <tr><td>{tx('已运行')}</td><td>{c ? fmtDur(Date.now() - Date.parse(c.startedAt)) : '—'}</td></tr>
          <tr><td>{tx('空闲退出')}</td><td>{c ? (c.idleExitSec ? tx('没有页面和连接器连着') + ' ' + fmtDur(c.idleExitSec * 1000) + ' ' + tx('后退出') : tx('不自动退出')) : '—'}</td></tr>
          <tr><td>{tx('编辑器页面')}</td><td>{c ? c.editors + ' ' + tx('个') : '—'}</td></tr>
          <tr><td>{tx('启动器')}</td><td>{b.launcher ? <><a className="link" href={localizedUrl(b.launcher.projectUrl)} target="_blank" rel="noreferrer">{b.launcher.url}</a>{launcherOk === null ? '' : launcherOk ? ' ' + tx('· 运行中') : ' ' + tx('· 没有运行')}</> : '—'}</td></tr>
        </tbody></table>
        <div className="backend-actions">
          <button className="on primary" disabled={!project || b.phase === 'starting'} title={tx('保存并重启后台（运行中的游戏会停止）')} onClick={() => project && void restartBackend(project.root)}>{tx('重启后台')}</button>
          <button onClick={close}>{tx('关闭')}</button>
        </div>
      </div>
    </div>
  );
}
