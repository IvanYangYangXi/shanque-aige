// 帧动画（SpriteAnimator）：按 fps 切换 Sprite.frame，发帧事件。逻辑部分，无头模拟里同样运行（帧事件可以驱动玩法）。
import { defaultsOf, defineSystem, getComponentDef, SPRITE_END_EVENT, SPRITE_EVENT, type SpriteApi, type SpriteClip, type World } from '@aige/core';

interface AnimData { clips: SpriteClip[]; clip: string; playing: boolean; speed: number }
interface State { clip: string; t: number; index: number; playing: boolean; finished: boolean }

export function createSpriteAnimator() {
  const states = new Map<string, State>();
  let ecs: World | null = null;
  const resolve = (idOrName: string): string | null => {
    if (!ecs) return null;
    if (ecs.entities.has(idOrName)) return idOrName;
    for (const r of ecs.entities.values()) if (r.name === idOrName) return r.id;
    return null;
  };
  const dataOf = (id: string): AnimData | null => {
    const raw = ecs?.entities.get(id)?.components.get('SpriteAnimator');
    return raw ? ({ ...(defaultsOf(getComponentDef('SpriteAnimator')!) as object), ...(raw as object) } as AnimData) : null;
  };
  const spriteOf = (id: string) => ecs?.entities.get(id)?.components.get('Sprite') as { frame: number; flipX: boolean; flipY: boolean } | undefined;
  const stateOf = (id: string): State | null => {
    let s = states.get(id);
    if (s) return s;
    const d = dataOf(id);
    if (!d) return null;
    const clip = d.clip || d.clips[0]?.name || '';
    s = { clip, t: 0, index: 0, playing: d.playing, finished: false };
    states.set(id, s);
    return s;
  };

  const api: SpriteApi = {
    play(entity, clip, restart = false) {
      const id = resolve(entity);
      const d = id ? dataOf(id) : null;
      if (!id || !d) return false;
      if (!d.clips.some((c) => c.name === clip)) return false;
      const s = stateOf(id)!;
      if (s.clip === clip && s.playing && !restart && !s.finished) return true;
      Object.assign(s, { clip, t: 0, index: 0, playing: true, finished: false });
      const c = d.clips.find((x) => x.name === clip)!;
      const sp = spriteOf(id);
      if (sp && c.frames.length) sp.frame = c.frames[0]!;
      return true;
    },
    stop(entity) { const id = resolve(entity); const s = id ? stateOf(id) : null; if (s) s.playing = false; },
    clip(entity) { const id = resolve(entity); return (id && stateOf(id)?.clip) || null; },
    finished(entity) { const id = resolve(entity); return !!(id && stateOf(id)?.finished); },
    setFrame(entity, frame) { const id = resolve(entity); const sp = id ? spriteOf(id) : undefined; if (sp) sp.frame = Math.max(0, Math.floor(frame)); },
    flip(entity, x, y) { const id = resolve(entity); const sp = id ? spriteOf(id) : undefined; if (!sp) return; if (x !== undefined) sp.flipX = x; if (y !== undefined) sp.flipY = y; },
  };

  const system = defineSystem({
    name: 'aige.sprite-animator',
    phase: 'post-logic',
    init(w: World) { ecs = w; },
    update({ world: w, dt }) {
      ecs = w;
      for (const r of w.entities.values()) {
        if (r.alive === false || !r.components.has('SpriteAnimator')) continue;
        const d = dataOf(r.id)!;
        const s = stateOf(r.id)!;
        const clip = d.clips.find((c) => c.name === s.clip) ?? d.clips[0];
        if (!clip || !clip.frames.length) continue;
        if (s.clip !== clip.name) Object.assign(s, { clip: clip.name, t: 0, index: 0 });
        const sp = spriteOf(r.id);
        if (!s.playing || s.finished) { if (sp && sp.frame !== clip.frames[s.index]) sp.frame = clip.frames[Math.min(s.index, clip.frames.length - 1)]!; continue; }
        s.t += dt * d.speed;
        const step = 1 / clip.fps;
        while (s.t >= step) {
          s.t -= step;
          let next = s.index + 1;
          if (next >= clip.frames.length) {
            if (!clip.loop) { s.finished = true; w.events.emit(SPRITE_END_EVENT, { entity: r.id, name: r.name, clip: clip.name }, w.time.fixedFrame); break; }
            next = 0;
          }
          s.index = next;
          for (const ev of clip.events) if (ev.frame === next) w.events.emit(SPRITE_EVENT, { entity: r.id, name: r.name, clip: clip.name, event: ev.name, frame: next }, w.time.fixedFrame);
        }
        if (sp) sp.frame = clip.frames[s.index]!;
      }
      for (const id of [...states.keys()]) if (!w.entities.has(id)) states.delete(id);
    },
    dispose() { states.clear(); ecs = null; },
  });
  return { system, api, states };
}
