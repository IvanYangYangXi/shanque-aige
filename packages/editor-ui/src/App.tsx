import { useEffect, useRef, useState } from 'react';
import * as A from './actions';
import { Details, Hierarchy, HistoryPanel, LogsPanel, ProblemsPanel } from './panels';
import { useStore, set, get, type Tool } from './store';
import { Viewport } from './viewport';

function useNarrow() {
  const q = '(max-width: 899px)';
  const [narrow, setNarrow] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q);
    const fn = () => setNarrow(m.matches);
    m.addEventListener('change', fn);
    return () => m.removeEventListener('change', fn);
  }, []);
  return narrow;
}

const TOOLS: { id: Tool; label: string; key: string }[] = [
  { id: 'select', label: '选择', key: 'Q' }, { id: 'move', label: '移动', key: 'W' },
  { id: 'rotate', label: '旋转', key: 'E' }, { id: 'scale', label: '缩放', key: 'R' },
];

function Toolbar() {
  const tool = useStore((s) => s.tool);
  const space = useStore((s) => s.space);
  const playing = useStore((s) => s.playing);
  const conn = useStore((s) => s.conn);
  const project = useStore((s) => s.project);
  const [menu, setMenu] = useState(false);
  return (
    <div className="toolbar">
      <span className="brand" title={project?.root}>山雀 · {project?.displayName ?? '…'}</span>
      <div className="group">
        {TOOLS.map((t) => <button key={t.id} className={tool === t.id ? 'on' : ''} title={t.label + '（' + t.key + '）'} onClick={() => set({ tool: t.id })}>{t.label}</button>)}
        <button title="切换局部/世界坐标（Space）" onClick={() => set({ space: space === 'world' ? 'local' : 'world' })}>{space === 'world' ? '世界' : '局部'}</button>
      </div>
      <div className="group menu-wrap">
        <button onClick={() => setMenu(!menu)}>+ 新建</button>
        {menu && <div className="menu" onMouseLeave={() => setMenu(false)}>
          {([['box', '立方体'], ['sphere', '球体'], ['cylinder', '圆柱'], ['capsule', '胶囊'], ['plane', '平面'], ['point-light', '点光源'], ['spot-light', '聚光灯'], ['empty', '空实体']] as const).map(([k, l]) =>
            <div key={k} className="item" onClick={() => { setMenu(false); void A.createEntity(k); }}>{l}</div>)}
        </div>}
      </div>
      <div className="group">
        <button title="撤销（Ctrl+Z）" onClick={() => A.undo()}>撤销</button>
        <button title="重做（Ctrl+Y）" onClick={() => A.redo()}>重做</button>
      </div>
      <div className="group">
        <button title="2.5D 俯视" onClick={() => A.viewport()?.setCameraPreset('topdown')}>俯视</button>
        <button title="正上方" onClick={() => A.viewport()?.setCameraPreset('top')}>顶视</button>
        <button title="聚焦选中（F）" onClick={() => A.viewport()?.focus()}>聚焦</button>
      </div>
      <div className="group">
        <button className={'play' + (playing ? ' on' : '')} title="开始/停止运行（Ctrl+P）" onClick={() => A.togglePlay()}>{playing ? '■ 停止' : '▶ 运行'}</button>
      </div>
      <span className={'conn ' + conn}>{conn === 'open' ? '已连接' : conn === 'connecting' ? '连接中…' : '已断开，重连中…'}</span>
    </div>
  );
}

function ViewportView() {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stats = useStore((s) => s.stats);
  const count = useStore((s) => s.doc?.entities.length ?? 0);
  const playing = useStore((s) => s.playing);
  const toast = useStore((s) => s.toast);
  const [showToast, setShowToast] = useState(false);
  useEffect(() => {
    const v = new Viewport(box.current!, canvas.current!, {
      onPick: (id, additive) => {
        const sel = get().selection;
        if (!id) { if (!additive) A.select([]); return; }
        A.select(additive ? (sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]) : [id]);
      },
      onTransformCommit: (id, t, mode) => { void A.commitTransform(id, t, mode); },
    });
    A.bindViewport(v);
    v.init().catch((e) => A.getRpc() && console.error('[aige] 视口初始化失败', e));
    return () => { A.bindViewport(null); v.dispose(); };
  }, []);
  useEffect(() => {
    if (!toast) return;
    setShowToast(true);
    const t = setTimeout(() => setShowToast(false), 2200);
    return () => clearTimeout(t);
  }, [toast]);
  return (
    <div className="viewport" ref={box}>
      <canvas ref={canvas} tabIndex={0} />
      <div className="tags">
        <span className="tag">{stats.backend}</span>
        <span className="tag">{stats.fps} fps</span>
        <span className="tag">实体 {count}</span>
        {playing && <span className="tag playing">运行中</span>}
      </div>
      {count <= 4 && !playing && <div className="hint">场景还是空的。可以点「+ 新建」，或者在 WorkBuddy 里说：「帮我在场景里摆 10 个箱子」</div>}
      <div className="help">左键选择 · 右键拖拽旋转 · 中键平移 · 滚轮缩放 · Q/W/E/R · F 聚焦 · Ctrl+Z 撤销</div>
      <div className={'toast' + (showToast ? ' show' : '')}>{toast?.text}</div>
    </div>
  );
}

/** 连不上 Core 超过 3 秒时显示：说明原因和恢复方法，恢复后自动消失 */
function OfflineBanner() {
  const since = useStore((s) => s.disconnectedAt);
  const project = useStore((s) => s.project);
  const [, tick] = useState(0);
  useEffect(() => {
    if (since === null) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [since]);
  if (since === null || Date.now() - since < 3000) return null;
  const secs = Math.round((Date.now() - since) / 1000);
  return (
    <div className="offline">
      <div className="offline-title">连不上编辑器核心（已 {secs} 秒），正在自动重连…</div>
      <div>编辑器核心进程没有在运行。已写盘的修改不会丢，核心恢复后这个页面会自动重新连上。</div>
      <div>恢复方法（任选一种）：</div>
      <ol>
        <li>在 WorkBuddy 对话里说：「打开 {project?.name ?? '这个'} 项目」（需要已启用“山雀-AI游戏编辑器”插件）</li>
        <li>在终端运行：<code>aige open "{project?.root ?? '<项目目录>'}"</code></li>
      </ol>
    </div>
  );
}

function BottomTabs() {
  const tab = useStore((s) => s.bottomTab);
  const nProblems = useStore((s) => s.problems.length);
  const nErrors = useStore((s) => s.logs.filter((l) => l.level === 'error').length);
  return (
    <div className="bottom">
      <div className="tabs">
        <button className={tab === 'history' ? 'on' : ''} onClick={() => set({ bottomTab: 'history' })}>撤销历史</button>
        <button className={tab === 'logs' ? 'on' : ''} onClick={() => set({ bottomTab: 'logs' })}>日志{nErrors ? ' (' + nErrors + ')' : ''}</button>
        <button className={tab === 'problems' ? 'on' : ''} onClick={() => set({ bottomTab: 'problems' })}>问题{nProblems ? ' (' + nProblems + ')' : ''}</button>
      </div>
      <div className="tab-body">{tab === 'history' ? <HistoryPanel /> : tab === 'logs' ? <LogsPanel /> : <ProblemsPanel />}</div>
    </div>
  );
}

function NarrowPanels() {
  const tab = useStore((s) => s.narrowTab);
  const tabs = [['hierarchy', '层级'], ['details', 'Details'], ['history', '撤销历史'], ['logs', '日志']] as const;
  return (
    <div className="narrow-panels">
      <div className="tabs">{tabs.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => set({ narrowTab: k })}>{l}</button>)}</div>
      <div className="tab-body">{tab === 'hierarchy' ? <Hierarchy /> : tab === 'details' ? <Details /> : tab === 'history' ? <HistoryPanel /> : <LogsPanel />}</div>
    </div>
  );
}

function useShortcuts() {
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return;
      const k = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && k === 'z') { e.preventDefault(); void (e.shiftKey ? A.redo() : A.undo()); return; }
      if (ctrl && k === 'y') { e.preventDefault(); void A.redo(); return; }
      if (ctrl && k === 's') { e.preventDefault(); void A.flush(); return; }
      if (ctrl && k === 'd') { e.preventDefault(); void A.duplicateSelected(); return; }
      if (ctrl && k === 'p') { e.preventDefault(); void A.togglePlay(); return; }
      if (ctrl) return;
      if (k === 'q') set({ tool: 'select' });
      else if (k === 'w') set({ tool: 'move' });
      else if (k === 'e') set({ tool: 'rotate' });
      else if (k === 'r') set({ tool: 'scale' });
      else if (k === 'f') A.viewport()?.focus();
      else if (k === ' ') { e.preventDefault(); set({ space: get().space === 'world' ? 'local' : 'world' }); }
      else if (k === 'escape') A.select([]);
      else if (k === 'delete') void A.deleteSelected();
      else if (k === 'f2') { set({ narrowTab: 'details' }); }
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, []);
}

export function App() {
  const narrow = useNarrow();
  useShortcuts();
  return narrow ? (
    <div className="app narrow"><Toolbar /><OfflineBanner /><ViewportView /><NarrowPanels /></div>
  ) : (
    <div className="app wide">
      <OfflineBanner />
      <Toolbar />
      <div className="main">
        <aside className="left"><Hierarchy /></aside>
        <ViewportView />
        <aside className="right"><Details /></aside>
      </div>
      <BottomTabs />
    </div>
  );
}