import { translate, currentText, useText } from './i18n';
// 编辑器视口的设备预览（docs/05 第 3.2 节）：自由 / 16:9 / 4:3 / 21:9 / 手机平板预设，横竖屏，安全区和刘海遮罩，模拟触屏。
// 设备表在 @aige/core 的 devices.ts（界面编辑器的预览分辨率用同一份）。编辑模式和运行中都可用；选择记在 localStorage。
import { useEffect } from 'react';
import { useToolbarMenu } from './toolbar-menu';
import { create } from 'zustand';
import { DEVICES, deviceKey, deviceView, parseDeviceKey, type DeviceView, type Orientation } from '@aige/core';
import { layoutDeviceStage } from '@aige/runtime';
import * as A from './actions';
import { get as getMain, toast } from './store';

interface DeviceState {
  /** 'free' 或 '<设备 id>:<portrait|landscape>' */
  key: string;
  /** 上一次选的非自由设备（Shift+P 在自由和它之间切换） */
  last: string;
  /** 圆角、刘海 / 灵动岛、Home 条遮罩 */
  mask: boolean;
  /** 安全区虚线 */
  safeLines: boolean;
  /** 模拟触屏：运行时显示虚拟摇杆和按钮，可以用鼠标操作 */
  touch: boolean;
}

const STORE_KEY = 'aige.device';
function load(): DeviceState {
  const d: DeviceState = { key: 'free', last: 'iphone-15:landscape', mask: true, safeLines: true, touch: true };
  try { return { ...d, ...(JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as Partial<DeviceState>) }; } catch { return d; }
}
export const useDevice = create<DeviceState>(() => load());
const setD = (p: Partial<DeviceState>) => { useDevice.setState(p); try { localStorage.setItem(STORE_KEY, JSON.stringify(useDevice.getState())); } catch { /* 无痕模式 */ } };

/** 当前设备视图（自由时为 null） */
export function currentDevice(): DeviceView | null {
  const p = parseDeviceKey(useDevice.getState().key);
  return deviceView(p.id, p.orientation);
}

/** 项目推荐方向（project.json 的 orientation），没有时用设备的自然方向 */
function preferredOrientation(): Orientation | undefined {
  const o = getMain().project?.orientation;
  return o === 'landscape' || o === 'portrait' ? o : undefined;
}

/** 选设备：orientation 不传时沿用当前方向；从自由第一次选手机时用项目推荐方向 */
export function setDevice(p: { device?: string; orientation?: Orientation; mask?: boolean; safeLines?: boolean; touch?: boolean }): { key: string; view: DeviceView | null } {
  const s = useDevice.getState();
  const next: Partial<DeviceState> = {};
  if (p.device !== undefined || p.orientation !== undefined) {
    const cur = parseDeviceKey(s.key);
    const pd = p.device !== undefined ? parseDeviceKey(p.device) : null;
    const id = pd?.id ?? (cur.id === 'free' ? parseDeviceKey(s.last).id : cur.id);
    if (!DEVICES.some((d) => d.id === id)) throw new Error(translate('没有这个设备：') + id + translate('；可选：') + DEVICES.map((d) => d.id).join('、'));
    const orientation = p.orientation ?? pd?.orientation ?? (cur.id !== 'free' && cur.id === id ? cur.orientation : undefined) ?? preferredOrientation() ?? (cur.id !== 'free' ? cur.orientation : undefined);
    next.key = deviceKey(id, orientation);
    if (next.key !== 'free') next.last = next.key;
  }
  if (p.mask !== undefined) next.mask = p.mask;
  if (p.safeLines !== undefined) next.safeLines = p.safeLines;
  if (p.touch !== undefined) next.touch = p.touch;
  setD(next);
  return { key: useDevice.getState().key, view: currentDevice() };
}

export function rotateDevice(): void {
  const v = currentDevice();
  if (!v || v.kind === 'ratio') { toast(translate('自由和比例预设没有横竖屏之分，先选一个手机或平板')); return; }
  setDevice({ orientation: v.orientation === 'portrait' ? 'landscape' : 'portrait' });
}

/** 快捷键：Shift+P 设备预览开 / 关（回到上次的设备），Shift+O 横竖屏切换 */
export function handleDeviceKey(e: KeyboardEvent): boolean {
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.code === 'KeyP') { const s = useDevice.getState(); setD({ key: s.key === 'free' ? s.last : 'free' }); toast(translate('设备预览：') + (currentText().label(currentDevice()?.label ?? '自由')) + (currentDevice()?.kind === 'phone' || currentDevice()?.kind === 'tablet' ? (currentDevice()!.orientation === 'portrait' ? ' ' + translate('竖屏') : ' ' + translate('横屏')) : '')); return true; }
  if (e.code === 'KeyO') { rotateDevice(); return true; }
  return false;
}

/** 工具栏的“设备 ▾”菜单 */
export function DeviceMenu() {
  const tx = useText();
  const s = useDevice();
  const {open, setOpen, ref} = useToolbarMenu();
  const v = currentDevice();
  const cur = parseDeviceKey(s.key).id;
  const short = !v ? tx('自由') : v.kind === 'ratio' ? v.label : v.label.replace(/（.*$/, '') + (v.orientation === 'portrait' ? ' ' + tx('竖') : ' ' + tx('横'));
  const check = (label: string, on: boolean, fn: () => void, hint?: string) => <label className="item check"><input type="checkbox" checked={on} onChange={fn} /> {label}{hint && <span className="muted"> {hint}</span>}</label>;
  return (
    <div ref={ref} className="group menu-wrap device-menu">
      <button className={v ? 'on' : ''} title={tx('设备预览：按手机 / 平板 / 比例显示视口（Shift+P 开关，Shift+O 横竖屏）')} data-testid="device-btn" aria-expanded={open} onClick={() => setOpen(!open)}><svg width="13" height="16" viewBox="0 0 16 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="3" y="1" width="10" height="18" rx="2"/><path d="M6 16h4"/></svg><span>{short}</span> ▾</button>
      {v && (v.kind === 'phone' || v.kind === 'tablet') && <button title={tx('横竖屏切换（Shift+O）')} data-testid="device-rotate" onClick={rotateDevice}>⟲</button>}
      {open && <div className="menu device-list">
        {DEVICES.map((d) => (
          <div key={d.id} className={'item' + (cur === d.id ? ' on' : '')} data-device={d.id} onClick={() => { setDevice({ device: d.id }); if (d.kind === 'free' || d.kind === 'ratio') setOpen(false); }}>
            {cur === d.id ? '● ' : '○ '}{tx.label(d.label)}{d.kind === 'phone' || d.kind === 'tablet' ? <span className="muted"> {d.size[0]}×{d.size[1]} @{d.dpr}x</span> : null}
          </div>
        ))}
        <div className="sep" />
        <div className="item" onClick={rotateDevice}>{tx('⟲ 横屏 / 竖屏')} <span className="muted">Shift+O</span></div>
        {check(tx('圆角和刘海遮罩'), s.mask, () => setD({ mask: !s.mask }))}
        {check(tx('安全区虚线'), s.safeLines, () => setD({ safeLines: !s.safeLines }))}
        {check(tx('模拟触屏（运行时显示虚拟摇杆和按钮，用鼠标操作）'), s.touch, () => setD({ touch: !s.touch }))}
        <div className="menu-note">{tx('分辨率按设备逻辑像素 × DPR 渲染（运行时再受性能档位的 DPR 上限约束）；游戏界面按设备安全区排版。')}</div>
      </div>}
    </div>
  );
}

/** 视口外框（.viewport）里，设备模式下给运行工具栏和标签留出的边距 */
const MARGIN = { top: 44, side: 12, bottom: 24 };

/** 把视口舞台摆成当前设备（ResizeObserver + 设备选择变化），再通知视口重新设分辨率 */
export function useDeviceStage(outer: React.RefObject<HTMLDivElement | null>, stage: React.RefObject<HTMLDivElement | null>, mask: React.RefObject<HTMLCanvasElement | null>): void {
  const s = useDevice();
  useEffect(() => {
    const o = outer.current, st = stage.current;
    if (!o || !st) return;
    const apply = () => {
      const v = currentDevice();
      const W = o.clientWidth, H = o.clientHeight;
      const area = v ? { x: MARGIN.side, y: MARGIN.top, w: Math.max(40, W - MARGIN.side * 2), h: Math.max(40, H - MARGIN.top - MARGIN.bottom) } : { x: 0, y: 0, w: W, h: H };
      layoutDeviceStage(st, mask.current, v, area, { mask: s.mask, safeLines: s.safeLines });
      st.classList.toggle('device', !!v);
      o.classList.toggle('device-on', !!v);
      A.viewport()?.deviceChanged();
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(o);
    return () => ro.disconnect();
  }, [s.key, s.mask, s.safeLines, s.touch]);
}

/** 视口底部的设备信息条（设备模式下） */
export function DeviceInfo() {
  const tx = useText();
  useDevice();
  const v = currentDevice();
  if (!v) return null;
  return <div className="device-info" data-testid="device-info">{v.kind === 'ratio' ? v.label : v.label.replace(/（.*$/, '') + ' · ' + (v.orientation === 'portrait' ? tx('竖屏') : tx('横屏')) + ' · ' + v.width + '×' + v.height + ' @' + v.dpr + 'x · ' + v.ratio}</div>;
}

/** editor_view / run_start 的 device 参数 */
export function applyDeviceParams(p: { device?: string; orientation?: Orientation; mask?: boolean; touch?: boolean }): { device: string; orientation: Orientation | null; width: number | null; height: number | null; dpr: number | null; safe: number[] | null; touch: boolean; mask: boolean } | null {
  if (p.device === undefined && p.orientation === undefined && p.mask === undefined && p.touch === undefined) return null;
  setDevice(p);
  return deviceInfo();
}

export function deviceInfo() {
  const v = currentDevice();
  const s = useDevice.getState();
  return { device: v?.id ?? 'free', orientation: v && v.kind !== 'ratio' ? v.orientation : null, width: v?.width ?? null, height: v?.height ?? null, dpr: v?.dpr ?? null, safe: v ? [...v.safe] : null, touch: s.touch, mask: s.mask };
}