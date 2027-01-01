import { useText } from './i18n';
// 贴图查看器：RGBA / RGB / R / G / B / A 通道切换（单通道显示为灰度），滚轮缩放、拖动平移、像素值读数。
import { useEffect, useRef, useState } from 'react';
import { set, useStore } from './store';
import type { Channel } from './texture-util';

const CHANNELS: { id: Channel; label: string; key: string; tip: string }[] = [
  { id: 'rgba', label: 'RGBA', key: '1', tip: '颜色 + 透明（透明部分显示棋盘格）' },
  { id: 'rgb', label: 'RGB', key: '2', tip: '只看颜色，忽略透明' },
  { id: 'r', label: 'R', key: 'r', tip: '红色通道（灰度）' },
  { id: 'g', label: 'G', key: 'g', tip: '绿色通道（灰度）' },
  { id: 'b', label: 'B', key: 'b', tip: '蓝色通道（灰度）' },
  { id: 'a', label: 'A', key: 'a', tip: '透明通道（灰度）' },
];

export function ImageViewer() {
  const tx = useText();
  const req = useStore((s) => s.viewer);
  const [base, setBase] = useState<ImageData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [channel, setChannel] = useState<Channel>('rgba');
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const [pixel, setPixel] = useState<{ x: number; y: number; v: number[] } | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const close = () => set({ viewer: null });

  // 加载图像，读出原始像素
  useEffect(() => {
    setBase(null); setErr(null); setPixel(null); setChannel('rgba');
    if (!req) return;
    let alive = true;
    req.load().then((src) => {
      if (!alive) return;
      const c = document.createElement('canvas');
      c.width = src.width; c.height = src.height;
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(src, 0, 0);
      setBase(ctx.getImageData(0, 0, c.width, c.height));
    }).catch((e) => alive && setErr((e as Error).message ?? String(e)));
    return () => { alive = false; };
  }, [req]);

  // 适应窗口
  const fit = () => {
    if (!base || !stage.current) return;
    const r = stage.current.getBoundingClientRect();
    const zoom = Math.min((r.width - 40) / base.width, (r.height - 40) / base.height, 8);
    setView({ zoom, x: (r.width - base.width * zoom) / 2, y: (r.height - base.height * zoom) / 2 });
  };
  useEffect(fit, [base]);

  // 按通道生成显示用的像素
  useEffect(() => {
    if (!base || !canvas.current) return;
    const c = canvas.current;
    c.width = base.width; c.height = base.height;
    const out = new ImageData(new Uint8ClampedArray(base.data), base.width, base.height);
    const d = out.data;
    if (channel !== 'rgba') {
      const off = channel === 'r' ? 0 : channel === 'g' ? 1 : channel === 'b' ? 2 : channel === 'a' ? 3 : -1;
      for (let i = 0; i < d.length; i += 4) {
        if (off >= 0) { const v = d[i + off]!; d[i] = d[i + 1] = d[i + 2] = v; }
        d[i + 3] = 255;
      }
    }
    c.getContext('2d')!.putImageData(out, 0, 0);
  }, [base, channel]);

  // 按键：1/2/R/G/B/A 切通道，F 适应，Esc 关闭
  useEffect(() => {
    if (!req) return;
    const fn = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'escape') { e.preventDefault(); close(); return; }
      if (k === 'f') { fit(); return; }
      const ch = CHANNELS.find((c) => c.key === k);
      if (ch) { e.preventDefault(); setChannel(ch.id); }
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  });

  if (!req) return null;
  const onWheel = (e: React.WheelEvent) => {
    const r = stage.current!.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const zoom = Math.min(64, Math.max(0.05, view.zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
    const k = zoom / view.zoom;
    setView({ zoom, x: mx - (mx - view.x) * k, y: my - (my - view.y) * k });
  };
  const onMove = (e: React.PointerEvent) => {
    const r = stage.current!.getBoundingClientRect();
    if (drag.current) setView((v) => ({ ...v, x: drag.current!.vx + e.clientX - drag.current!.x, y: drag.current!.vy + e.clientY - drag.current!.y }));
    if (!base) return;
    const px = Math.floor((e.clientX - r.left - view.x) / view.zoom), py = Math.floor((e.clientY - r.top - view.y) / view.zoom);
    if (px < 0 || py < 0 || px >= base.width || py >= base.height) { setPixel(null); return; }
    const i = (py * base.width + px) * 4;
    setPixel({ x: px, y: py, v: [base.data[i]!, base.data[i + 1]!, base.data[i + 2]!, base.data[i + 3]!] });
  };
  return (
    <div className="viewer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="viewer">
        <div className="viewer-bar">
          <span className="strong viewer-title" title={req.title}>{req.title}</span>
          {base && <span className="muted mono">{base.width} × {base.height}</span>}
          <div className="group">
            {CHANNELS.map((c) => <button key={c.id} className={'ch ch-' + c.id + (channel === c.id ? ' on' : '')} title={tx.label(c.tip) + '（' + c.key.toUpperCase() + '）'} onClick={() => setChannel(c.id)}>{c.label}</button>)}
          </div>
          <div className="group">
            <button title={tx('适应窗口（F）')} onClick={fit}>{tx('适应')}</button>
            <button title={tx('原始大小')} onClick={() => setView((v) => ({ ...v, zoom: 1 }))}>1:1</button>
            <span className="muted mono">{Math.round(view.zoom * 100)}%</span>
          </div>
          <button className="viewer-close" title={tx('关闭（Esc）')} onClick={close}>×</button>
        </div>
        <div ref={stage} className={'viewer-stage' + (channel === 'rgba' ? ' checker' : '')} onWheel={onWheel}
          onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }; }}
          onPointerUp={() => { drag.current = null; }} onPointerMove={onMove} onPointerLeave={() => setPixel(null)}>
          {err ? <div className="empty">{err}</div> : !base ? <div className="empty">{tx('加载中…')}</div> : null}
          <canvas ref={canvas} className="viewer-canvas" style={{ transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.zoom + ')', imageRendering: view.zoom >= 2 ? 'pixelated' : 'auto', visibility: base ? 'visible' : 'hidden' }} />
        </div>
        <div className="viewer-foot muted mono">
          {pixel ? '(' + pixel.x + ', ' + pixel.y + ')  R ' + pixel.v[0] + '  G ' + pixel.v[1] + '  B ' + pixel.v[2] + '  A ' + pixel.v[3] : tx('滚轮缩放 · 拖动平移 · 1/2/R/G/B/A 切换通道 · F 适应 · Esc 关闭')}
          {req.note && <span className="viewer-note">{req.note}</span>}
        </div>
      </div>
    </div>
  );
}
