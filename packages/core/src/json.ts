// 写盘约定（docs/03 第 6 节）：2 空格缩进、LF、浮点数最多 4 位小数、纯数值/字符串数组写成一行。

export function roundNumber(n: number): number {
  const r = Math.round(n * 10000) / 10000;
  return Object.is(r, -0) ? 0 : r;
}

export function roundDeep<T>(v: T): T {
  if (typeof v === 'number') return roundNumber(v) as T;
  if (Array.isArray(v)) return v.map(roundDeep) as T;
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) o[k] = roundDeep(x);
    return o as T;
  }
  return v;
}

function isFlat(a: unknown[]): boolean {
  return a.every((x) => x === null || typeof x !== 'object');
}

export function stringifyStable(value: unknown, indent = ''): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const next = indent + '  ';
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (isFlat(value)) return '[' + value.map((x) => JSON.stringify(x)).join(', ') + ']';
    return '[\n' + value.map((x) => next + stringifyStable(x, next)).join(',\n') + '\n' + indent + ']';
  }
  const entries = Object.entries(value).filter(([, x]) => x !== undefined);
  if (entries.length === 0) return '{}';
  return '{\n' + entries.map(([k, x]) => next + JSON.stringify(k) + ': ' + stringifyStable(x, next)).join(',\n') + '\n' + indent + '}';
}

export function toFileText(value: unknown): string {
  return stringifyStable(roundDeep(value)) + '\n';
}

export function deepClone<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}
