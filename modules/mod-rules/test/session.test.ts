import { expect, it } from 'vitest';
import { createSession, replay } from '../src/session';

const book = { states: ['a'], initial: 'a', values: { n: 0 }, rules: [
  { from: 'a', on: 'up', to: 'a', add: { n: 1 }, emit: ['plus'] },
  { from: 'a', on: 'down', to: 'a', add: { n: -1 }, emit: ['minus'] },
] };

it('恢复冷却、取消和同刻计时器，按登记顺序运行', () => {
  const s = createSession(book);
  s.dispatch({kind:'send', event:'up', cooldown:3});
  for (const id of ['one','two','three']) s.dispatch({kind:'after', id, event:id === 'two' ? 'down' : 'up', delay:3});
  s.dispatch({kind:'cancel', id:'three'});
  const t = createSession(book, 9, JSON.parse(JSON.stringify(s.save())));
  expect(t.dispatch({kind:'send', event:'up'}).fired).toEqual([]);
  const result = t.dispatch({kind:'advance', ticks:4});
  expect(result.fired.map(e => e.emitted)).toEqual([['plus'],['minus']]);
  expect(result.snapshot).toMatchObject({tick:4, timers:[], cooldowns:{}, values:{n:1}});
  expect(s.save().tick).toBe(0);
});

it('检查点后种子和动作重放一致，读写副本互不影响', () => {
  const s = createSession(book, 17);
  const a = { kind:'choose' as const, events:['up','down'] };
  s.dispatch(a);
  const t = createSession(book, 0, s.checkpoint());
  const steps = Array.from({length:15}, () => s.dispatch(a));
  expect(steps.map(() => t.dispatch(a))).toEqual(steps);
  a.events.pop();
  s.save().values.n = 200;
  expect(replay(book, s.recording())).toEqual({steps, snapshot:s.save()});
});

it('旧存档补充初值，拒绝无效状态、未知版本、过期计时器', () => {
  const save = createSession(book, 0, {state:'a',values:{}}).save();
  expect(save.values.n).toBe(0);
  for (const patch of [{version:2},{state:'b'},{values:{removed:1}},{timers:[{id:'one',event:'up',at:0}]}]) {
    expect(() => createSession(book, 0, {...save,...patch} as typeof save)).toThrow();
  }
});

it('计时器执行失败不消耗任何时间或动作', () => {
  const s = createSession(book, 0, {state:'a',values:{n:Number.MAX_SAFE_INTEGER-1}});
  for (const id of ['one','two']) s.dispatch({kind:'after',id,event:'up',delay:1});
  const old = s.checkpoint();
  expect(() => s.dispatch({kind:'advance',ticks:1})).toThrow();
  expect(() => s.dispatch({kind:'choose',events:['unknown']})).toThrow();
  expect(s.save()).toEqual(old);
  expect(s.recording().actions).toEqual([]);
});
