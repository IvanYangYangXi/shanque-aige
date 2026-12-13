// 分享页 share.html 的脚本（docs/16 第 2 节）：显示游戏链接的二维码（离线生成）和“复制链接”。
// 链接取本页所在目录（index.html）；页面在本机地址或本地文件打开、并且构建时已经知道发布链接（qr.png）时，用构建时的二维码。
import qrcode from 'qrcode-generator';

function utf8Bytes(s: string): string {
  return Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join('');
}

function qrDataUrl(text: string): string {
  const q = qrcode(0, 'M');
  q.addData(utf8Bytes(text), 'Byte');
  q.make();
  return q.createDataURL(6, 2);
}

const gameUrl = new URL('./', location.href).href;
const local = location.protocol === 'file:' || /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);
const img = document.getElementById('qr') as HTMLImageElement | null;
const urlEl = document.getElementById('url');
if (img && !(local && img.getAttribute('src'))) img.src = qrDataUrl(gameUrl);
if (urlEl) urlEl.textContent = gameUrl;
(window as unknown as { __aigeSharePage?: unknown }).__aigeSharePage = { gameUrl, qr: img?.src ?? null };

document.getElementById('copy')?.addEventListener('click', async () => {
  const btn = document.getElementById('copy')!;
  try { await navigator.clipboard.writeText(gameUrl); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = gameUrl; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch { /* 不支持时只能手动复制 */ }
    ta.remove();
  }
  btn.textContent = '已复制';
  setTimeout(() => { btn.textContent = '复制链接'; }, 1500);
});
