/** 可在编辑器和固定步逻辑中复用的确定性规则。一次外部输入及其内部事件共同提交。 */
export interface Rule {
  from: string;
  on: string;
  to: string;
  when?: { key: string; min?: number; max?: number }[];
  add?: Record<string, number>;
  queue?: string[];
  emit?: string[];
}
export interface RuleBook {
  states: string[];
  initial: string;
  values?: Record<string, number>;
  rules: Rule[];
}
export interface TraceStep {
  event: string;
  from: string;
  to: string;
  rule: number | null;
  blocked: number[];
}

function check(ok: unknown, path: string, message: string): asserts ok {
  if (!ok) throw new Error(path + '：' + message);
}
function object(v: unknown, path: string, keys?: string[]) {
  check(v && typeof v === 'object' && !Array.isArray(v), path, '需要对象');
  if (keys) for (const key of Object.keys(v)) check(keys.includes(key), path + '.' + key, '未知字段，可用 ' + keys.join(', '));
}
function name(v: unknown, path: string) {
  check(typeof v === 'string' && v.trim() === v && v.length && v.length <= 80 && !['__proto__', 'constructor', 'prototype'].includes(v), path, '需要 1～80 字符的名称，不能含首尾空白或保留名');
}
function list(v: unknown, path: string, limit: number) {
  check(Array.isArray(v) && v.length <= limit, path, '需要数组，最多 ' + limit + ' 项');
}
function integer(v: unknown, path: string) {
  check(Number.isSafeInteger(v), path, '需要安全整数');
}

function validate(book: RuleBook) {
  object(book, 'book', ['states', 'initial', 'values', 'rules']);
  list(book.states, 'states', 128);
  const states = new Set<string>();
  for (const [i, state] of book.states.entries()) {
    name(state, 'states[' + i + ']');
    check(!states.has(state), 'states[' + i + ']', '重复状态 ' + state);
    states.add(state);
  }
  check(states.has(book.initial), 'initial', '初始状态未声明');
  if (book.values !== undefined) object(book.values, 'values');
  const values = book.values ?? {};
  check(Object.keys(values).length <= 128, 'values', '最多 128 个计数器');
  for (const [key, value] of Object.entries(values)) {
    name(key, 'values'); integer(value, 'values.' + key);
  }
  list(book.rules, 'rules', 512);
  const inputs = new Set<string>();
  for (const [i, rule] of book.rules.entries()) {
    const at = 'rules[' + i + ']';
    object(rule, at, ['from', 'on', 'to', 'when', 'add', 'queue', 'emit']);
    check(states.has(rule.from), at + '.from', '状态未声明');
    check(states.has(rule.to), at + '.to', '状态未声明');
    name(rule.on, at + '.on');
    inputs.add(rule.on);
    const guarded = new Set<string>();
    if (rule.when !== undefined) list(rule.when, at + '.when', 32);
    for (const [j, cond] of (rule.when ?? []).entries()) {
      const field = at + '.when[' + j + ']';
      object(cond, field, ['key', 'min', 'max']);
      name(cond.key, field + '.key');
      check(Object.hasOwn(values, cond.key), field, '未声明计数器 ' + cond.key);
      check(!guarded.has(cond.key), field, '同一计数器的上下限请写在一起');
      guarded.add(cond.key);
      check(cond.min !== undefined || cond.max !== undefined, field, '至少需要一个边界');
      if (cond.min !== undefined) integer(cond.min, field + '.min');
      if (cond.max !== undefined) integer(cond.max, field + '.max');
      check((cond.min ?? -Infinity) <= (cond.max ?? Infinity), field, '最小值不能大于最大值');
    }
    if (rule.add !== undefined) object(rule.add, at + '.add');
    for (const [key, value] of Object.entries(rule.add ?? {})) {
      check(Object.hasOwn(values, key), at + '.add', '未声明计数器 ' + key);
      integer(value, at + '.add.' + key);
    }
    for (const field of ['emit', 'queue'] as const) {
      if (rule[field] !== undefined) list(rule[field], at + '.' + field, 16);
      for (const event of rule[field] ?? []) name(event, at + '.' + field);
    }
  }
  for (const [i, rule] of book.rules.entries()) {
    for (const event of rule.queue ?? []) check(inputs.has(event), 'rules[' + i + '].queue', event + ' 没有接收规则，对外通知请用 emit');
  }
  return inputs;
}

export interface Snapshot { state: string; values: Record<string, number> }

export function createMachine(definition: RuleBook, saved?: Snapshot) {
  const inputs = validate(definition);
  // 复制已校验的声明，避免创建后编辑原对象改变运行中的规则。
  const book: RuleBook = JSON.parse(JSON.stringify(definition));
  let state = book.initial;
  let values = { ...book.values };
  if (saved !== undefined) {
    object(saved, 'snapshot');
    check(book.states.includes(saved.state), 'snapshot.state', '存档状态不存在，请迁移后再读取');
    object(saved.values, 'snapshot.values');
    for (const [key, value] of Object.entries(saved.values)) {
      check(Object.hasOwn(values, key), 'snapshot.values.' + key, '旧字段已移除，请先迁移');
      integer(value, key);
      values[key] = value;
    }
    state = saved.state;
  }
  const snapshot = () => ({ state, values: { ...values } });
  function send(event: string) {
    check(inputs.has(event), 'event', '未知输入 ' + event);
    let next = state;
    const draft = { ...values };
    const pending = [event];
    const emitted: string[] = [];
    const trace: TraceStep[] = [];
    for (let cursor = 0; cursor < pending.length; cursor++) {
      const current = pending[cursor]!;
      const blocked: number[] = [];
      let match: number | null = null;
      for (const [i, r] of book.rules.entries()) {
        if (r.from !== next || r.on !== current) continue;
        if (r.when?.some((c) => draft[c.key]! < (c.min ?? -Infinity) || draft[c.key]! > (c.max ?? Infinity))) {
          blocked.push(i);
          continue;
        }
        check(match === null, 'rules[' + i + ']', '与 rules[' + match + '] 同时命中 ' + next + ' / ' + current);
        match = i;
      }
      const from = next;
      if (match !== null) {
        const rule = book.rules[match]!;
        for (const [key, delta] of Object.entries(rule.add ?? {})) {
          const value = draft[key]! + delta;
          integer(value, 'rules[' + match + '].add.' + key);
          draft[key] = value;
        }
        next = rule.to;
        pending.push(...(rule.queue ?? []));
        check(pending.length <= 64, 'rules[' + match + '].queue', '单次输入超过 64 个事件，请检查循环');
        emitted.push(...(rule.emit ?? []));
      }
      trace.push({ event: current, from, to: next, rule: match, blocked });
    }
    state = next;
    values = draft;
    return { ...snapshot(), emitted, trace };
  }
  return { send, snapshot };
}

export function previewRules(book: RuleBook, events: string[]) {
  list(events, 'events', 64);
  const machine = createMachine(book);
  const steps = events.map((event, i) => {
    try { return machine.send(event); }
    catch (e) { throw new Error('events[' + i + ']：' + (e as Error).message); }
  });
  return { ...machine.snapshot(), steps };
}
