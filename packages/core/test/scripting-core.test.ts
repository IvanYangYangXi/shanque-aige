import { describe, expect, it } from 'vitest';
import {
  defaultsOf, getComponentDef, InputState, listProjectComponents, makeComponentDef, migrateEntities, normalizeComponent, planMigration,
  Rng, setProjectComponents, t, World, type ComponentDef,
} from '../src';

const def = (name: string, fields: Record<string, ReturnType<typeof t.number> | ReturnType<typeof t.string> | ReturnType<typeof t.enum>>) => makeComponentDef(name, fields) as unknown as ComponentDef;
const ent = (comps: Record<string, Record<string, unknown>>) => ({ components: new Map(Object.entries(comps)) });

describe('热重载的数据迁移表（docs/04 第 13.5 节）', () => {
  it('新增字段：填默认值，记 info', () => {
    const a = def('Score', { value: t.number(0) }), b = def('Score', { value: t.number(0), combo: t.number(5) });
    const e = ent({ Score: { value: 3 } });
    const logs = migrateEntities([e], [b], planMigration([a], [b]));
    expect(e.components.get('Score')).toEqual({ value: 3, combo: 5 });
    expect(logs).toEqual([{ level: 'info', msg: 'Score 新增字段 combo' }]);
  });
  it('删除字段：删除这个字段，记 info', () => {
    const a = def('Score', { value: t.number(0), old: t.number(1) }), b = def('Score', { value: t.number(0) });
    const e = ent({ Score: { value: 3, old: 9 } });
    const logs = migrateEntities([e], [b], planMigration([a], [b]));
    expect(e.components.get('Score')).toEqual({ value: 3 });
    expect(logs[0]).toMatchObject({ level: 'info', msg: 'Score 删除字段 old' });
  });
  it('改默认值、label、min / max：已有的值不变，没有日志', () => {
    const a = def('Score', { value: t.number(0, { max: 10 }) }), b = def('Score', { value: t.number(7, { label: '分', max: 99 }) });
    const e = ent({ Score: { value: 3 } });
    expect(migrateEntities([e], [b], planMigration([a], [b]))).toEqual([]);
    expect(e.components.get('Score')).toEqual({ value: 3 });
  });
  it('字段类型变了：重置为新的默认值，warn 带“组件.字段”和实体数', () => {
    const a = def('Score', { value: t.number(0) }), b = def('Score', { value: t.string('x') });
    const es = [ent({ Score: { value: 3 } }), ent({ Score: { value: 4 } })];
    const logs = migrateEntities(es, [b], planMigration([a], [b]));
    expect(es.map((e) => e.components.get('Score')!.value)).toEqual(['x', 'x']);
    expect(logs).toHaveLength(1);
    expect(logs[0]!.level).toBe('warn');
    expect(logs[0]!.msg).toContain('Score.value（2 个实体）');
  });
  it('enum 选项变了、当前值不在选项里：重置为默认值，warn', () => {
    const a = def('Mode', { m: t.enum(['a', 'b'] as const, 'a') }), b = def('Mode', { m: t.enum(['a', 'c'] as const, 'c') });
    const e1 = ent({ Mode: { m: 'b' } }), e2 = ent({ Mode: { m: 'a' } });
    const logs = migrateEntities([e1, e2], [b], planMigration([a], [b]));
    expect(e1.components.get('Mode')!.m).toBe('c');
    expect(e2.components.get('Mode')!.m).toBe('a');
    expect(logs[0]).toMatchObject({ level: 'warn' });
    expect(logs[0]!.msg).toContain('Mode.m（1 个实体）');
  });
  it('删除组件定义：数据留在实体上，warn', () => {
    const a = def('Old', { v: t.number(1) });
    const e = ent({ Old: { v: 2 } });
    const logs = migrateEntities([e], [], planMigration([a], []));
    expect(e.components.get('Old')).toEqual({ v: 2 });
    expect(logs[0]).toMatchObject({ level: 'warn' });
    expect(logs[0]!.msg).toContain('Old');
  });
  it('新增组件：已有实体不会自动加上，没有日志', () => {
    const b = def('New', { v: t.number(1) });
    const e = ent({});
    const plan = planMigration([], [b]);
    expect(plan.addedComponents).toEqual(['New']);
    expect(migrateEntities([e], [b], plan)).toEqual([]);
    expect(e.components.has('New')).toBe(false);
  });
});

describe('组件注册表：内置 / 项目组件、整批替换、t.entityRef', () => {
  it('整批替换项目组件，不影响内置组件', () => {
    setProjectComponents([def('Foo', { v: t.number(1) })]);
    expect(getComponentDef('Foo')?.builtin).toBe(false);
    setProjectComponents([def('Bar', { v: t.number(1) }), { ...def('Transform', { v: t.number(1) }) }]);
    expect(getComponentDef('Foo')).toBeUndefined();
    expect(listProjectComponents().map((d) => d.name)).toEqual(['Bar']);
    expect(getComponentDef('Transform')?.builtin).toBe(true);
    setProjectComponents([]);
  });
  it('t.entityRef 默认 null，可以存实体 ID', () => {
    const d = def('Target', { who: t.entityRef() as never });
    expect(defaultsOf(d)).toEqual({ who: null });
    expect(normalizeComponent(d, { who: 'e_1' }, 'x').issues).toEqual([]);
    expect(normalizeComponent(d, { who: 3 }, 'x').issues).toHaveLength(1);
  });
});

describe('World：spawn / destroy / find / findAll（docs/04 第 13.2.3 节）', () => {
  it('spawn 立即可查询，destroy 立刻消失、固定步结束时移除', () => {
    const w = new World(1);
    const removed: string[] = [];
    w.onRemove.push((r) => removed.push(r.name));
    const a = w.spawn({ name: 'A', components: { Score: { value: 1 } }, tags: ['x'] });
    expect(w.find('A')?.id).toBe(a.id);
    expect(w.find(a.id)?.name).toBe('A');
    expect(w.findAll({ tag: 'x' })).toHaveLength(1);
    expect(a.get('Transform')).toEqual({ pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] });
    a.destroy();
    expect(a.alive).toBe(false);
    expect(w.query(['Score'])).toHaveLength(0);
    expect(w.entities.has(a.id)).toBe(true);
    w.stepFixed(1);
    expect(w.entities.has(a.id)).toBe(false);
    expect(removed).toEqual(['A']);
  });
  it('e.add 按 Schema 补默认值，已有时合并', () => {
    const w = new World(1);
    const S = makeComponentDef('Stat', { hp: t.number(10), mp: t.number(5) });
    const e = w.spawn({ name: 'E' });
    expect(e.add(S, { hp: 3 })).toEqual({ hp: 3, mp: 5 });
    e.add(S, { mp: 1 });
    expect(e.get(S)).toEqual({ hp: 3, mp: 1 });
  });
});

describe('事件：每个系统只读到一次，和顺序无关（docs/04 第 13.2.7 节）', () => {
  it('排在发出者前面和后面的系统都能读到且只读到一次', () => {
    const w = new World(1);
    const seen: Record<string, number> = { before: 0, after: 0 };
    const reader = (name: string) => ({ name, phase: 'logic' as const, update: () => { seen[name] += w.events.read(name, 'x.e', w.time.fixedFrame).length; } });
    w.addSystem(reader('before'));
    w.addSystem({ name: 'emitter', phase: 'logic', update: () => { if (w.time.fixedFrame % 3 === 0) w.events.emit('x.e', { n: w.time.fixedFrame }, w.time.fixedFrame); } });
    w.addSystem(reader('after'));
    w.stepFixed(30);
    expect(seen).toEqual({ before: 10, after: 10 });
  });
  it('data 必须能 JSON 序列化', () => {
    const w = new World(1);
    const cyc: Record<string, unknown> = {}; cyc.self = cyc;
    expect(() => w.events.emit('a.b', cyc, 0)).toThrow(/JSON/);
  });
});

describe('输入动作（docs/04 第 13.2.6 节）', () => {
  it('两个固定步之间的按下会锁存到下一步，不会丢', () => {
    const inp = new InputState();
    inp.keyDown('Space'); inp.keyUp('Space');
    inp.step();
    expect(inp.pressed('jump')).toBe(true);
    expect(inp.released('jump')).toBe(true);
    inp.step();
    expect(inp.pressed('jump')).toBe(false);
  });
  it('axis2 斜向归一化，y 向上为正；动作不存在时报错列出已有动作', () => {
    const inp = new InputState();
    inp.keyDown('KeyW'); inp.keyDown('KeyD');
    inp.step();
    const [x, y] = inp.axis2('move');
    expect(Math.hypot(x, y)).toBeCloseTo(1);
    expect(y).toBeGreaterThan(0);
    expect(() => inp.held('fly')).toThrow(/move、jump/);
  });
  it('注入期间屏蔽真实按键', () => {
    const inp = new InputState();
    inp.beginInject();
    inp.keyDown('KeyW');
    inp.inject('move', [1, 0]);
    inp.step();
    expect(inp.axis2('move')).toEqual([1, 0]);
    inp.endInject();
  });
});

describe('Rng：fork、chance、pick（docs/04 第 13.2.5 节）', () => {
  it('fork 同一个 label 返回同一个流，新增 fork 不打乱主序列', () => {
    const a = new Rng(7), b = new Rng(7);
    expect(a.fork('loot')).toBe(a.fork('loot'));
    a.fork('new').next();
    expect([a.next(), a.next()]).toEqual([b.next(), b.next()]);
    expect(new Rng(7).fork('x').next()).toBe(new Rng(7).fork('x').next());
    expect(new Rng(7).fork('x').next()).not.toBe(new Rng(7).fork('y').next());
  });
  it('chance 和 pick', () => {
    const r = new Rng(3);
    expect(r.chance(0)).toBe(false);
    expect(r.chance(1)).toBe(true);
    expect(['a', 'b', 'c']).toContain(r.pick(['a', 'b', 'c']));
    expect(r.pick([])).toBeUndefined();
  });
});
