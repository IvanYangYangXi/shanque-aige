import { expect, it, vi } from 'vitest';
import { InputState } from '@aige/core';
import { bindPointerLock } from '../src/pointer-lock';

function viewport() {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), {
    hidden: false, hasFocus: () => !doc.hidden, defaultView: win,
    pointerLockElement: null as EventTarget | null, exitPointerLock: vi.fn(),
  });
  const canvas = Object.assign(new EventTarget(), {
    requestPointerLock: vi.fn<() => Promise<void> | void>(), ownerDocument: doc,
    getBoundingClientRect: () => ({ width: 810, height: 604 }),
  });
  const input = new InputState();
  const detach = bindPointerLock(canvas as unknown as HTMLElement, input, () => true);
  const lock = (element: EventTarget | null) => {
    doc.pointerLockElement = element;
    doc.dispatchEvent(new Event('pointerlockchange'));
  };
  const move = (movementX: number, movementY: number) =>
    doc.dispatchEvent(Object.assign(new Event('mousemove'), { movementX, movementY }));
  const click = () => canvas.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 0, pointerType: 'mouse' }));
  return { win, doc, input, canvas, move, lock, click, detach };
}

it('no DOM binding or no opt-in: ordinary pointer and buttons are unaffected', () => {
  const input = new InputState();
  input.setPointerLock(true);
  input.setPointer(8, 9, 100, 120);
  input.step();
  expect(input.pointer()).toEqual([8, 9]);
  expect(input.pointerLocked()).toBe(false);
  expect(input.pointerDelta()).toEqual([0, 0]);
  const v = viewport();
  const action = vi.fn();
  v.canvas.addEventListener('pointerdown', action);
  v.click();
  expect(action).toHaveBeenCalledOnce();
  expect(v.canvas.requestPointerLock).not.toHaveBeenCalled();
  v.detach();
});

it('samples centered coordinates and accumulated displacement once per step; ignores injection and stale motion', () => {
  const { input, canvas, doc, move, lock, detach } = viewport();
  input.setPointerLock(true);
  move(900, 500);
  lock(canvas);
  move(10, -3); move(-2, 1);
  input.setPointer(100, 100, 810, 604);
  input.step();
  expect(input.pointer()).toEqual([405, 302]);
  expect(input.pointerLocked()).toBe(true);
  const d = input.pointerDelta();
  expect(d).toEqual([8, -2]);
  d[0] = 0;
  move(1, 0);
  expect(input.pointerDelta()).toEqual([8, -2]);
  input.step(); expect(input.pointerDelta()).toEqual([1, 0]);
  input.step(); expect(input.pointerDelta()).toEqual([0, 0]);
  move(15, 0);
  input.beginInject(); move(15, 1); input.step();
  expect(input.pointerLocked()).toBe(false);
  expect(input.pointer()).toBeNull();
  input.endInject(); input.step();
  expect(input.pointerDelta()).toEqual([0, 0]);
  move(20, 2);
  input.setPointerLock(false); input.step();
  expect(doc.exitPointerLock).toHaveBeenCalledOnce();
  expect(input.pointerLocked()).toBe(false);
  expect(input.pointerDelta()).toEqual([0, 0]);
  input.setPointerLock(true);
  lock(null); // 异步解锁比 Alt 放开更晚
  expect(canvas.requestPointerLock).toHaveBeenCalledTimes(2);
  lock(canvas);
  detach();
  expect(doc.exitPointerLock).toHaveBeenCalledTimes(2);
});

it('does not reclaim after Esc or blur until a canvas click, and never exits another owner’s lock', () => {
  const { input, canvas, doc, win, click, lock, detach } = viewport();
  const action = vi.fn();
  canvas.addEventListener('pointerdown', action);
  input.setPointerLock(true); lock(canvas); lock(null);
  input.setPointerLock(true); input.step();
  expect(canvas.requestPointerLock).toHaveBeenCalledOnce();
  expect(input.pointerLocked()).toBe(false);
  click(); lock(canvas);
  expect(action).not.toHaveBeenCalled();
  click(); expect(action).toHaveBeenCalledOnce();
  win.dispatchEvent(new Event('blur')); lock(null);
  input.setPointerLock(false); input.setPointerLock(true);
  expect(canvas.requestPointerLock).toHaveBeenCalledTimes(2);
  click(); lock(canvas); lock(new EventTarget());
  detach();
  expect(doc.exitPointerLock).toHaveBeenCalledOnce();
});

it('recovers rejected requests and relinquishes a pending grant after a scene change', async () => {
  const { input, canvas, doc, lock, click, detach } = viewport();
  canvas.requestPointerLock.mockRejectedValueOnce(new Error('gesture required'));
  input.setPointerLock(true);
  await Promise.resolve();
  click();
  expect(canvas.requestPointerLock).toHaveBeenCalledTimes(2);
  detach();
  lock(canvas);
  expect(doc.exitPointerLock).toHaveBeenCalledOnce();
  input.step();
  expect(input.pointerLocked()).toBe(false);
});
