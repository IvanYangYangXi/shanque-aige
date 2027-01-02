import { translate, useText } from './i18n';
// 新手引导（docs/05 第 10 节）和帮助菜单（导出问题报告，docs/05 第 11 节）。
import { useState } from 'react';
import { useToolbarMenu } from './toolbar-menu';
import * as A from './actions';
import { addLocalLog, get, toast, useStore } from './store';
import { openBackendStatus, restartBackend } from './backend';
import { AgentCatalog, catalogTitle } from './agent-catalog';

const KEY = 'aige.onboarding.v1';

const STEPS: { title: string; body: string }[] = [
  { title: '看场景', body: '按住鼠标右键拖动转视角，同时按 WASD 移动、QE 升降；滚轮推拉，F 聚焦选中的物体。工具栏或「视口」菜单中的「俯视 / 顶视」可切换常用视角。' },
  { title: '用对话改游戏', body: '在已连接山雀的 Agent 中直接说你想要什么，例如：「帮我在地面上摆一圈石柱，中间放一个会发光的球」。改动会实时出现在这里，每次 AI 的修改都可以在「撤销历史」里一键撤销。' },
  { title: '运行试玩', body: '点工具栏的「▶ 运行」（Ctrl+P）就能玩；运行中的变化在停止后会还原。遇到问题可以在「帮助 → 导出问题报告」打包日志发给开发者。' },
];

/** 第一次打开编辑器时自动显示；自动化测试（navigator.webdriver）不自动弹出，避免挡住视口 */
export function shouldShowGuide(): boolean {
  if (navigator.webdriver) return false;
  try { return localStorage.getItem(KEY) !== 'done'; } catch { return false; }
}

export function WelcomeGuide() {
  const tx = useText();
  const [step, setStep] = useState<number | null>(() => (shouldShowGuide() ? 0 : null));
  const playing = useStore((s) => s.playing);
  // 帮助菜单里的「新手引导」会重新打开
  (window as unknown as { __aigeShowGuide?: () => void }).__aigeShowGuide = () => setStep(0);
  if (step === null || playing) return null;
  const s = STEPS[step]!;
  const done = () => { try { localStorage.setItem(KEY, 'done'); } catch { /* 隐私模式 */ } setStep(null); };
  return (
    <div className="guide" role="dialog" aria-label={tx('新手引导')}>
      <div className="guide-head"><b>{step + 1} / {STEPS.length} · {tx.label(s.title)}</b><button className="guide-x" title={tx('关闭')} onClick={done}>×</button></div>
      <div className="guide-body">{tx.label(s.body)}</div>
      <div className="guide-foot">
        <button onClick={done}>{tx('不再显示')}</button>
        {step > 0 && <button onClick={() => setStep(step - 1)}>{tx('上一步')}</button>}
        {step < STEPS.length - 1 ? <button className="on" onClick={() => setStep(step + 1)}>{tx('下一步')}</button> : <button className="on" onClick={done}>{tx('开始')}</button>}
      </div>
    </div>
  );
}

export async function exportReport(): Promise<void> {
  const rpc = A.getRpc();
  if (!rpc) return;
  const st = get().stats;
  try {
    toast(translate('正在导出问题报告…'));
    const r = await rpc.call<{ path: string; bytes: number }>('report.export', { client: { backend: st.backend, gpu: st.gpu, userAgent: navigator.userAgent, screen: screen.width + 'x' + screen.height + '@' + devicePixelRatio } });
    toast(translate('问题报告已导出：') + r.path);
    addLocalLog('info', translate('问题报告已导出（不含资产文件）：') + r.path + '（' + (r.bytes / 1024).toFixed(1) + ' KB）');
  } catch (e) {
    addLocalLog('error', translate('导出问题报告失败：') + (e as Error).message);
  }
}

export function HelpMenu() {
  const tx = useText();
  const [browse, setBrowse] = useState(false);
  const {open, setOpen, ref} = useToolbarMenu();
  return (
    <div ref={ref} className="group menu-wrap">
      <button title={tx('帮助')} aria-expanded={open} onClick={() => setOpen(!open)}>{tx('帮助 ▾')}</button>
      {browse && <AgentCatalog onClose={() => setBrowse(false)} />}
      {open && <div className="menu">
        <button className="item" onClick={() => { setOpen(false); setBrowse(true); }}>{catalogTitle(tx.locale)}</button>
        <div className="item" onClick={() => { setOpen(false); (window as unknown as { __aigeShowGuide?: () => void }).__aigeShowGuide?.(); }}>{tx('新手引导')}</div>
        <div className="item" onClick={() => { setOpen(false); void exportReport(); }}>{tx('导出问题报告…')}</div>
        <div className="sep" />
        <div className="item" onClick={() => { setOpen(false); openBackendStatus(); }}>{tx('后台状态…')}</div>
        <div className="item" onClick={() => { setOpen(false); const p = get().project; if (p) void restartBackend(p.root); }}>{tx('重启后台')}</div>
        <div className="sep" />
        <div className="menu-note">{tx('报告里有日志、环境信息和项目摘要，不含资产文件')}</div>
      </div>}
    </div>
  );
}
