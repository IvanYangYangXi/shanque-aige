// 编辑视口的画质模式（docs/05 第 3.0 节）：只有两个明确取值，选择记在 localStorage。
// - normal：正常画质（按设备 DPR、开阴影）；**默认值**
// - low：低画质（16 万像素预算、关阴影）
// 画质档位只管绘制精度和阴影，完全由用户选；「按需渲染 / 动态分辨率 / 关 MSAA / 阴影贴图尺寸」是
// 按页面实际渲染后端自动完成的适配，不在这里、也不再提供「自动」档（避免用户整机有显卡却被判定降级）。
// 优先级：URL 的 ?gfx=… > localStorage > DEFAULT_GFX_MODE。URL 只用于测试和临时强制，不写入用户选择。

export type GfxMode = 'normal' | 'low';
export const GFX_MODES: GfxMode[] = ['normal', 'low'];
export const GFX_LABEL: Record<GfxMode, string> = { normal: '正常画质（推荐）', low: '低画质' };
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

/** 只有用户明确选低画质档才是低画质 */
export function resolveLowGfx(mode: GfxMode): boolean {
  return mode === 'low';
}
