import { afterEach, expect, it, vi } from 'vitest';
import { InputState } from '@aige/core';
import { bindKeyboard } from '../src/keyboard';

afterEach(() => { vi.unstubAllGlobals(); });

it('distinguishes a cancelled hold from a release for one fixed step, then detaches', () => {
  const viewport = Object.assign(new EventTarget(), { getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 60 }) });
  const win = new EventTarget(), doc = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  const input = new InputState({ format: 'aige.input/1', actions: {
    attack: { type: 'button', keys: ['Mouse0'] }, cancel: { type: 'button', keys: ['InputCancel'] },
    move: { type: 'button', keys: ['KeyW'] },
  } });
  const unbind = bindKeyboard(viewport as unknown as HTMLElement, () => input, () => true);
  const press = () => { viewport.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 0, clientX: 4, clientY: 3 })); input.step(); };
  press();
  win.dispatchEvent(Object.assign(new Event('pointerup'), { button: 0 }));
  input.step();
  expect(input.released('attack')).toBe(true);
  expect(input.pressed('cancel')).toBe(false);
  for (const [target, type] of [[viewport, 'pointercancel'], [win, 'blur'], [doc, 'visibilitychange']] as const) {
    input.keyDown('KeyW');
    press();
    doc.hidden = type === 'visibilitychange';
    target.dispatchEvent(new Event(type));
    input.step();
    expect(input.released('attack')).toBe(true);
    expect(input.pressed('cancel')).toBe(true);
    expect(input.held('move')).toBe(type === 'pointercancel');
    input.step();
    expect(input.pressed('cancel')).toBe(false);
  }
  unbind();
  win.dispatchEvent(new Event('blur'));
  input.step();
  expect(input.pressed('cancel')).toBe(false);
});

it('handles left/right mouse chords, including an intermediate release outside the viewport', () => {
  const win = new EventTarget(), doc = new EventTarget();
  const viewport = Object.assign(new EventTarget(), { getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 60 }) });
  vi.stubGlobal('window', win); vi.stubGlobal('document', doc);
  const inp = new InputState({ format: 'aige.input/1', actions: {
    attack: { type: 'button', keys: ['Mouse0'] }, evade: { type: 'button', keys: ['Mouse2'] }
  } });
  const unbind = bindKeyboard(viewport as unknown as HTMLElement, () => inp, () => true);
  function move(button: number, buttons: number, inside: boolean) {
    win.dispatchEvent(Object.assign(new Event('pointermove'), { button, buttons, composedPath: () => inside ? [viewport, win] : [win] }));
    inp.step();
  }
  viewport.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 0, buttons: 1, clientX: 0, clientY: 0 })); inp.step();
  move(2, 3, true);
  expect(inp.pressed('evade')).toBe(true);
  expect(inp.held('attack')).toBe(true);
  move(0, 2, false);
  expect(inp.released('attack')).toBe(true);
  win.dispatchEvent(Object.assign(new Event('pointerup'), {button: 2, buttons: 0})); inp.step();
  expect(inp.held('attack') || inp.held('evade')).toBe(false);
  move(2, 3, false);
  expect(inp.pressed('evade')).toBe(false);
  unbind();
  move(2, 3, true);
  expect(inp.pressed('evade')).toBe(false);
});
