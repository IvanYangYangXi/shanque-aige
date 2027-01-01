import { useText } from './i18n';
import { NumberInput } from "./number-input";
// SpriteAnimator 片段的可视化编辑（docs/05 第 13 节）：Details 面板里 clips 字段旁的“编辑动画…”打开。
// 左边片段列表（新建、改名、删除、设为默认），中间是当前片段的帧条（拖动排序、删除、点选后加帧事件），fps、循环，
// 下面是精灵图集的全部帧（点击追加），右上角预览播放。每次修改 = 一次 scene.edit（一个可撤销事务）。
import { useEffect, useMemo, useState } from 'react';
import { defaultsOf, getComponentDef, type EntityData, type SpriteClip } from '@aige/core';
import * as A from './actions';
import { useStore } from './store';
import { assetUrl } from './viewport';

interface AnimData { clips: SpriteClip[]; clip: string; playing: boolean; speed: number }
interface SpriteLite { texture: string | null; grid: [number, number] }
const animOf = (e: EntityData | undefined) => ({ ...(defaultsOf(getComponentDef('SpriteAnimator')!) as object), ...((e?.components.SpriteAnimator ?? {}) as object) }) as AnimData;
const spriteOf = (e: EntityData | undefined) => ({ texture: null, grid: [1, 1], ...((e?.components.Sprite ?? {}) as object) }) as SpriteLite;

let openFor: ((id: string | null) => void) | null = null;
/** 打开动画编辑器（Details 面板、测试调用） */
export function openSpriteAnimEditor(id: string | null): void { openFor?.(id); }

/** Details 面板里 clips 字段的显示：片段数 + 打开按钮 */
export function SpriteClipsField({ entity, value }: { entity: string; value: unknown }) {
  const tx = useText();
  const n = Array.isArray(value) ? value.length : 0;
  return <span className="clips-field"><span className="muted">{n} {tx('个片段')}</span> <button onClick={() => openSpriteAnimEditor(entity)}>{tx('编辑动画…')}</button></span>;
}

/** 帧缩略图：用 CSS 背景切出精灵图集的一格（不需要知道贴图像素尺寸） */
function Frame({ url, grid, frame, size = 48 }: { url: string | null; grid: [number, number]; frame: number; size?: number }) {
  const cols = Math.max(1, Math.floor(grid[0] || 1)), rows = Math.max(1, Math.floor(grid[1] || 1));
  const f = Math.max(0, frame) % (cols * rows);
  const c = f % cols, r = Math.floor(f / cols);
  return <div className="anim-frame-img" style={{ width: size, height: size, backgroundImage: url ? 'url("' + url + '")' : undefined, backgroundSize: cols * 100 + '% ' + rows * 100 + '%', backgroundPosition: (cols > 1 ? (c / (cols - 1)) * 100 : 0) + '% ' + (rows > 1 ? (r / (rows - 1)) * 100 : 0) + '%' }} />;
}

export function SpriteAnimEditor() {
  const tx = useText();
  const [id, setId] = useState<string | null>(null);
  const doc = useStore((s) => s.doc);
  const assets = useStore((s) => s.assets);
  const [sel, setSel] = useState(0);
  const [frameSel, setFrameSel] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [playing, setPlaying] = useState(true);
  const [t, setT] = useState(0);
  useEffect(() => { openFor = (x) => { setId(x); setSel(0); setFrameSel(null); }; return () => { openFor = null; }; }, []);
  const ent = id ? doc?.entities.find((e) => e.id === id) : undefined;
  const anim = animOf(ent);
  const sp = spriteOf(ent);
  const tex = sp.texture ? assets.find((a) => a.guid === sp.texture) : undefined;
  const url = tex ? assetUrl(tex) : null;
  const clip = anim.clips[Math.min(sel, anim.clips.length - 1)];
  const total = Math.max(1, Math.floor(sp.grid[0] || 1)) * Math.max(1, Math.floor(sp.grid[1] || 1));
  useEffect(() => {
    if (!id || !playing) return;
    let raf = 0, last = performance.now();
    const loop = (now: number) => { setT((x) => x + (now - last) / 1000); last = now; raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [id, playing]);
  const previewFrame = useMemo(() => {
    if (!clip?.frames.length) return 0;
    const n = Math.floor(t * clip.fps * (anim.speed || 1));
    return clip.frames[clip.loop ? n % clip.frames.length : Math.min(n, clip.frames.length - 1)]!;
  }, [t, clip, anim.speed]);
  if (!id || !ent) return null;
  if (!ent.components.SpriteAnimator) return null;

  /** 一次修改 = 一个事务 */
  const commit = (clips: SpriteClip[], label: string, extra?: Partial<AnimData>) => {
    const set: Record<string, unknown> = { 'components.SpriteAnimator.clips': clips };
    for (const [k, v] of Object.entries(extra ?? {})) set['components.SpriteAnimator.' + k] = v;
    void A.edit('动画：' + label + '（' + ent.name + '）', [{ op: 'update', id: ent.id, set }]);
  };
  const upd = (fn: (c: SpriteClip) => SpriteClip, label: string) => { if (!clip) return; commit(anim.clips.map((c, i) => (c === clip ? fn({ ...c, frames: [...c.frames], events: [...c.events] }) : c)), label); };
  const uniqueName = (base: string) => { let n = base, i = 2; while (anim.clips.some((c) => c.name === n)) n = base + i++; return n; };
  const move = (from: number, to: number) => upd((c) => { const fr = c.frames.splice(from, 1)[0]!; c.frames.splice(to, 0, fr); c.events = c.events.map((e) => ({ ...e, frame: e.frame === from ? to : e.frame })); return c; }, '帧排序');

  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) setId(null); }}>
      <div className="modal anim-editor" data-testid="anim-editor">
        <div className="modal-title">{tx('动画片段 ·')} {ent.name}<span className="grow" />
          <span className="muted">{total} {tx('帧（')}{sp.grid[0]}×{sp.grid[1]}）</span>
          <button onClick={() => setId(null)}>{tx('关闭')}</button>
        </div>
        <div className="anim-body">
          <div className="anim-clips">
            {anim.clips.map((c, i) => (
              <div key={c.name + i} className={'anim-clip' + (c === clip ? ' on' : '')} onClick={() => { setSel(i); setFrameSel(null); setT(0); }}>
                <input value={c.name} onChange={() => {}} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== c.name && !anim.clips.some((x) => x.name === v)) commit(anim.clips.map((x) => (x === c ? { ...x, name: v } : x)), '改名 ' + c.name + ' → ' + v, anim.clip === c.name ? { clip: v } : undefined); else e.target.value = c.name; }}
                  defaultValue={c.name} key={c.name} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
                {anim.clip === c.name || (!anim.clip && i === 0) ? <span className="muted" title={tx('默认片段')}>★</span> : <button title={tx('设为默认片段')} onClick={(e) => { e.stopPropagation(); commit(anim.clips, '默认片段 ' + c.name, { clip: c.name }); }}>☆</button>}
                <button title={tx('删除片段')} onClick={(e) => { e.stopPropagation(); commit(anim.clips.filter((x) => x !== c), '删除片段 ' + c.name, anim.clip === c.name ? { clip: '' } : undefined); setSel(0); }}>×</button>
              </div>
            ))}
            <button data-testid="anim-add-clip" onClick={() => { commit([...anim.clips, { name: uniqueName('clip'), frames: [0], fps: 8, loop: true, events: [] }], '新建片段'); setSel(anim.clips.length); }}>{tx('＋ 新片段')}</button>
          </div>
          <div className="anim-main">
            {clip ? <>
              <div className="anim-props">
                <label>fps <NumberInput testId="anim-fps" min={1} max={120} step={1} value={clip.fps} onCommit={v=>upd(c=>({...c,fps:v}),'fps '+v)}/></label>
                <label><input type="checkbox" checked={clip.loop} onChange={(e) => upd((c) => ({ ...c, loop: e.target.checked }), e.target.checked ? '循环' : '不循环')} /> {tx('循环')}</label>
                <span className="grow" />
                <button onClick={() => { setPlaying(!playing); }}>{playing ? tx('暂停') : tx('播放')}</button>
                <div className="anim-preview" title={tx('预览')}><Frame url={url} grid={sp.grid} frame={previewFrame} size={72} /></div>
              </div>
              <div className="anim-strip" data-testid="anim-strip">
                {clip.frames.map((f, i) => (
                  <div key={i} className={'anim-cell' + (frameSel === i ? ' on' : '') + (drag === i ? ' dragging' : '')} draggable
                    onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); }}
                    onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}
                    onDrop={(e) => { e.preventDefault(); const from = drag ?? Number(e.dataTransfer.getData('text/plain')); setDrag(null); if (Number.isInteger(from) && from !== i) move(from, i); }}
                    onDragEnd={() => setDrag(null)}
                    onClick={() => setFrameSel(frameSel === i ? null : i)}>
                    <Frame url={url} grid={sp.grid} frame={f} />
                    <span className="anim-idx">{i}·#{f}</span>
                    {clip.events.some((e) => e.frame === i) && <span className="anim-ev" title={clip.events.filter((e) => e.frame === i).map((e) => e.name).join('、')}>◆</span>}
                    <button className="x" title={tx('删除这一帧')} onClick={(e) => { e.stopPropagation(); if (clip.frames.length > 1) upd((c) => { c.frames.splice(i, 1); c.events = c.events.filter((x) => x.frame !== i).map((x) => ({ ...x, frame: x.frame > i ? x.frame - 1 : x.frame })); return c; }, '删除帧'); }}>×</button>
                  </div>
                ))}
              </div>
              {frameSel !== null && frameSel < clip.frames.length && <div className="anim-events">
                <span>{tx('第')} {frameSel} {tx('帧的事件：')}</span>
                {clip.events.filter((e) => e.frame === frameSel).map((e, k) => <span key={k} className="chip">{e.name} <button onClick={() => upd((c) => ({ ...c, events: c.events.filter((x) => !(x.frame === frameSel && x.name === e.name)) }), '删除帧事件 ' + e.name)}>×</button></span>)}
                <input placeholder={tx('事件名，回车添加（脚本里 aige.sprite.event）')} onKeyDown={(e) => { const v = (e.target as HTMLInputElement).value.trim(); if (e.key === 'Enter' && v) { upd((c) => ({ ...c, events: [...c.events, { frame: frameSel, name: v }] }), '帧事件 ' + v); (e.target as HTMLInputElement).value = ''; } }} />
              </div>}
            </> : <div className="muted">{tx('还没有片段：点左边“新片段”')}</div>}
            <div className="muted anim-hint">{tx('点击下面的帧追加到当前片段；拖动上面的帧排序；点上面的帧编辑帧事件')}</div>
            <div className="anim-sheet" data-testid="anim-sheet">
              {Array.from({ length: Math.min(total, 256) }, (_, f) => <div key={f} className="anim-cell" title={tx('帧') + ' ' + f} onClick={() => clip && upd((c) => ({ ...c, frames: [...c.frames, f] }), '追加帧 ' + f)}><Frame url={url} grid={sp.grid} frame={f} size={40} /><span className="anim-idx">#{f}</span></div>)}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
