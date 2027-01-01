import { useText, useLocale, setLocale } from './i18n';
import { useEffect, useRef, useState } from 'react';
import * as A from './actions';
import { Details, Hierarchy, HistoryPanel, LogsPanel, ProblemsPanel } from './panels';
import { AssetBrowser, AssetInspector, ASSET_MIME } from './assets-panel';
import { ImageViewer } from './image-viewer';
import { ask, ContextMenu, Dialog, overlayOpen } from './overlays';
import { useStore, set, get, type Tool, type AoMode, type AaMode, type BloomMode } from './store';
import { Divider } from './divider';
import { AnimationDock } from './panels';
import { SideViews, ViewLayout } from './side-views';
import { Viewport } from './viewport';
import { SceneSwitcher, TablesPanel, WorkflowPanel } from './tables-panel';
import { WorldToolbar } from './world-tools';
import { TwoDToolbar, useTwoD } from './two-d-editor';
import { SpriteAnimEditor } from './sprite-anim-editor';
import { PlayDebugBar } from './play-debug';
import type { SceneDoc } from '@aige/core';
import { ExtMenu, ExtPanelBody, ExtPanelTabs } from './extensions';
import { DEFAULT_GFX_MODE, GFX_LABEL, GFX_MODES } from './gfx-mode';
import { HelpMenu, WelcomeGuide } from './onboarding';
import { CloudButton } from './cloud-dialog';
import { ModuleButton } from './module-dialog';
import { duckOps } from './robotics/bake';
import { ShareButton, ShareDialog } from './share-dialog';
import { handleUiKey, setMode, UiCanvas, UiLeft, UiProps, useUi } from './ui-editor';
import { useToolbarMenu } from './toolbar-menu';
import { useBackend, BackendOverlay, BackendStatus, openBackendStatus, type CoreInfo } from './backend';
import { DeviceInfo, DeviceMenu, handleDeviceKey, useDeviceStage } from './device-preview';
import { CAM_SPEED_DEFAULT, CAM_SPEED_SLIDER_MAX, camSpeedFromSlider, camSpeedLabel, camSpeedToSlider } from './camera';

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

const CREATION_GROUPS = [
  ['基础形体', [['box','立方体'], ['sphere','球体'], ['cylinder','圆柱'], ['capsule','胶囊'], ['plane','平面']]],
  ['灯光', [['directional','方向光（太阳）'], ['point-light','点光源'], ['spot-light','聚光灯'], ['sky-light','天光']]],
  ['相机与后处理', [['camera','相机'], ['post','后处理体积']]],
  ['音频', [['audio-source','场景音源']]],
  ['环境', [['height-fog','指数高度雾'], ['local-fog','局部雾'], ['water-surface','动态水面']]],
  ['道路与曲线', [['road','道路（曲线）'], ['curve','独立曲线'], ['junction','路口']]],
  ['区域', [['region','盒形区域'], ['polygon','多边形区域']]],
] as const;

function CreationMenu({ close }: { close: () => void }) {
  const tx = useText();
  const [active, setActive] = useState(0);
  const create = (kind: A.NewKind) => { close(); void A.createEntity(kind); };
  return <div className="menu create-list">
    <div>{CREATION_GROUPS.map(([label], i) =>
      <button className="item" key={label} aria-expanded={i === active}
        onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onClick={() => setActive(i)}>
        {tx(label)}<span>›</span>
      </button>)}
      <button className="item" onClick={() => create('empty')}>{tx('空实体')}</button>
    </div>
    <div>{CREATION_GROUPS[active]![1].map(([kind, label]) =>
      <button className="item" key={kind} onClick={() => create(kind)}>{tx(label)}</button>)}</div>
  </div>;
}

const paths = {
  back: 'M15 5l-7 7 7 7',
  select: 'M4 3l16 9-7 1-3 7z',
  move: 'M12 2v20M2 12h20M9 5l3-3 3 3M5 9l-3 3 3 3M19 9l3 3-3 3M9 19l3 3 3-3',
  rotate: 'M4 10a8 8 0 1 1 2 8M4 4v6h6',
  scale: 'M13 4h7v7M20 4l-9 9M8 7H4v13h13v-4',
  undo: 'M9 5l-6 6 6 6M3 11h11a6 6 0 0 1 6 6v2',
  redo: 'M15 5l6 6-6 6M21 11H10a6 6 0 0 0-6 6v2',
  save: 'M4 3h13l4 4v14H4zM8 3v6h8V3M8 21v-8h9v8',
  focus: 'M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  scene: 'M12 2L3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10',
  ui: 'M3 4h18v16H3zM3 9h18M10 9v11',
};
function Icon({name}:{name:keyof typeof paths}) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

function HubButton() {
  const tx = useText();
  const launcher = useBackend(s => s.launcher);
  const [pending, setPending] = useState(false);
  async function goBack() {
    if (!launcher || pending) return;
    setPending(true);
    try {
      const ping = await fetch(new URL('/api/ping', launcher.url), { cache:'no-store', signal:AbortSignal.timeout(2500) })
        .then(r => r.ok ? r.json() : null).catch(() => null);
      if (ping?.name !== 'aige-launcher' || !ping.hub) {
        await ask({title:tx('无法连接山雀 Hub'),message:tx('请先启动原引擎的 Hub（')+launcher.url+tx('），再点返回。当前工程仍在编辑器中。'),okLabel:tx('知道了')});
        return;
      }
      if (get().playing) {
        if (await ask({ title:tx('停止运行并返回 Hub？'), message:tx('会结束当前试玩并保存编辑内容，工程后台继续运行。'),okLabel:tx('停止并返回') }) === null) return;
        if (get().playing) await A.getRpc().call('run.stop');
      }
      await A.getRpc().call('file.flush');
      location.assign(launcher.projectUrl);
    } catch (e) {
      await ask({title:tx('已留在编辑器'),message:tx('返回前未能完成保存或停止试玩：')+(e as Error).message,okLabel:tx('知道了')});
    } finally { setPending(false); }
  }
  return <button className="hub-back" title={tx('保存并返回山雀 Hub，保留工程后台')} aria-label={tx('返回山雀 Hub')} disabled={pending || !launcher} onClick={()=>void goBack()}>
    <Icon name="back" /><img src="./shanque-128.png" alt="" width="23" height="23"/><span><span className="hub-verb">{tx('返回')} </span>Hub</span>
  </button>;
}

function CameraTools() {
  const tx = useText();
  return <div className="group camera-tools">
    <button title={tx('2.5D 俯视')} onClick={() => A.viewport()?.setCameraPreset('topdown')}>{tx('俯视')}</button>
    <button title={tx('正上方')} onClick={() => A.viewport()?.setCameraPreset('top')}>{tx('顶视')}</button>
    <button title={tx('聚焦选中（F）')} onClick={() => A.viewport()?.focus()}><Icon name="focus"/>{tx('聚焦')}</button>
  </div>;
}

function RoboticsButton() {
  const tx = useText();
  const playing = useStore(s => s.playing);
  const project = useStore(s => s.project);
  const direct = new URLSearchParams(location.search).get('robotics');
  const [open, setOpen] = useState(() => direct === '1' || direct === 'live');
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (!open || !project || !dialog.current) return;
    dialog.current.showModal();
    let writing = false;
    const receive = async (e: MessageEvent) => {
      if (e.origin !== location.origin || e.source !== frame.current?.contentWindow || writing) return;
      if (e.data === 'shanque.robotics.close') dialog.current?.close();
      if (e.data?.kind !== 'shanque.robotics.bake') return;
      writing = true;
      try {
        if (get().playing || !get().doc || useTwoD.getState().enabled) throw Error(tx('请先打开 3D 场景并停止试玩'));
        const result = await A.edit('机器人 · 写入鸭头关键帧',duckOps(e.data.angle,e.data.yaw));
        if (!result?.refs.base) throw Error(tx('写入失败，请查看编辑器日志'));
        dialog.current?.close();
        setMode('scene');
        A.select([result.refs.base]);
        requestAnimationFrame(()=>A.viewport()?.focus([result.refs.base]));
      } catch (error) {
        frame.current?.contentWindow?.postMessage({kind:'shanque.robotics.error',message:String(error)},location.origin);
      } finally { writing = false; }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [open, project]);
  return <>
    <button data-testid="open-robotics" disabled={!project || playing} title={playing ? tx('停止试玩后打开机器人实验室') : tx('机器人实验室 · MuJoCo')} onClick={()=>setOpen(true)}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="4" y="7" width="16" height="13" rx="4"/><path d="M12 7V3m-2 0h4M9 12v3m6-3v3M1 12v4m22-4v4"/></svg>{tx('机器人')}
    </button>
    {open && project && <dialog className="robot-lab" ref={dialog} aria-label={tx('机器人实验室')} onClose={() => {
      setOpen(false);
      const u = new URL(location.href);
      if (u.searchParams.has('robotics')) {
        u.searchParams.delete('robotics');
        history.replaceState(history.state, '', u);
      }
    }}>
      <iframe ref={frame} title={tx('山雀机器人实验室')} src={'./robotics/index.html?project='+encodeURIComponent(project.name)+(direct==='live'?'&mode=live':'')} />
    </dialog>}
  </>;
}

function LanguageButton() {
  const locale = useLocale();
  const english = locale === 'en';
  const label = english ? 'Switch to Simplified Chinese' : '切换为英语';
  return <button className="language" data-testid="language" title={label} aria-label={label}
    onClick={() => setLocale(english ? 'zh-CN' : 'en')}>
    <svg aria-hidden="true" viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4">
      <circle cx="10" cy="10" r="8"/><ellipse cx="10" cy="10" rx="3.7" ry="8"/><path d="M2 10h16"/>
    </svg>
    <span lang={english ? 'zh-CN' : 'en'}>{english ? '中文' : 'EN'}</span>
  </button>;
}

function Toolbar() {
  const tx = useText();
  const tool = useStore(s => s.tool);
  const space = useStore(s => s.space);
  const playing = useStore(s => s.playing);
  const conn = useStore(s => s.conn);
  const project = useStore(s => s.project);
  const mode = useUi(s => s.mode);
  const twoD = useTwoD(s => s.enabled);
  const create = useToolbarMenu();
  const more = useToolbarMenu();
  const status = conn === 'open' ? tx('已连接') : conn === 'connecting' ? tx('连接中…') : tx('后台已断开');
  return (
    <header className="toolbar">
      <div className="project-bar">
        <HubButton />
        <div className="project-path">
          <span className="brand" title={project?.root}>{project?.displayName ?? '…'}</span>
          <SceneSwitcher />
        </div>
        <div className="group mode-switch" role="group" aria-label={tx('编辑模式')}>
          <button className={mode === 'scene' ? 'on' : ''} aria-pressed={mode === 'scene'} title={tx('场景编辑（3D 视口）')} onClick={() => setMode('scene')}><Icon name="scene"/>{tx('场景')}</button>
          <button className={mode === 'ui' ? 'on' : ''} aria-pressed={mode === 'ui'} title={tx('游戏界面编辑（ui/*.ui.json：HUD、菜单、对话框）')} onClick={() => setMode('ui')}><Icon name="ui"/>{tx('界面')}</button>
        </div>
        <div className="project-actions" ref={more.ref}>
          <button className="more-button" aria-expanded={more.open} onClick={()=>more.setOpen(!more.open)}>{tx('更多 ▾')}</button>
          <div className={'project-options'+(more.open?' expanded':'')}>
            <RoboticsButton />
            <ModuleButton />
            <ExtMenu />
            <HelpMenu />
            <CloudButton />
            <ShareButton />
          </div>
        </div>
        <LanguageButton />
        <button className={'conn '+conn} title={status+' ' + tx('· 查看后台状态')} aria-label={status+tx('，查看后台状态')} onClick={openBackendStatus}><span>{status}</span></button>
        <button className={'play' + (playing ? ' on' : '')} title={tx('开始/停止运行（Ctrl+P）')} onClick={() => A.togglePlay()}>{playing ? tx('■ 停止') : tx('▶ 运行')}</button>
      </div>
      <div className={'edit-bar'+(twoD?' is-2d':'')} role="group" aria-label={tx('编辑工具')}>
        <div className="group edit-history">
          <button title={tx('保存（Ctrl+S）')} aria-label={tx('保存')} onClick={() => void A.flush()}><Icon name="save"/></button>
          <button title={tx('撤销（Ctrl+Z）')} aria-label={tx('撤销')} onClick={() => void A.undo()}><Icon name="undo"/></button>
          <button title={tx('重做（Ctrl+Y）')} aria-label={tx('重做')} onClick={() => void A.redo()}><Icon name="redo"/></button>
        </div>
        {mode === 'scene' && <>
          <div ref={create.ref} className="group menu-wrap create-wrap">
            <button aria-expanded={create.open} onClick={() => create.setOpen(!create.open)}>{tx('+ 新建')}</button>
            {create.open && <CreationMenu close={() => create.setOpen(false)} />}
          </div>
          <div className="group transform-tools">
            {TOOLS.map(t => <button key={t.id} className={tool === t.id ? 'on' : ''} aria-label={tx.label(t.label)} aria-pressed={tool === t.id} title={tx.label(t.label) + '（' + t.key + '）'} onClick={() => set({ tool: t.id })}>
              <Icon name={t.id}/><span>{tx.label(t.label)}</span>
            </button>)}
            <button title={tx('切换局部/世界坐标（Space）')} onClick={() => set({ space: space === 'world' ? 'local' : 'world' })}>{space === 'world' ? tx('世界') : tx('局部')}</button>
          </div>
          <div className="scene-tools"><WorldToolbar /><TwoDToolbar /></div>
          <div className="view-tools"><CameraTools /><ViewMenu /><DeviceMenu /></div>
        </>}
      </div>
    </header>
  );
}

/** 视口设置菜单：游戏视图（G）和各项显示开关 */
function ViewMenu() {
  const tx = useText();
  const vs = useStore((s) => s.viewSettings);
  const gameView = useStore((s) => s.gameView);
  const gfx = useStore((s) => s.stats.gfxMode ?? DEFAULT_GFX_MODE);
  const lowGfx = useStore((s) => s.stats.lowGfx ?? false);
  const camSpeed = useStore((s) => s.stats.camSpeed);
  const {open, setOpen, ref} = useToolbarMenu();
  const setCamSpeed = (v: number) => A.viewport()?.cam.setSpeed(v);
  const item = (label: string, on: boolean, fn: () => void, hint?: string) => (
    <label className="item check"><input type="checkbox" checked={on} onChange={fn} /> {label}{hint && <span className="muted"> {hint}</span>}</label>
  );
  return (
    <div ref={ref} className="group menu-wrap">
      <button aria-expanded={open} className={gameView ? 'on' : ''} title={tx('视口设置')} onClick={() => setOpen(!open)}>{tx('视口 ▾')}</button>
      {open && <div className="menu view-options">
        <CameraTools />
        {item(tx('游戏视图'), gameView, () => A.toggleGameView(), 'G')}
        <div className="sep" />
        <div className="menu-note">{tx('编辑视图显示：')}</div>
        {item(tx('选中描边'), vs.outline, () => A.setViewSetting('outline', !vs.outline))}
        {item(tx('网格'), vs.grid, () => A.setViewSetting('grid', !vs.grid))}
        {item(tx('编辑器图标（灯光、相机、天光）'), vs.icons, () => A.setViewSetting('icons', !vs.icons))}
        <div className="sep" />
        <div className="menu-note">{tx('相机移动速度（m/s，记在本机，立即生效）：')}</div>
        <div className="cam-speed" data-cam-speed={camSpeedLabel(camSpeed)}>
          <button data-cam-step="down" title={tx('减速 ×0.8')} onClick={() => setCamSpeed(camSpeed * 0.8)}>−</button>
          <input type="range" min={0} max={CAM_SPEED_SLIDER_MAX} step={1} value={Math.round(camSpeedToSlider(camSpeed))}
            title={tx('对数刻度 0.25～400 m/s')} aria-label={tx('相机移动速度')} onChange={(e) => setCamSpeed(camSpeedFromSlider(Number(e.target.value)))} />
          <span className="mono" data-cam-value>{camSpeedLabel(camSpeed)}</span>
          <button data-cam-step="up" title={tx('加速 ×1.25')} onClick={() => setCamSpeed(camSpeed * 1.25)}>+</button>
          <button data-cam-reset title={tx('恢复默认 6 m/s')} onClick={() => setCamSpeed(CAM_SPEED_DEFAULT)}>{tx('重置')}</button>
        </div>
        <div className="menu-note">{tx('只影响按住右键的 WASDQE 飞行（Shift 临时 ×3），中键平移和滚轮推拉不受影响；按住右键时滚轮也能调速。')}</div>
        <div className="sep" />
        <div className="menu-note">{tx('画质（记在本机，点了立即生效）：')}</div>
        {GFX_MODES.map((m) =>
          <div key={m} className={'item' + (gfx === m ? ' on' : '')} data-gfx={m} title={m === 'normal' ? tx('按设备分辨率、开阴影') : tx('16 万像素预算、关阴影')} onClick={() => { A.viewport()?.setGfxMode(m); setOpen(false); }}>
            {gfx === m ? '● ' : '○ '}{tx.label(GFX_LABEL[m])}
          </div>)}
        <div className="menu-note">{tx('当前：')}{lowGfx ? tx('低画质（16 万像素、关阴影）') : tx('正常（按设备分辨率、开阴影）')}{tx('。静止时不会重复重画，有输入或相机变化才逐帧绘制；软件渲染下的性能适配由引擎按页面实际渲染器自动完成，不在这里选。想临时强制可给编辑器地址加 ?gfx=low（不覆盖这里的选择）。')}</div>
        <div className="sep" />
        <div className="menu-note">{tx('渲染设置（记在本机，立即生效；与画质档位分开）：')}</div>
        <label className="item" data-render="ao"><span>{tx('环境遮蔽')}</span>
          <select aria-label={tx('环境遮蔽')} value={vs.ao} onChange={(e) => A.setViewSetting('ao', e.target.value as AoMode)}>
            <option value="off">{tx('关闭（禁用）')}</option><option value="gtao-half">{tx('GTAO 半分辨率')}</option>
            <option value="gtao-full">{tx('GTAO 全分辨率')}</option><option value="ssao">SSAO</option>
          </select></label>
        {item(tx('接触阴影（可与 AO 叠加）'), vs.contact, () => A.setViewSetting('contact', !vs.contact))}
        {item(tx('GTAO 降噪（去斜面噪点）'), vs.aoDenoise, () => A.setViewSetting('aoDenoise', !vs.aoDenoise))}
        <label className="item" data-render="aa"><span>{tx('抗锯齿')}</span>
          <select aria-label={tx('抗锯齿')} value={vs.aa} onChange={(e) => A.setViewSetting('aa', e.target.value as AaMode)}>
            <option value="msaa">{tx('MSAA 4×（默认）')}</option><option value="fxaa">FXAA</option>
            <option value="smaa">SMAA</option><option value="traa">{tx('TRAA 时域（临时关 MSAA）')}</option>
          </select></label>
        <label className="item" data-render="bloom"><span>Bloom</span>
          <select aria-label="Bloom" value={vs.bloom} onChange={(e) => A.setViewSetting('bloom', e.target.value as BloomMode)}>
            <option value="off">{tx('关闭（禁用）')}</option><option value="low">{tx('低')}</option><option value="mid">{tx('中')}</option><option value="high">{tx('高')}</option>
          </select></label>
        <label className="item" data-render="aoRadius"><span>{tx('AO 半径')}</span>
          <input type="range" min={0.1} max={4} step={0.1} value={vs.aoRadius} aria-label={tx('AO 半径')}
            onChange={(e) => A.setViewSetting('aoRadius', Number(e.target.value))} /></label>
        {item(tx('静止也逐帧渲染'), vs.continuous, () => A.setViewSetting('continuous', !vs.continuous), tx('时域 AA 自动开'))}
        <div className="menu-note">{tx('时域 AA 需要连续帧历史，开启后自动逐帧渲染，动画与特效也不会冻结。接触阴影沿启用投影的方向光、点光和聚光灯检测近距离遮挡。GTAO 原始 horizon 采样有噪点，降噪用 three 的 DenoiseNode（软件渲染下开销明显：贴脸视角约 15 → 7 fps，只在需要看效果时开）。软件渲染（SwiftShader）下 GTAO 半分辨率交互期实测约 14 fps（全关时 47）。AO 半径只作用于 SSAO。')}</div>
      </div>}
    </div>
  );
}

function CameraSwitcher() {
  const tx = useText();
  const doc = useStore(s=>s.doc);
  const id = useStore(s=>s.pilotId);
  const locked = useStore(s=>s.pilotLocked);
  const flat = useTwoD(s=>s.enabled);
  const clean = useStore(s=>s.gameView);
  const cameras = doc?.entities.filter(e=>e.components.Camera);
  if (flat || clean || !cameras?.length) return null;
  return <div className={'camera-switcher'+(id?' active':'')}>
    <select aria-label={tx('视口相机')} value={id??''} onChange={e=>{
      A.viewport()?.switchCamera(e.target.value||null);
      e.currentTarget.blur();
    }}>
      <option value="">{tx('自由视角')}</option>
      {cameras.map((e,i)=><option key={e.id} value={e.id}>
        {i+1} · {e.name}{(e.components.Camera as {main:boolean}).main?tx('（主）'):''}
      </option>)}
    </select>
    {id && <>
      <button aria-pressed={!locked} title={tx('跟随时移动视口会修改场景相机，锁定后只预览')} onClick={()=>A.viewport()?.lockPilot(!locked)}>{locked?tx('已锁定'):tx('跟随编辑')}</button>
      <button title={tx('返回自由视角（Esc）')} onClick={()=>A.viewport()?.switchCamera(null)}>{tx('退出')}</button>
    </>}
  </div>;
}

function ViewportView({children}:{children:React.ReactNode}) {
  const tx = useText();
  const outer = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const mask = useRef<HTMLCanvasElement>(null);
  useDeviceStage(outer, box, mask);
  const stats = useStore((s) => s.stats);
  const empty = useStore(s => !!s.doc && s.doc.entities.length <= 4 && !s.doc.settings?.world);
  const count = useStore((s) => s.doc?.entities.length ?? 0);
  const playing = useStore((s) => s.playing);
  const gameView = useStore((s) => s.gameView);
  const toast = useStore((s) => s.toast);
  const [showToast, setShowToast] = useState(false);
  useEffect(() => {
    const v = new Viewport(box.current!, canvas.current!, {
      onPick: (id, additive) => {
        const sel = get().selection;
        if (!id) { if (!additive) A.select([]); return; }
        A.select(additive ? (sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]) : [id]);
      },
      onTransformCommit: A.commitTransform,
      refreshAssets: () => A.refreshAssets(),
      loadScene: async (scene) => (await A.getRpc().call<{ doc: SceneDoc }>('scene.get', { scene })).doc,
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
  const onDragOver = (e: React.DragEvent) => { if (e.dataTransfer.types.includes(ASSET_MIME)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } };
  const onDrop = (e: React.DragEvent) => {
    const guid = e.dataTransfer.getData(ASSET_MIME);
    const v = A.viewport();
    if (!guid || !v) return;
    e.preventDefault();
    e.stopPropagation();
    void A.dropAsset(guid, v.dropPoint(e.clientX, e.clientY), v.entityAt(e.clientX, e.clientY));
  };
  return (
    <div className="viewport" ref={outer} onDragOver={onDragOver} onDrop={onDrop}>
      {/* 舞台：画布、游戏 UI、触屏控件；设备预览时按设备比例缩放居中（docs/05 第 3.2 节） */}
      <div className="vp-stage" ref={box}>
        <canvas ref={canvas} tabIndex={0} />
        <canvas className="device-mask" ref={mask} />
      </div>
      <DeviceInfo />
      <div className="viewport-header" hidden={playing}>
      <div className="tags">
        <span className="tag">{stats.backend}</span>
        <span className="tag" title={tx('呈现帧率（页面 requestAnimationFrame 的频率），受显示器刷新率和垂直同步限制：60Hz 屏最多 60 fps，不代表渲染能力上限。光栅化跟不上时会掉到 30 / 20 fps')}>{tx('帧率')} {stats.fps}</span>
        <span className={'tag' + (stats.lowGfx ? ' warn' : '')} title={tx('画质：') + tx.label(GFX_LABEL[stats.gfxMode ?? DEFAULT_GFX_MODE]) + (stats.lowGfx ? tx('（低画质编辑）') : tx('（正常画质）')) + tx('。在工具栏「视口 ▾ → 画质」里切换，选择会记住。') + (stats.software ? tx('这个页面没有用到显卡（') + stats.gpu + tx('），画面由 CPU 绘制，阴影贴图已按后端能力降尺寸。') : '')}>
          {tx('画质：')}{tx.label(GFX_LABEL[stats.gfxMode ?? DEFAULT_GFX_MODE])}
        </span>
        <span className="tag" data-cam-tag title={tx('编辑器相机飞行速度（按住右键 + WASDQE，Shift 临时 ×3）。在「视口 ▾ → 相机移动速度」里调整，或按住右键时滚轮调速；记在本机。')}>{tx('相机')} {camSpeedLabel(stats.camSpeed)} m/s</span>
        <span className="tag">{tx('实体')} {count}</span>
        {gameView && <span className="tag">{tx('游戏视图（G）')}</span>}
      </div>
      {!playing && <div className="view-controls"><CameraSwitcher />{children}</div>}
      </div>
      {playing && <WatchBar />}
      {empty && !playing && !gameView && <div className="hint">{tx('场景还是空的。可以点「+ 新建」，或者在已连接山雀的 Agent 中说：「帮我在场景里摆 10 个箱子」')}</div>}
      <div className="help" hidden={gameView || playing}>{tx('左键选择 · 按住右键：转视角 + WASD 移动 / QE 升降 / 滚轮调速 · 中键平移 · 滚轮推拉 · Ctrl+右键环绕 · F 聚焦 · H 隐藏 · Ctrl+G 打组')}</div>
      <div className={'toast' + (showToast ? ' show' : '')}>{toast?.text}</div>
      <WelcomeGuide />
      <ShareDialog />
      {playing && <PlayDebugBar />}
    </div>
  );
}

/** 监视栏：运行中 debug.watch 的最新值（docs/04 第 13.2.8 节） */
function WatchBar() {
  const tx = useText();
  const watches = useStore((s) => s.watches);
  const keys = Object.keys(watches);
  if (!keys.length) return null;
  return (
    <div className="watch-bar" title={tx('脚本里 debug.watch(key, value) 的最新值')}>
      <div className="muted">{tx('监视')}</div>
      {keys.slice(0, 20).map((k) => <div key={k} className="mono"><span className="muted">{k}</span> = {JSON.stringify(watches[k])?.slice(0, 80)}</div>)}
    </div>
  );
}

function RightPanel() {
  const tx = useText();
  const tab = useStore((s) => s.rightTab);
  return (
    <div className="right-wrap">
      <div className="tabs">
        <button className={tab === 'details' ? 'on' : ''} onClick={() => set({ rightTab: 'details' })}>{tx('详情')}</button>
        <button className={tab === 'asset' ? 'on' : ''} onClick={() => set({ rightTab: 'asset' })}>{tx('资源属性')}</button>
      </div>
      {tab === 'details' ? <Details /> : <AssetInspector />}
    </div>
  );
}

/** 读取拖进来的文件；文件夹会递归展开并保留相对路径（模型的外部贴图不断） */
async function collectDropped(dt: DataTransfer): Promise<{ file: File; path: string }[]> {
  const out: { file: File; path: string }[] = [];
  const entries = [...dt.items].map((i) => (i as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }).webkitGetAsEntry?.() ?? null);
  if (entries.some((e) => e)) {
    const walk = async (e: FileSystemEntry, prefix: string): Promise<void> => {
      if (e.isFile) out.push({ file: await new Promise<File>((res, rej) => (e as FileSystemFileEntry).file(res, rej)), path: prefix + e.name });
      else if (e.isDirectory) {
        const reader = (e as FileSystemDirectoryEntry).createReader();
        for (;;) {
          const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
          if (!batch.length) break;
          for (const c of batch) await walk(c, prefix + e.name + '/');
        }
      }
    };
    for (const e of entries) if (e) await walk(e, '');
    return out;
  }
  return [...dt.files].map((f) => ({ file: f, path: f.name }));
}

/** 整个窗口都可以拖入系统文件导入；落在视口里且只导入了一个模型时直接放到落点 */
function useFileDrop() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    let depth = 0;
    const isFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const enter = (e: DragEvent) => { if (!isFiles(e)) return; e.preventDefault(); depth++; setOver(true); };
    const leave = (e: DragEvent) => { if (!isFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) setOver(false); };
    const overFn = (e: DragEvent) => { if (isFiles(e)) { e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; } };
    const drop = async (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      depth = 0; setOver(false);
      const v = A.viewport();
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      const inView = !!v && v.canvas.contains(hit);
      const point = inView && v ? v.dropPoint(e.clientX, e.clientY) : null;
      // 落在资源浏览器的某个文件夹上：导入到那个文件夹；落在根目录 assets 或其他地方：按类型自动分类
      const folder = (hit?.closest('[data-folder]') as HTMLElement | null)?.dataset.folder;
      const files = await collectDropped(e.dataTransfer!);
      const imported = await A.uploadFiles(files, folder && folder !== 'assets' ? folder : undefined);
      set({ bottomTab: 'assets' });
      const models = imported.filter((a) => a.type === 'model');
      if (point && models.length === 1) await A.dropAsset(models[0]!.guid, point, null);
      else if (imported.length) A.selectAsset(imported[0]!.guid);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', overFn);
    window.addEventListener('drop', drop);
    return () => { window.removeEventListener('dragenter', enter); window.removeEventListener('dragleave', leave); window.removeEventListener('dragover', overFn); window.removeEventListener('drop', drop); };
  }, []);
  return over;
}

function BottomTabs() {
  const tx = useText();
  const tab = useStore((s) => s.bottomTab);
  const nProblems = useStore((s) => s.problems.length);
  const nErrors = useStore((s) => s.logs.filter((l) => l.level === 'error').length);
  return (
    <div className="bottom">
      <div className="tabs">
        <button className={tab === 'assets' ? 'on' : ''} onClick={() => set({ bottomTab: 'assets' })}>{tx('资源')}</button>
        <button className={tab === 'animation' ? 'on' : ''} onClick={() => { setMode('scene'); set({bottomTab:'animation'}); }}>{tx('动画')}</button>
        <button className={tab === 'tables' ? 'on' : ''} onClick={() => set({ bottomTab: 'tables' })}>{tx('配表')}</button>
        <button className={tab === 'workflow' ? 'on' : ''} onClick={() => set({ bottomTab: 'workflow' })}>{tx('工作流')}</button>
        <button className={tab === 'history' ? 'on' : ''} onClick={() => set({ bottomTab: 'history' })}>{tx('撤销历史')}</button>
        <button className={tab === 'logs' ? 'on' : ''} onClick={() => set({ bottomTab: 'logs' })}>{tx('日志')}{nErrors ? ' (' + nErrors + ')' : ''}</button>
        <button className={tab === 'problems' ? 'on' : ''} onClick={() => set({ bottomTab: 'problems' })}>{tx('问题')}{nProblems ? ' (' + nProblems + ')' : ''}</button>
        <ExtPanelTabs />
      </div>
      <div className="tab-body">{tab === 'animation' ? <AnimationDock /> : tab.startsWith('ext:') ? <ExtPanelBody tab={tab} /> : tab === 'assets' ? <AssetBrowser /> : tab === 'tables' ? <TablesPanel /> : tab === 'workflow' ? <WorkflowPanel /> : tab === 'history' ? <HistoryPanel /> : tab === 'logs' ? <LogsPanel /> : <ProblemsPanel />}</div>
    </div>
  );
}

function NarrowPanels() {
  const tx = useText();
  const tab = useStore((s) => s.narrowTab);
  const mode = useUi((s) => s.mode);
  if (mode === 'ui') return <div className="narrow-panels"><div className="tabs">{([['hierarchy', tx('控件和层级')], ['details', tx('属性')]] as const).map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => set({ narrowTab: k })}>{l}</button>)}</div><div className="tab-body">{tab === 'details' ? <UiProps /> : <UiLeft />}</div></div>;
  const tabs = [['hierarchy', tx('大纲')], ['details', tx('详情')], ['animation',tx('动画')], ['assets', tx('资源')], ['asset', tx('资源属性')], ['history', tx('历史')], ['logs', tx('日志')]] as const;
  return (
    <div className="narrow-panels">
      <div className="tabs">{tabs.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => set({ narrowTab: k })}>{l}</button>)}</div>
      <div className="tab-body">{tab === 'hierarchy' ? <Hierarchy /> : tab === 'details' ? <Details /> : tab === 'animation' ? <AnimationDock /> : tab === 'assets' ? <AssetBrowser /> : tab === 'asset' ? <AssetInspector /> : tab === 'history' ? <HistoryPanel /> : <LogsPanel />}</div>
    </div>
  );
}

function useShortcuts() {
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      // 文本输入时不响应任何快捷键；复选框、下拉框、颜色框只响应 Ctrl 组合键（撤销、重做等）
      const textInput = t.tagName === 'TEXTAREA' || t.isContentEditable || (t.tagName === 'INPUT' && !['checkbox', 'radio', 'color', 'range', 'button'].includes((t as HTMLInputElement).type));
      const formControl = t.tagName === 'SELECT' || t.tagName === 'INPUT';
      if (textInput) return;
      if (overlayOpen()) return; // 贴图查看器、对话框、右键菜单打开时由它们自己处理按键
      if (A.viewport()?.cam?.busy) return; // 按住右键飞行时 WASDQE 用来移动相机
      if (handleUiKey(e)) return; // UI 编辑模式：删除、复制粘贴、方向键微调
      if (!formControl && handleDeviceKey(e)) { e.preventDefault(); return; } // 设备预览：Shift+P 开关、Shift+O 横竖屏
      const k = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      if ((formControl || (k === ' ' && t.tagName === 'BUTTON')) && !ctrl) return;
      if (ctrl && k === 'z') { e.preventDefault(); void (e.shiftKey ? A.redo() : A.undo()); return; }
      if (ctrl && k === 'y') { e.preventDefault(); void A.redo(); return; }
      if (ctrl && k === 's') { e.preventDefault(); void A.flush(); return; }
      if (ctrl && k === 'd') { e.preventDefault(); void A.duplicateSelected(); return; }
      if (ctrl && k === 'p') { e.preventDefault(); void A.togglePlay(); return; }
      if (ctrl && k === 'g') { e.preventDefault(); void A.groupSelected(); return; }
      if (ctrl && k === 'h') { e.preventDefault(); void A.showAll(); return; }
      if (ctrl) return;
      if (k === 'q') set({ tool: 'select' });
      else if (k === 'w') set({ tool: 'move' });
      else if (k === 'e') set({ tool: 'rotate' });
      else if (k === 'r') set({ tool: 'scale' });
      else if (k === 'f') {
        const side=document.querySelector('.side-view:hover');
        if(side)side.dispatchEvent(new Event('frame-selection'));
        else A.viewport()?.focus();
      }
      else if (k === 'g' && e.shiftKey) void A.ungroupSelected();
      else if (k === 'g') A.toggleGameView();
      else if (k === 'h') void A.toggleHideSelected();
      else if (k === ' ') { e.preventDefault(); set({ space: get().space === 'world' ? 'local' : 'world' }); }
      else if (k === 'escape' && get().pilotId) A.viewport()?.switchCamera(null);
      else if (k === 'escape') A.select([]);
      else if (k === 'delete') void A.deleteSelected();
      else if (k === 'f2') { const s = get().selection; if (s.length === 1) set({ renaming: s[0]!, narrowTab: 'hierarchy' }); }
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, []);
}

/** 中间区域：3D 视口一直挂着（运行中的游戏不中断），界面模式时界面画布盖在上面 */
function Center() {
  const mode = useUi((s) => s.mode);
  const flat = useTwoD(s=>s.enabled);
  const hide = useStore(s=>s.playing || s.gameView);
  const [count,setCount] = useState(1);
  const showViews = mode === 'scene' && !flat && !hide;
  return <div className="center">
    <ViewportView>{showViews && <ViewLayout count={count} setCount={setCount}/>}</ViewportView>
    {showViews && <SideViews count={count}/>}
    {mode === 'ui' && <UiCanvas />}
  </div>;
}

export function App() {
  const tx = useText();
  const narrow = useNarrow();
  const mode = useUi((s) => s.mode);
  useShortcuts();
  const dropping = useFileDrop();
  const overlay = dropping && <div className="file-drop">{tx('松开导入（fbx / glb / gltf / obj / png / jpg / hdr / exr，可以拖整个文件夹）：落在资源浏览器的文件夹上就导入到那个文件夹；落在视口里的单个模型会直接放到落点')}</div>;
  return narrow ? (
    <div className="app narrow"><Toolbar /><BackendOverlay /><BackendStatus refresh={() => A.getRpc().call<CoreInfo>('core.info')} />{overlay}<Center /><Divider panel="mobile" /><NarrowPanels /><ImageViewer /><SpriteAnimEditor /><ContextMenu /><Dialog /></div>
  ) : (
    <div className="app wide">
      <BackendOverlay /><BackendStatus refresh={() => A.getRpc().call<CoreInfo>('core.info')} />
      {overlay}
      <Toolbar />
      <div className="main">
        <aside className="left">{mode === 'ui' ? <UiLeft /> : <Hierarchy />}</aside>
        <Divider panel="left" />
        <Center />
        <Divider panel="right" />
        <aside className="right">{mode === 'ui' ? <UiProps /> : <RightPanel />}</aside>
      </div>
      <Divider panel="bottom" />
      <BottomTabs />
      <ImageViewer />
      <SpriteAnimEditor />
      <ContextMenu />
      <Dialog />
    </div>
  );
}
