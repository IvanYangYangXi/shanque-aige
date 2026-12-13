// 把 DOM 覆盖层（游戏 UI）画到 2D 画布上：截图（run_observe、editor_view）要包含游戏 UI，但 WebGPU 画布截图里没有 DOM。
// 只覆盖 HUD 常用的样式：背景色（含渐变取首尾色）、背景图、边框、圆角、透明度、<img>、文字（字体、颜色、阴影、按行）。
export interface PaintOptions {
  /** 画布像素 / CSS 像素 */
  scale: number;
  /** 画布左上角对应的页面坐标（CSS 像素） */
  originX: number;
  originY: number;
}

const parseColor = (c: string): string | null => (!c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c) ? null : c);

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** 画 root 下所有可见元素；返回画了多少个元素 */
export function paintDom(ctx: CanvasRenderingContext2D, root: HTMLElement, o: PaintOptions): number {
  let count = 0;
  const k = o.scale;
  const tx = (x: number) => (x - o.originX) * k, ty = (y: number) => (y - o.originY) * k;
  const visit = (el: Element, alpha: number) => {
    if (!(el instanceof HTMLElement)) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    const a = alpha * (parseFloat(cs.opacity) || 0);
    if (a <= 0.01) return;
    const r = el.getBoundingClientRect();
    // 元素的缩放（界面整体 transform: scale）：字号、边框、圆角跟着乘
    const s = el.offsetWidth > 0 ? r.width / el.offsetWidth : el.offsetHeight > 0 ? r.height / el.offsetHeight : 1;
    const x = tx(r.left), y = ty(r.top), w = r.width * k, h = r.height * k;
    if (w > 0 && h > 0) {
      ctx.save();
      ctx.globalAlpha = a;
      const rad = (parseFloat(cs.borderTopLeftRadius) || 0) * s * k;
      const bg = parseColor(cs.backgroundColor);
      const grad = /gradient\((.*)\)$/.exec(cs.backgroundImage);
      if (grad && !/conic/.test(cs.backgroundImage)) {
        const cols = [...grad[1]!.matchAll(/rgba?\([^)]*\)|#[0-9a-f]{3,8}/gi)].map((m) => m[0]);
        if (cols.length) {
          const g = ctx.createLinearGradient(x, y, x, y + h);
          g.addColorStop(0, cols[0]!); g.addColorStop(1, cols[cols.length - 1]!);
          roundRect(ctx, x, y, w, h, rad); ctx.fillStyle = g; ctx.fill();
        }
      } else if (bg) { roundRect(ctx, x, y, w, h, rad); ctx.fillStyle = bg; ctx.fill(); }
      const bimg = /url\("?([^")]+)"?\)/.exec(cs.backgroundImage)?.[1];
      if (bimg) { const im = bgImages.get(bimg) ?? loadBg(bimg); if (im.complete && im.naturalWidth) { ctx.save(); roundRect(ctx, x, y, w, h, rad); ctx.clip(); try { ctx.drawImage(im, x, y, w, h); } catch { /* 跨域图片 */ } ctx.restore(); } }
      const bw = (parseFloat(cs.borderTopWidth) || 0) * s * k;
      const bc = parseColor(cs.borderTopColor);
      if (bw > 0 && bc && cs.borderTopStyle !== 'none') { roundRect(ctx, x + bw / 2, y + bw / 2, w - bw, h - bw, Math.max(0, rad - bw / 2)); ctx.strokeStyle = bc; ctx.lineWidth = bw; ctx.stroke(); }
      if (el instanceof HTMLImageElement && el.complete && el.naturalWidth) { try { ctx.drawImage(el, x, y, w, h); } catch { /* 跨域图片画不了 */ } }
      ctx.restore();
      count++;
    }
    // 文字：直接子文本节点，按行（字符的行位置）画
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.textContent?.trim()) continue;
      ctx.save();
      ctx.globalAlpha = a;
      const fs = (parseFloat(cs.fontSize) || 14) * s * k;
      ctx.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + fs + 'px ' + cs.fontFamily;
      ctx.fillStyle = cs.color;
      ctx.textBaseline = 'middle';
      if (cs.textShadow && cs.textShadow !== 'none') { ctx.shadowColor = 'rgba(0,0,0,.9)'; ctx.shadowBlur = 3 * k; ctx.shadowOffsetY = 1 * k; }
      const text = n.textContent;
      const range = document.createRange();
      let line = '', lx = 0, ly = 0, lh = 0, top = NaN;
      const flush = () => { if (line.trim()) ctx.fillText(line, tx(lx), ty(ly + lh / 2)); line = ''; };
      for (let i = 0; i < text.length; i++) {
        range.setStart(n, i); range.setEnd(n, i + 1);
        const cr = range.getBoundingClientRect();
        if (!cr.width && !cr.height) { line += text[i]; continue; }
        if (Number.isNaN(top) || Math.abs(cr.top - top) > cr.height * 0.5) { flush(); top = cr.top; lx = cr.left; ly = cr.top; lh = cr.height; }
        line += text[i];
      }
      flush();
      ctx.restore();
    }
    for (const c of el.children) visit(c, a);
  };
  visit(root, 1);
  return count;
}

const bgImages = new Map<string, HTMLImageElement>();
function loadBg(url: string): HTMLImageElement {
  const im = new Image();
  im.src = url;
  bgImages.set(url, im);
  return im;
}
