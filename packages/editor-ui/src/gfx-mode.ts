// 编辑视口的画质模式（docs/05 第 3.0 节）：只有三个明确取值，选择记在 localStorage。
// - normal：正常画质（按设备 DPR、开阴影）；**默认值**，不因为软件渲染自动降级
// - auto：软件渲染（没拿到显卡）时低画质，有显卡时正常画质
// - low：低画质（16 万像素预算、关阴影）
// 画质档位只管绘制精度和阴影；「空闲时按需渲染」是独立的渲染调度，对所有档位生效。
// 优先级：URL 的 ?gfx=… > localStorage > DEFAULT_GFX_MODE。URL 只用于测试和临时强制，不写入用户选择。

export type GfxMode = 'auto' | 'normal' | 'low';
export const GFX_MODES: GfxMode[] = ['normal', 'auto', 'low'];
export const GFX_LABEL: Record<GfxMode, string> = { auto: '自动', normal: '正常画质（推荐）', low: '低画质' };
/** 默认档：正常画质。用户明确要求不要默认低画质 */
export const DEFAULT_GFX_MODE: GfxMode = 'normal';
const KEY = 'aige.gfx';
/** 低画质编辑的绘制像素预算。实测 SwiftShader（类哈迪斯 Hub 场景，拖动视角时）：88 万像素 14 fps、25 万 29 fps、16 万约 40 fps */
export const LOW_GFX_PIXEL_BUDGET = 160_000;

export function isGfxMode(v: unknown): v is GfxMode {
  return typeof v === 'string' && (GFX_MODES as string[]).includes(v);
}

export function loadGfxMode(): GfxMode {
  try {
    const v = localStorage.getItem(KEY);
    return isGfxMode(v) ? v : DEFAULT_GFX_MODE;
  } catch { return DEFAULT_GFX_MODE; }
}

export function saveGfxMode(m: GfxMode): void {
  try { localStorage.setItem(KEY, m); } catch { /* 无痕模式：只在当前页面生效 */ }
}

/** 给定模式和「是否是软件渲染」，得到是否启用低画质 */
export function resolveLowGfx(mode: GfxMode, software: boolean): boolean {
  return mode === 'low' || (mode === 'auto' && software);
}
