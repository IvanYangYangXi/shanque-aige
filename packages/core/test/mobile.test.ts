// mobile 车道单测：设备表（devices.ts）、触屏配置（touch.ts）、InputState 的触屏合并、播放器的旋转提示判断
import { describe, expect, it } from 'vitest';
import { DEVICES, deviceKey, deviceView, fitDevice, InputState, parseDeviceKey, parseInputConfig, ratioText, resolveTouch, stickValue, touchCenter, uiPreviewPresets, validateTouch, DEFAULT_INPUT_CONFIG } from '../src';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('设备表', () => {
  it('iPhone 15 竖屏 / 横屏：逻辑像素、DPR、安全区、灵动岛位置', () => {
    const p = deviceView('iphone-15', 'portrait')!;
    expect([p.width, p.height, p.dpr]).toEqual([393, 852, 3]);
    expect(p.safe).toEqual([0, 59, 0, 34]);
    expect(p.ratio).toBe('9:19.5');
    expect(p.cutout).toEqual({ kind: 'island', x: (393 - 126) / 2, y: 11, w: 126, h: 37 });
    const l = deviceView('iphone-15', 'landscape')!;
    expect([l.width, l.height]).toEqual([852, 393]);
    expect(l.safe).toEqual([59, 0, 59, 21]);
    expect(l.cutout!.x).toBe(11);
    expect(l.cutout!.h).toBe(126);
    expect(l.ratio).toBe('19.5:9');
  });
  it('比例预设和自由', () => {
    expect(deviceView('free')).toBeNull();
    expect(deviceView('16:9')!.ratio).toBe('16:9');
    expect(deviceView('4:3')!.safe).toEqual([0, 0, 0, 0]);
    expect(deviceView('ipad', 'landscape')!.ratio).toBe('4:3');
    expect(deviceView('ipad')!.orientation).toBe('portrait');
    expect(deviceView('android', 'landscape')!.ratio).toBe('20:9');
    expect(deviceView('iphone-se')!.ratio).toBe('9:16');
    expect(ratioText(2520, 1080)).toBe('21:9');
    expect(DEVICES.map((d) => d.id)).toEqual(expect.arrayContaining(['free', '16:9', '4:3', '21:9', 'iphone-15', 'iphone-15-pro-max', 'iphone-se', 'android', 'fold', 'ipad', 'ipad-pro']));
  });
  it('key、别名、等比居中', () => {
    expect(deviceKey('iphone-15', 'landscape')).toBe('iphone-15:landscape');
    expect(deviceKey('free')).toBe('free');
    expect(parseDeviceKey('phone-portrait')).toEqual({ id: 'iphone-15', orientation: 'portrait' });
    expect(parseDeviceKey('16:9')).toEqual({ id: '16:9' });
    expect(parseDeviceKey('iphone-se:landscape')).toEqual({ id: 'iphone-se', orientation: 'landscape' });
    expect(deviceKey('21:9')).toBe('21:9');
    expect(deviceView('phone-landscape')!.orientation).toBe('landscape');
    const f = fitDevice({ width: 393, height: 852 }, 1000, 600);
    expect(f.scale).toBeCloseTo(600 / 852);
    expect(f.top).toBeCloseTo(0);
    expect(f.left).toBeCloseTo((1000 - 393 * f.scale) / 2);
    expect(fitDevice({ width: 393, height: 852 }, 3000, 3000).scale).toBe(1);
  });
  it('界面编辑器的预览分辨率来自同一份设备表', () => {
    const u = uiPreviewPresets();
    expect(u['16:9']!.size).toEqual([1920, 1080]);
    expect(u['iphone-15:portrait']!.size).toEqual([1179, 2556]);
    expect(u['iphone-15:portrait']!.safe).toEqual([0, 177, 0, 102]);
    expect(u['phone-landscape']!.size).toEqual([2556, 1179]);
    expect(Object.keys(u).length).toBeGreaterThanOrEqual(3 + 7 * 2 + 2);
  });
});

describe('触屏配置', () => {
  it('没写 controls：move → 左下摇杆，按钮按常用度排在右下，只绑数字键的动作不生成', () => {
    const r = resolveTouch({ actions: { ...DEFAULT_INPUT_CONFIG.actions, pick1: { type: 'button', keys: ['Digit1'] } } });
    expect(r.auto).toBe(true);
    expect(r.enabled).toBe('auto');
    expect(r.controls[0]).toMatchObject({ type: 'stick', action: 'move', side: 'left' });
    expect(r.controls.filter((c) => c.type === 'button').map((c) => c.action)).toEqual(['attack', 'jump', 'interact', 'dash']);
    expect(r.controls[1]!.size).toBeGreaterThan(r.controls[2]!.size);
    expect(r.controls.find((c) => c.action === 'jump')!.label).toBe('跳');
    expect(r.controls.some((c) => c.action === 'pick1')).toBe(false);
  });
  it('左手：摇杆在右、按钮在左；scale 缩放', () => {
    const r = resolveTouch({ actions: DEFAULT_INPUT_CONFIG.actions, touch: { hand: 'left', scale: 0.5 } });
    expect(r.controls[0]!.side).toBe('right');
    expect(r.controls[1]!.side).toBe('left');
    expect(r.controls[0]!.size).toBe(75);
  });
  it('显式 controls 和校验', () => {
    const actions = DEFAULT_INPUT_CONFIG.actions;
    const v = validateTouch({ enabled: 'always', controls: [{ type: 'stick', action: 'move' }, { type: 'button', action: 'jump', label: 'J', pos: [50, 60], size: 70 }, { type: 'stick', action: 'jump' }, { type: 'button', action: 'nope' }] }, actions);
    expect(v.issues.length).toBe(2);
    expect(v.issues[0]).toMatch(/摇杆要绑定 axis2/);
    expect(v.issues[1]).toMatch(/动作不存在：nope/);
    const r = resolveTouch({ actions, touch: v.touch });
    expect(r.enabled).toBe('always');
    expect(r.controls.map((c) => c.action)).toEqual(['move', 'jump']);
    expect(r.controls[1]).toMatchObject({ label: 'J', pos: [50, 60], size: 70 });
    const p = parseInputConfig({ format: 'aige.input/1', actions, touch: { enabled: 'bad' } });
    expect(p.issues[0]).toMatch(/touch.enabled/);
    expect(parseInputConfig({ format: 'aige.input/1', actions }).config.touch).toBeUndefined();
  });
  it('位置换算和摇杆值', () => {
    expect(touchCenter({ side: 'left', pos: [100, 100] }, 800, 400, [59, 0, 59, 21])).toEqual([159, 279]);
    expect(touchCenter({ side: 'right', pos: [100, 100] }, 800, 400, [59, 0, 59, 21])).toEqual([641, 279]);
    expect(stickValue(5, 0, 75)).toEqual([0, 0]);
    expect(stickValue(75, 0, 75)).toEqual([1, 0]);
    expect(stickValue(0, -150, 75)).toEqual([0, 1]);
    const d = stickValue(100, 100, 75);
    expect(Math.hypot(d[0], d[1])).toBeCloseTo(1, 2);
  });
  it('模板的 input.json 触屏配置都通过校验，推荐横屏', () => {
    for (const t of ['roguelike-hades', 'tower-defense', 'platformer-2d', 'blank-3d']) {
      const raw = JSON.parse(readFileSync(path.join(root, 'templates', t, 'settings/input.json'), 'utf8'));
      const p = parseInputConfig(raw);
      expect(p.issues, t).toEqual([]);
      const r = resolveTouch(p.config);
      expect(r.controls[0]!.type, t).toBe('stick');
      expect(r.controls.length, t).toBeGreaterThanOrEqual(3);
      const pj = JSON.parse(readFileSync(path.join(root, 'templates', t, 'project.json'), 'utf8'));
      expect(pj.orientation, t).toBe(t === 'blank-3d' ? 'any' : 'landscape');
    }
  });
});

describe('InputState 的触屏合并', () => {
  it('按钮：按下锁存、和键盘取或；摇杆：和键盘叠加后归一化', () => {
    const s = new InputState(DEFAULT_INPUT_CONFIG);
    s.setTouch('jump', true);
    s.setTouch('jump', false); // 同一个固定步里按下又松开：不丢
    s.step();
    expect(s.pressed('jump')).toBe(true);
    s.step();
    expect(s.held('jump')).toBe(false);
    s.setTouch('attack', true);
    s.step();
    expect(s.held('attack')).toBe(true);
    s.setTouch('move', [0.6, 0]);
    s.step();
    expect(s.axis2('move')).toEqual([0.6, 0]);
    s.keyDown('KeyW');
    s.step();
    const m = s.axis2('move');
    expect(Math.hypot(m[0], m[1])).toBeCloseTo(1, 5);
    s.keyUp('KeyW');
    s.clearTouch();
    s.step();
    expect(s.axis2('move')).toEqual([0, 0]);
    expect(s.held('attack')).toBe(false);
  });
  it('run_input 注入期间屏蔽触屏', () => {
    const s = new InputState(DEFAULT_INPUT_CONFIG);
    s.setTouch('move', [1, 0]);
    s.beginInject();
    s.inject('jump', true);
    s.step();
    expect(s.axis2('move')).toEqual([0, 0]);
    expect(s.held('jump')).toBe(true);
    s.endInject();
    s.step();
    expect(s.axis2('move')).toEqual([1, 0]);
  });
});