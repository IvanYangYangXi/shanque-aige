// 2D 组件用到的复合字段的校验（schema.ts 的 spriteclips、vec2list 类型调用；tilelayers 在 tilemap.ts）。
import type { Issue } from '../schema';

export interface SpriteClipEvent { frame: number; name: string }
export interface SpriteClip { name: string; frames: number[]; fps: number; loop: boolean; events: SpriteClipEvent[] }

export function normalizeSpriteClips(value: unknown, path: string, issues: Issue[]): SpriteClip[] {
  if (!Array.isArray(value)) { issues.push({ path, reason: '必须是片段数组 [{ name, frames, fps, loop, events }]' }); return []; }
  const names = new Set<string>();
  return value.map((raw, i) => {
    const p = path + '[' + i + ']';
    const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    for (const k of Object.keys(c)) if (!['name', 'frames', 'fps', 'loop', 'events'].includes(k)) issues.push({ path: p + '.' + k, reason: '未知字段；片段字段有：name、frames、fps、loop、events' });
    const name = typeof c.name === 'string' && c.name ? c.name : 'clip' + i;
    if (typeof c.name !== 'string' || !c.name) issues.push({ path: p + '.name', reason: '必须是非空字符串' });
    if (names.has(name)) issues.push({ path: p + '.name', reason: '片段名重复：' + name });
    names.add(name);
    const frames = Array.isArray(c.frames) && c.frames.every((f) => Number.isInteger(f) && (f as number) >= 0) ? [...c.frames] as number[] : [];
    if (!frames.length) issues.push({ path: p + '.frames', reason: '必须是非空的帧序号数组，例如 [0, 1, 2, 3]' });
    const fps = typeof c.fps === 'number' && c.fps > 0 && c.fps <= 120 ? c.fps : 10;
    if (c.fps !== undefined && fps !== c.fps) issues.push({ path: p + '.fps', reason: '必须是 0～120 的数字' });
    const events: SpriteClipEvent[] = [];
    if (c.events !== undefined) {
      if (!Array.isArray(c.events)) issues.push({ path: p + '.events', reason: '必须是 [{ frame, name }]' });
      else c.events.forEach((e, j) => {
        const ev = (e ?? {}) as Record<string, unknown>;
        if (!Number.isInteger(ev.frame) || (ev.frame as number) < 0 || typeof ev.name !== 'string' || !ev.name) issues.push({ path: p + '.events[' + j + ']', reason: '必须是 { frame: 片段内第几帧（0 开始）, name: 事件名 }' });
        else events.push({ frame: ev.frame as number, name: ev.name });
      });
    }
    return { name, frames, fps, loop: c.loop === undefined ? true : !!c.loop, events };
  });
}

export function normalizeVec2List(value: unknown, path: string, issues: Issue[], max?: number): [number, number][] {
  if (!Array.isArray(value) || !value.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number' && Number.isFinite(n)))) {
    issues.push({ path, reason: '必须是点数组，例如 [[0, 0], [1, 0], [0, 1]]' });
    return [];
  }
  if (max !== undefined && value.length > max) issues.push({ path, reason: '最多 ' + max + ' 个点' });
  return value.map((p) => [p[0], p[1]] as [number, number]);
}
