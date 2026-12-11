// ID 生成：前缀 + ULID（见 docs/03 第 5 节）。只给编辑器和工具使用；游戏逻辑请用 world.rng。
const ENC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
let lastTime = -1;
let lastRand: number[] = [];

function randomDigits(): number[] {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b & 31);
}

/** 生成单调递增的 ULID（同一毫秒内递增随机部分）。 */
export function ulid(now: number = Date.now()): string {
  let rand: number[];
  if (now === lastTime) {
    rand = lastRand.slice();
    for (let i = rand.length - 1; i >= 0; i--) {
      if (rand[i]! < 31) { rand[i]!++; break; }
      rand[i] = 0;
    }
  } else {
    rand = randomDigits();
  }
  lastTime = now;
  lastRand = rand;
  let time = '';
  let t = now;
  for (let i = 0; i < 10; i++) { time = ENC[t % 32] + time; t = Math.floor(t / 32); }
  return time + rand.map((d) => ENC[d]).join('');
}

export type IdKind = 'e' | 'a' | 's';

export function newId(kind: IdKind): string {
  return kind + '_' + ulid();
}

export function isId(value: unknown, kind?: IdKind): value is string {
  if (typeof value !== 'string') return false;
  return kind ? new RegExp('^' + kind + '_[0-9A-HJKMNP-TV-Z]{26}$').test(value) : /^[eas]_[0-9A-HJKMNP-TV-Z]{26}$/.test(value);
}
