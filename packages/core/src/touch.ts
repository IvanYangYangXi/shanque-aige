// 触屏操作的配置（settings/input.json 的 touch 段，docs/04 第 13.2.6 节）：虚拟摇杆绑定 axis2 动作、按钮绑定 button 动作。
// 纯逻辑：校验、默认布局（没写 controls 时按动作类型自动生成）、位置换算。DOM 和触摸事件在 runtime 的 touch-controls.ts。
import type { ActionConfig, InputConfig } from './input';

export type TouchSide = 'left' | 'right';

export interface TouchControlConfig {
  /** stick：虚拟摇杆（axis2 动作）；button：按钮（button 动作） */
  type: 'stick' | 'button';
  action: string;
  /** 按钮上的字（默认按动作名取常用中文，认不出就用动作名） */
  label?: string;
  /** 放在哪一侧的下角（默认摇杆在左、按钮在右；hand = left 时左右对调） */
  side?: TouchSide;
  /** 中心到这一侧下角（去掉安全区后）的距离 [横, 竖]，CSS 像素 */
  pos?: [number, number];
  /** 直径，CSS 像素 */
  size?: number;
}

export interface TouchConfig {
  /** auto：触屏设备上自动显示（默认）；always：一直显示；off：不显示 */
  enabled?: 'auto' | 'always' | 'off';
  /** right：右手按按钮（摇杆在左，默认）；left：左右对调 */
  hand?: 'right' | 'left';
  /** 自动隐藏：auto 模式下用键盘时隐藏，再次触摸时出现（默认 true） */
  autoHide?: boolean;
  /** 不按时的透明度 0.1～1（默认 0.55，按下时 0.9） */
  opacity?: number;
  /** 整体缩放 0.5～2（默认 1） */
  scale?: number;
  /** 不写就按动作自动生成 */
  controls?: TouchControlConfig[];
}

export interface ResolvedTouchControl { type: 'stick' | 'button'; action: string; label: string; side: TouchSide; pos: [number, number]; size: number }
export interface ResolvedTouch { enabled: 'auto' | 'always' | 'off'; hand: 'right' | 'left'; autoHide: boolean; opacity: number; controls: ResolvedTouchControl[]; auto: boolean }

/** 常见动作名的按钮文字（通用词，不含玩法词） */
const LABELS: Record<string, string> = {
  jump: '跳', attack: '攻击', fire: '射击', shoot: '射击', dash: '冲刺', roll: '翻滚', interact: '互动', use: '使用', special: '特殊', cast: '释放',
  restart: '重来', pause: '暂停', confirm: '确定', cancel: '取消', upgrade: '升级', sell: '出售', place: '放置', reload: '换弹', crouch: '蹲', run: '跑',
};
/** 优先放在主按钮（最大的那个）位置的动作 */
const PRIMARY = ['attack', 'jump', 'fire', 'shoot', 'place', 'confirm', 'use', 'interact'];

/** 按钮位置（中心到右下角的距离）：第 0 个是主按钮，其余围成弧形 */
const BUTTON_SLOTS: { pos: [number, number]; size: number }[] = [
  { pos: [92, 96], size: 92 },
  { pos: [196, 62], size: 64 },
  { pos: [184, 158], size: 64 },
  { pos: [96, 206], size: 64 },
  { pos: [284, 62], size: 56 },
  { pos: [270, 148], size: 56 },
];
const STICK = { pos: [118, 118] as [number, number], size: 150 };

export function touchLabel(action: string): string {
  return LABELS[action] ?? (action.length > 4 ? action.slice(0, 4) : action);
}

/** 只绑定了数字键的按钮动作（通常对应界面上的快捷栏，界面本身就能点），默认不生成触屏按钮 */
function digitOnly(a: ActionConfig): boolean {
  return a.keys.length > 0 && a.keys.every((k) => typeof k === 'string' && /^(Digit|Numpad)\d$/.test(k));
}

/** 解析 touch 配置并补全默认值；没写 controls 时按动作自动生成（move → 左下摇杆，其他按钮 → 右下按钮排） */
export function resolveTouch(input: Pick<InputConfig, 'actions'> & { touch?: TouchConfig }): ResolvedTouch {
  const t = input.touch ?? {};
  const hand = t.hand === 'left' ? 'left' : 'right';
  const flip = (s: TouchSide): TouchSide => (hand === 'left' ? (s === 'left' ? 'right' : 'left') : s);
  const k = clamp(t.scale ?? 1, 0.5, 2);
  const base = { enabled: t.enabled === 'always' || t.enabled === 'off' ? t.enabled : 'auto', hand, autoHide: t.autoHide !== false, opacity: clamp(t.opacity ?? 0.55, 0.1, 1) } as const;
  const actions = input.actions;
  if (t.controls) {
    const controls = t.controls.filter((c) => actions[c.action]).map((c, i): ResolvedTouchControl => {
      const slot = BUTTON_SLOTS[Math.min(i, BUTTON_SLOTS.length - 1)]!;
      const def = c.type === 'stick' ? STICK : slot;
      return { type: c.type, action: c.action, label: c.label ?? touchLabel(c.action), side: flip(c.side ?? (c.type === 'stick' ? 'left' : 'right')), pos: scale2(c.pos ?? def.pos, c.pos ? 1 : k), size: (c.size ?? def.size) * (c.size ? 1 : k) };
    });
    return { ...base, controls, auto: false };
  }
  const controls: ResolvedTouchControl[] = [];
  const axis2 = Object.entries(actions).filter(([, a]) => a.type === 'axis2').map(([n]) => n);
  const move = axis2.includes('move') ? 'move' : axis2[0];
  if (move) controls.push({ type: 'stick', action: move, label: '', side: flip('left'), pos: scale2(STICK.pos, k), size: STICK.size * k });
  const buttons = Object.entries(actions).filter(([, a]) => a.type === 'button' && !digitOnly(a)).map(([n]) => n);
  buttons.sort((a, b) => rank(a) - rank(b));
  buttons.slice(0, BUTTON_SLOTS.length).forEach((name, i) => {
    const slot = BUTTON_SLOTS[i]!;
    controls.push({ type: 'button', action: name, label: touchLabel(name), side: flip('right'), pos: scale2(slot.pos, k), size: slot.size * k });
  });
  return { ...base, controls, auto: true };
}

function rank(name: string): number { const i = PRIMARY.indexOf(name); return i < 0 ? 100 : i; }
function clamp(v: number, a: number, b: number): number { return Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : a; }
function scale2(p: [number, number], k: number): [number, number] { return [p[0] * k, p[1] * k]; }

/** 校验 touch 段；返回问题列表（动作不存在、类型不对） */
export function validateTouch(raw: unknown, actions: Record<string, ActionConfig>): { touch: TouchConfig | undefined; issues: string[] } {
  if (raw === undefined || raw === null) return { touch: undefined, issues: [] };
  const issues: string[] = [];
  if (typeof raw !== 'object' || Array.isArray(raw)) return { touch: undefined, issues: ['touch 必须是对象 { enabled, hand, autoHide, opacity, controls }'] };
  const r = raw as Record<string, unknown>;
  const t: TouchConfig = {};
  if (r.enabled !== undefined) { if (r.enabled === 'auto' || r.enabled === 'always' || r.enabled === 'off') t.enabled = r.enabled; else issues.push('touch.enabled 必须是 auto / always / off'); }
  if (r.hand !== undefined) { if (r.hand === 'left' || r.hand === 'right') t.hand = r.hand; else issues.push('touch.hand 必须是 left / right'); }
  if (r.autoHide !== undefined) t.autoHide = r.autoHide !== false;
  if (typeof r.opacity === 'number') t.opacity = r.opacity;
  if (typeof r.scale === 'number') t.scale = r.scale;
  if (r.controls !== undefined) {
    if (!Array.isArray(r.controls)) issues.push('touch.controls 必须是数组');
    else {
      t.controls = [];
      r.controls.forEach((c, i) => {
        const p = 'touch.controls[' + i + ']';
        const o = c as Partial<TouchControlConfig> | null;
        if (!o || (o.type !== 'stick' && o.type !== 'button') || typeof o.action !== 'string') { issues.push(p + '：需要 type（stick / button）和 action'); return; }
        const a = actions[o.action];
        if (!a) { issues.push(p + '：动作不存在：' + o.action + '；input.json 里的动作有：' + Object.keys(actions).join('、')); return; }
        if (o.type === 'stick' && a.type !== 'axis2') { issues.push(p + '：摇杆要绑定 axis2 动作，' + o.action + ' 是 ' + a.type); return; }
        if (o.type === 'button' && a.type !== 'button') { issues.push(p + '：按钮要绑定 button 动作，' + o.action + ' 是 ' + a.type); return; }
        const out: TouchControlConfig = { type: o.type, action: o.action };
        if (typeof o.label === 'string') out.label = o.label;
        if (o.side === 'left' || o.side === 'right') out.side = o.side;
        if (Array.isArray(o.pos) && o.pos.length === 2 && o.pos.every((n) => typeof n === 'number')) out.pos = [o.pos[0]!, o.pos[1]!];
        if (typeof o.size === 'number' && o.size > 0) out.size = o.size;
        t.controls!.push(out);
      });
    }
  }
  return { touch: t, issues };
}

/** 控件中心在容器里的位置（CSS 像素）：w / h 是容器大小，safe 是安全区（左、上、右、下） */
export function touchCenter(c: Pick<ResolvedTouchControl, 'side' | 'pos'>, w: number, h: number, safe: [number, number, number, number]): [number, number] {
  const x = c.side === 'left' ? safe[0] + c.pos[0] : w - safe[2] - c.pos[0];
  return [x, h - safe[3] - c.pos[1]];
}

/** 摇杆：触点相对中心的偏移 → axis2 值（y 向上为正，死区 0.12，长度不超过 1） */
export function stickValue(dx: number, dy: number, radius: number, deadzone = 0.12): [number, number] {
  if (!(radius > 0)) return [0, 0];
  let x = dx / radius, y = -dy / radius;
  const len = Math.hypot(x, y);
  if (len < deadzone) return [0, 0];
  if (len > 1) { x /= len; y /= len; }
  return [Math.round(x * 1000) / 1000 + 0, Math.round(y * 1000) / 1000 + 0]; // + 0：去掉 -0
}