/** 只接收和返回可序列化的数据，调用方决定存放在组件、存档还是模拟器里。 */
export type Items = Record<string, number>;
function key(id: string) {
  if (typeof id !== 'string' || !id.trim() || ['__proto__', 'constructor', 'prototype'].includes(id)) throw new Error('标识无效');
  return id;
}
function amount(n: number) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('数量需要非负安全整数');
  return n;
}
function get(bag: Items, id: string) {
  return Object.hasOwn(bag, key(id)) ? amount(bag[id]!) : 0;
}

/** 先核对全部成本，再发放奖励。容量不足和余额不足都不改变原数据。 */
export function exchange(bag: Items, cost: Items, grant: Items, caps: Items = {}): Items {
  const out = { ...bag };
  for (const [id, n] of Object.entries(bag)) { key(id); amount(n); }
  for (const [id, n] of Object.entries(cost)) {
    if (get(bag, id) < amount(n)) throw new Error('不足：' + id);
    out[id] = get(bag, id) - n;
  }
  for (const [id, n] of Object.entries(grant)) {
    out[id] = amount(get(out, id) + amount(n));
    if (Object.hasOwn(caps, id) && out[id]! > get(caps, id)) throw new Error('超出容量：' + id);
  }
  return out;
}

export interface Modifier { id: string; tags?: string[]; add?: number; factor?: number }
/** 每个修饰器只出现一次。符合全部标签的先加后乘。 */
export function attribute(base: number, tags: string[], mods: Modifier[]) {
  const seen = new Set<string>();
  let add = 0, factor = 1;
  for (const m of mods) {
    if (seen.has(key(m.id))) throw new Error('重复效果：' + m.id);
    seen.add(m.id);
    if (m.tags?.some((t) => !tags.includes(t))) continue;
    add += m.add ?? 0;
    factor *= m.factor ?? 1;
  }
  const value = (base + add) * factor;
  if (!Number.isFinite(value)) throw new Error('属性超出范围');
  return value;
}

export interface Progress { node: string; tags: string[]; bag: Items; completed: string[] }
export interface Choice {
  id: string; text: string; to: string; requires?: string[];
  cost?: Items; grant?: Items; tags?: string[]; complete?: string;
}
export type Story = Record<string, Choice[]>;
export function options(story: Story, p: Progress) {
  if (!Object.hasOwn(story, key(p.node))) throw new Error('找不到节点 ' + p.node);
  const seen = new Set<string>();
  return story[p.node]!.filter((c) => {
    if (seen.has(key(c.id)) || !Object.hasOwn(story, key(c.to))) throw new Error('选项重复或去向无效：' + c.id);
    seen.add(c.id);
    return !(c.complete && p.completed.includes(c.complete)) &&
      !c.requires?.some((t) => !p.tags.includes(t)) &&
      Object.entries(c.cost ?? {}).every(([id, n]) => get(p.bag, id) >= amount(n));
  });
}
export function choose(story: Story, p: Progress, id: string): Progress {
  const c = options(story, p).find((v) => v.id === id);
  if (!c) throw new Error('选项不可用：' + id);
  return { node: c.to, tags: [...new Set([...p.tags, ...(c.tags ?? [])])],
    completed: c.complete ? [...p.completed, key(c.complete)] : [...p.completed],
    bag: exchange(p.bag, c.cost ?? {}, c.grant ?? {}) };
}

export interface Deck { pile: string[]; hand: string[]; discard: string[]; seed: number }
export function shuffle(cards: string[], seed: number): Deck {
  if (amount(seed) > 0xffffffff) throw new Error('seed 超过 32 位');
  const pile = cards.map(key);
  for (let i = pile.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = Math.floor(seed / 4294967296 * (i + 1));
    [pile[i], pile[j]] = [pile[j]!, pile[i]!];
  }
  return { pile, hand: [], discard: [], seed };
}
export function draw(deck: Deck, n = 1): Deck {
  if (amount(n) > deck.pile.length + deck.discard.length) throw new Error('可抽牌数量不足');
  let pile = [...deck.pile], discard = [...deck.discard], seed = deck.seed;
  const hand = [...deck.hand];
  for (let i = 0; i < n; i++) {
    if (!pile.length) { ({ pile, seed } = shuffle(discard, seed)); discard = []; }
    hand.push(pile.pop()!);
  }
  return { pile, hand, discard, seed };
}
export function play(deck: Deck, index: number, bag: Items, cost: Items = {}, grant: Items = {}) {
  if (amount(index) >= deck.hand.length) throw new Error('手牌下标无效');
  const next = exchange(bag, cost, grant);
  const hand = [...deck.hand];
  const [card] = hand.splice(index, 1);
  return { bag: next, card: card!, deck: { ...deck, hand, discard: [...deck.discard, card!] } };
}

export interface Board { width: number; height: number; cells: Record<string, string> }
/** 同一对象移动到新格，或首次放置。占用冲突不会先清掉原格。 */
export function place(board: Board, id: string, x: number, y: number): Board {
  key(id);
  if (amount(x) >= amount(board.width) || amount(y) >= amount(board.height)) throw new Error('格子越界');
  const cell = x + ',' + y;
  if (board.cells[cell] !== undefined && board.cells[cell] !== id) throw new Error('格子已占用');
  const cells = { ...board.cells };
  for (const [k, item] of Object.entries(cells)) if (item === id) delete cells[k];
  cells[cell] = id;
  return { ...board, cells };
}
export function tally(points: number, delta: number, goal: number, remaining: number) {
  if (![points, delta, goal, points + delta].every(Number.isFinite)) throw new Error('分数无效');
  const score = points + delta;
  amount(remaining);
  return { score, outcome: score >= goal ? 'win' : remaining === 0 ? 'loss' : 'playing' };
}
