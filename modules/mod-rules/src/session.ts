import { createMachine, type RuleBook, type Snapshot } from './index';

export type Action =
  | { kind: 'send'; event: string; cooldown?: number }
  | { kind: 'choose'; events: string[] }
  | { kind: 'after'; id: string; event: string; delay: number }
  | { kind: 'cancel'; id: string }
  | { kind: 'advance'; ticks: number };
interface Timer { id: string; at: number; event: string }
export interface RuleSave extends Snapshot {
  version: 1;
  tick: number;
  random: number;
  timers: Timer[];
  cooldowns: Record<string, number>;
}

function count(n: number, min = 0) {
  if (!Number.isSafeInteger(n) || n < min) throw new Error('需要不小于 ' + min + ' 的安全整数');
  return n;
}
function timerId(id: string) {
  if (typeof id !== 'string' || !id.trim() || id.length > 80) throw new Error('无效计时器名称');
}
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** 兼容早期无版本的 snapshot()。新增计数器沿用规则初值，改名必须显式迁移。 */
export function createSession(book: RuleBook, seed = 1, saved?: Snapshot | RuleSave) {
  if (count(seed) > 0xffffffff) throw new Error('seed 超过 32 位');
  const definition = copy(book);
  const known = new Set(definition.rules.map((r) => r.on));
  function input(event: string) {
    if (!known.has(event)) throw new Error('未声明输入 ' + event);
    return event;
  }
  const snapshot = createMachine(definition, saved).snapshot();
  let current: RuleSave = { ...snapshot, version: 1, tick: 0, random: seed, timers: [], cooldowns: {} };
  if (saved && 'version' in saved) {
    if (saved.version !== 1) throw new Error('不支持的存档版本');
    current.tick = count(saved.tick);
    if (count(saved.random) > 0xffffffff) throw new Error('随机状态无效');
    current.random = saved.random;
    if (!Array.isArray(saved.timers) || saved.timers.length > 256) throw new Error('计时器列表无效');
    for (const t of saved.timers) {
      timerId(t.id);
      if (current.timers.some((x) => x.id === t.id)) throw new Error('计时器重名');
      current.timers.push({ id: t.id, event: input(t.event), at: count(t.at, current.tick + 1) });
    }
    if (!saved.cooldowns || typeof saved.cooldowns !== 'object' || Array.isArray(saved.cooldowns)) throw new Error('冷却列表无效');
    for (const [event, at] of Object.entries(saved.cooldowns)) current.cooldowns[input(event)] = count(at, current.tick + 1);
  }
  let start = copy(current);
  const actions: Action[] = [];
  function dispatch(action: Action) {
    // 整次推进以副本执行，任一到期事件失败时不消耗时钟、随机数或计时器。
    const next = copy(current);
    const machine = createMachine(definition, next);
    const fired: ReturnType<typeof machine.send>[] = [];
    function fire(event: string, cooldown = 0) {
      input(event);
      count(cooldown);
      if (Object.hasOwn(next.cooldowns, event) && next.cooldowns[event]! > next.tick) return;
      const step = machine.send(event);
      fired.push(step);
      if (cooldown && step.trace[0]!.rule !== null) next.cooldowns[event] = count(next.tick + cooldown);
    }
    switch (action.kind) {
      case 'send': fire(action.event, action.cooldown); break;
      case 'choose': {
        if (!Array.isArray(action.events) || !action.events.length || action.events.length > 128) throw new Error('候选事件需要 1～128 个');
        action.events.forEach(input);
        next.random = (Math.imul(next.random, 1664525) + 1013904223) >>> 0;
        fire(action.events[Math.floor(next.random / 4294967296 * action.events.length)]!);
        break;
      }
      case 'after':
        timerId(action.id);
        if (next.timers.length >= 256 || next.timers.some((t) => t.id === action.id)) throw new Error('计时器已满或重名');
        next.timers.push({ id: action.id, event: input(action.event), at: count(next.tick + count(action.delay, 1)) });
        break;
      case 'cancel':
        timerId(action.id);
        next.timers = next.timers.filter((t) => t.id !== action.id);
        break;
      case 'advance': {
        const end = count(next.tick + count(action.ticks));
        next.timers.sort((a, b) => a.at - b.at);
        while (next.timers.length && next.timers[0]!.at <= end) {
          const t = next.timers.shift()!;
          next.tick = t.at;
          fire(t.event);
        }
        next.tick = end;
        for (const key of Object.keys(next.cooldowns)) if (next.cooldowns[key]! <= end) delete next.cooldowns[key];
        break;
      }
      default: throw new Error('未知操作');
    }
    const recorded = copy(action);
    current = { ...next, ...machine.snapshot() };
    actions.push(recorded);
    return { fired, snapshot: copy(current) };
  }
  return {
    dispatch, save: () => copy(current),
    recording: () => copy({ start, actions }),
    checkpoint() { start = copy(current); actions.length = 0; return copy(start); },
  };
}

export function replay(book: RuleBook, recording: { start: RuleSave; actions: Action[] }) {
  const session = createSession(book, 0, recording.start);
  const steps = recording.actions.map(session.dispatch);
  return { steps, snapshot: session.save() };
}
