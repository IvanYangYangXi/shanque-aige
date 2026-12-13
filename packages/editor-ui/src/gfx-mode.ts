// 编辑视口的画质模式（docs/05 第 3.0 节）：只有三个明确取值，选择记在 localStorage。
// - auto：软件渲染（没拿到显卡）时低画质，有显卡时正常画质；这是默认值
// - normal：完整画质（按设备 DPR、开阴影、每帧绘制）；软件渲染下会明显卡，但用户可以选择
// - low：低画质（16 万像素预算、关阴影、空闲按需渲染）
// 优先级：URL 的 ?gfx=… > localStorage > auto。URL 只用于测试和临时强制，不写入用户选择。

export type GfxMode = 'auto' | 'normal' | 'low';
export const GFX_MODES: GfxMode[] = ['auto', 'normal', 'low'];
export const GFX_LABEL: Record<GfxMode, string> = { auto: '自动（推荐）', normal: '正常画质', low: '低画质' };
const KEY = 'aige.gfx';
/** 低画质编辑的绘制像素预算。实测 SwiftShader（类哈迪斯 Hub 场景，拖动视角时）：88 万像素 14 fps、25 万 29 fps、16 万约 40 fps */
export const LOW_GFX_PIXEL_BUDGET = 160_000;

export function isGfxMode(v: unknown): v is GfxMode {
  return typeof v === 'string' && (GFX_MODES as string[]).includes(v);
}

export function loadGfxMode(): GfxMode {
  try {
    const v = localStorage.getItem(KEY);
    return isGfxMode(v) ? v : 'auto';
  } catch { return 'auto'; }
}

export function saveGfxMode(m: GfxMode): void {
  try { localStorage.setItem(KEY, m); } catch { /* 无痕模式：只在当前页面生效 */ }
}

/** 给定模式和「是否是软件渲染」，得到是否启用低画质 */
export function resolveLowGfx(mode: GfxMode, software: boolean): boolean {
  return mode === 'low' || (mode === 'auto' && software);
}
