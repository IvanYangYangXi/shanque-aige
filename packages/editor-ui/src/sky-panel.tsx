import { useText } from './i18n';
// Details 里的天光面板：全景预览（可以直接拖 6 个方向点）+ 每个方向的颜色、强度、方位角、仰角。
// 拖动时只预览（不写盘），松手时提交一次，进撤销历史。
import { useEffect, useRef, useState } from 'react';
import { Color } from 'three/webgpu';
import { getComponentDef, SKY_LOBES, type EntityData } from '@aige/core';
import { sixColorEnvironment, skyDirAngles, skyDirVector, skyWithDefaults, type SkyLightData } from '@aige/runtime';
import * as A from './actions';
import { ColorInput, FieldEditor, NumberInput } from './panels';

const PW = 256, PH = 128;

/** 方向 → 全景图上的位置（和 three 的等距柱状投影一致，图的上方是天顶） */
function toXY(dir: [number, number]): { x: number; y: number } {
  const v = skyDirVector(dir);
  const u = Math.atan2(v.z, v.x) / (2 * Math.PI) + 0.5;
  const vv = Math.asin(Math.max(-1, Math.min(1, v.y))) / Math.PI + 0.5;
  return { x: u * PW, y: (1 - vv) * PH };
}

function fromXY(x: number, y: number): [number, number] {
  const u = Math.min(1, Math.max(0, x / PW)), vv = 1 - Math.min(1, Math.max(0, y / PH));
  const th = (u - 0.5) * Math.PI * 2, lat = (vv - 0.5) * Math.PI;
  const v = skyDirVector([0, 0]).set(Math.cos(th) * Math.cos(lat), Math.sin(lat), Math.sin(th) * Math.cos(lat));
  return skyDirAngles(v);
}

/** 滑条：拖动时 onPreview，松开时 onCommit */
function LiveRange({ value, min, max, step = 1, onPreview, onCommit }: { value: number; min: number; max: number; step?: number; onPreview: (v: number | undefined) => void; onCommit: (v: number) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const cb = useRef({ value, onPreview, onCommit });
  cb.current = { value, onPreview, onCommit };
  useEffect(() => {
    const el = ref.current!;
    const onInput = () => cb.current.onPreview(Number(el.value));
    const onChange = () => { const v = Number(el.value); if (v !== cb.current.value) cb.current.onCommit(v); else cb.current.onPreview(undefined); };
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    return () => { el.removeEventListener('input', onInput); el.removeEventListener('change', onChange); };
  }, []);
  useEffect(() => { if (ref.current && document.activeElement !== ref.current) ref.current.value = String(value); }, [value]);
  return <input ref={ref} type="range" min={min} max={max} step={step} defaultValue={value} />;
}

export function SkyLightEditor({ entity, data }: { entity: EntityData; data: Record<string, unknown> }) {
  const tx = useText();
  const def = getComponentDef('SkyLight')!;
  const saved = skyWithDefaults(data);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  useEffect(() => setDraft({}), [data]);
  const sky = { ...saved, ...draft } as SkyLightData;
  const path = (k: string) => 'components.SkyLight.' + k;
  const preview = (k: string, v: unknown) => {
    setDraft((d) => { const n = { ...d }; if (v === undefined) delete n[k]; else n[k] = v; return n; });
    A.previewEntity(entity.id, path(k), v);
  };
  const commit = (k: string, v: unknown) => A.setPath(entity.id, path(k), v);
  const field = (k: string) => <FieldEditor key={k} label={tx.label(def.fields[k]!.label ?? k)} def={def.fields[k]!} value={saved[k] ?? def.fields[k]!.default} onCommit={(v) => commit(k, v)} onPreview={(v) => preview(k, v)} />;

  // 全景预览
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (sky.mode !== 'colors' || !canvas.current) return;
    const t = sixColorEnvironment(sky, PW, PH);
    const src = t.image.data as Float32Array;
    const ctx = canvas.current.getContext('2d')!;
    const img = ctx.createImageData(PW, PH);
    const c = new Color();
    for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) {
      const si = ((PH - 1 - y) * PW + x) * 4, di = (y * PW + x) * 4; // 贴图第 0 行在下方
      c.setRGB(src[si]!, src[si + 1]!, src[si + 2]!); // 线性 → 显示时转 sRGB
      const hexv = c.getHex();
      img.data[di] = (hexv >> 16) & 255; img.data[di + 1] = (hexv >> 8) & 255; img.data[di + 2] = hexv & 255; img.data[di + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    t.dispose();
  });

  // 拖动方向点
  const drag = useRef<string | null>(null);
  const local = (e: React.PointerEvent) => { const r = canvas.current!.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * PW, y: ((e.clientY - r.top) / r.height) * PH }; };
  const onDown = (e: React.PointerEvent) => {
    const p = local(e);
    let best: string | null = null, bd = 14;
    for (const l of SKY_LOBES) { const q = toXY(sky[l.key + 'Dir'] as [number, number]); const d = Math.min(Math.hypot(q.x - p.x, q.y - p.y), Math.hypot(q.x - PW - p.x, q.y - p.y), Math.hypot(q.x + PW - p.x, q.y - p.y)); if (d < bd) { bd = d; best = l.key; } }
    if (!best) return;
    drag.current = best;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => { if (drag.current) { const p = local(e); preview(drag.current + 'Dir', fromXY(p.x, p.y)); } };
  const onUp = () => {
    const k = drag.current;
    drag.current = null;
    if (!k) return;
    const v = draft[k + 'Dir'];
    if (v) commit(k + 'Dir', v);
  };

  const resetDirs = () => A.edit('天光方向恢复为 6 个轴', [{ op: 'update', id: entity.id, set: Object.fromEntries(SKY_LOBES.map((l) => [path(l.key + 'Dir'), [l.dir[0], l.dir[1]]])) }]);

  return (
    <div className="sky">
      {field('mode')}
      {sky.mode === 'colors' ? <>
        <div className="sky-pano">
          <canvas ref={canvas} width={PW} height={PH} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} />
          {SKY_LOBES.map((l) => { const q = toXY(sky[l.key + 'Dir'] as [number, number]); return <span key={l.key} className="sky-dot" style={{ left: (q.x / PW) * 100 + '%', top: (q.y / PH) * 100 + '%', background: sky[l.key] as string }}>{tx.label(l.label)}</span>; })}
          <div className="sky-axis"><span>{tx('西')}</span><span>{tx('北')}</span><span>{tx('东')}</span><span>{tx('南')}</span><span>{tx('西')}</span></div>
        </div>
        <div className="hint-line">{tx('全景图上方是天顶、下方是地面。拖动圆点直接改方向，松手才提交。')}</div>
        <div className="sky-lobes">{SKY_LOBES.map((l) => {
          const dir = (sky[l.key + 'Dir'] as [number, number]) ?? [l.dir[0], l.dir[1]];
          const sd = (saved[l.key + 'Dir'] as [number, number]) ?? [l.dir[0], l.dir[1]];
          return (
            <div key={l.key} className={'sky-lobe sky-row-' + l.key}>
              <span className="sky-name strong">{tx.label(l.label)}</span>
              <ColorInput value={saved[l.key] as string} onCommit={(v) => commit(l.key, v)} onPreview={(v) => preview(l.key, v)} />
              <span className="muted">{tx('强度')}</span>
              <NumberInput min={0} max={20} step={.05} onPreview={v=>preview(l.key+'Intensity',v)} value={Number(saved[l.key + 'Intensity'] ?? 1)} onCommit={(v) => commit(l.key + 'Intensity', v)} />
              <span className="muted" title={tx('方位角：0 北，90 东，180 南，270 西')}>{tx('方位')}</span>
              <LiveRange value={sd[0]} min={0} max={360} onPreview={(v) => preview(l.key + 'Dir', v === undefined ? undefined : [v, sd[1]])} onCommit={(v) => commit(l.key + 'Dir', [v, sd[1]])} />
              <span className="mono">{Math.round(dir[0])}°</span>
              <span className="muted" title={tx('仰角：90 朝上，-90 朝下')}>{tx('仰角')}</span>
              <LiveRange value={sd[1]} min={-90} max={90} onPreview={(v) => preview(l.key + 'Dir', v === undefined ? undefined : [sd[0], v])} onCommit={(v) => commit(l.key + 'Dir', [sd[0], v])} />
              <span className="mono">{Math.round(dir[1])}°</span>
            </div>
          );
        })}</div>
        {field('sharpness')}
        <div className="field"><label></label><button onClick={resetDirs}>{tx('方向恢复为 6 个轴')}</button></div>
      </> : <>
        {field('texture')}
        {field('rotation')}
      </>}
      {field('intensity')}
      {field('background')}
      {sky.background && field('backgroundBlur')}
    </div>
  );
}