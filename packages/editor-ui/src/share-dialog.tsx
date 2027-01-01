import { translate, useText } from './i18n';
// 工具栏“分享”（docs/16 第 5 节）：选渠道 → 一键构建 → 产物位置、检查结果、二维码（本机 / 局域网 / 已发布链接）、
// 接下来要在已连接山雀的 Agent 中说的话。只生成本地文件；发布和上传由用户在已连接山雀的 Agent 中确认后进行。
import { useEffect, useState } from 'react';
import * as A from './actions';
import { addLocalLog, toast } from './store';

type Target = 'web' | 'wechat-link' | 'web-multiplayer' | 'wechat-miniprogram' | 'xiaohongshu';

const TARGETS: { id: Target; label: string; desc: string; need: string }[] = [
  { id: 'web', label: '网页链接', desc: '发布成在线链接，好友点开就能玩（手机、电脑都行）', need: '发布时要你确认' },
  { id: 'wechat-link', label: '微信转发', desc: '同一个网页版，加上微信内置浏览器适配；发布后在微信里转发链接', need: '发布时要你确认' },
  { id: 'web-multiplayer', label: '联机网页版', desc: '服务器权威的多人联机版本（Node 应用）', need: '需要联机功能' },
  { id: 'wechat-miniprogram', label: '微信小程序', desc: '小程序外壳（web-view）打开已发布的网页版；打不开时显示备用页', need: '直接玩要你自己的企业小程序' },
  { id: 'xiaohongshu', label: '小红书小工具', desc: '游戏卡片小工具（封面 + 开始游戏），链到网页版', need: '上传、送审要你扫码' },
];

interface Check { id: string; ok: boolean; detail: string }
interface ShareResult {
  target: Target; outDir: string; publishDir?: string; publicUrl: string | null; title: string;
  checks: Check[]; warnings: string[]; userSteps: string[]; say: string[];
  size?: { files: number; bytes: number; gzipBytes: number }; readme: string; durationMs: number;
}
interface Job { id: string; status: string; progress: number; message?: string; result?: ShareResult; error?: { message?: string } | string }

const mb = (n: number) => (n / 1048576).toFixed(1) + ' MB';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function copy(text: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); toast(translate('已复制')); } catch { toast(translate('复制失败，请手动选择文字复制')); }
}

let openFn: (() => void) | null = null;
export function openShareDialog(): void { openFn?.(); }

export function ShareButton() {
  const tx = useText();
  return <div className="group"><button title={tx('分享给好友：网页链接、微信、小程序、小红书小工具')} onClick={openShareDialog}>{tx('分享')}</button></div>;
}

export function ShareDialog() {
  const tx = useText();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<Target>('web');
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [url, setUrl] = useState('');
  const [job, setJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<{ url: string; qr: string; lan: boolean } | null>(null);
  const [pubQr, setPubQr] = useState<string | null>(null);
  openFn = () => setOpen(true);

  useEffect(() => {
    if (!open) return;
    const rpc = A.getRpc();
    if (!rpc) return;
    void rpc.call<{ settings: { title?: string; description?: string; publicUrl?: string }; local: { url: string; lan: boolean } | null }>('share.status').then((s) => {
      setTitle(s.settings.title ?? ''); setDesc(s.settings.description ?? ''); setUrl(s.settings.publicUrl ?? '');
    }).catch(() => {});
  }, [open]);

  if (!open) return null;
  const res = job?.status === 'done' ? job.result : undefined;
  const isWeb = target === 'web' || target === 'wechat-link' || target === 'web-multiplayer';

  const build = async () => {
    const rpc = A.getRpc();
    if (!rpc || busy) return;
    setBusy(true); setLocal(null); setPubQr(null);
    try {
      const params: Record<string, unknown> = { target, wait: 0 };
      if (title.trim()) params.title = title.trim();
      if (desc.trim()) params.description = desc.trim();
      if (url.trim()) params.publicUrl = url.trim();
      let j = (await rpc.call<{ job: Job }>('project.share', params)).job;
      setJob(j);
      while (j.status === 'running') {
        j = (await rpc.call<{ job: Job }>('job.status', { id: j.id, wait: 800 })).job;
        setJob(j);
      }
      if (j.status === 'done' && j.result) {
        addLocalLog('info', translate('分享产物已生成：') + j.result.outDir);
        if (j.result.publicUrl) setPubQr((await rpc.call<{ qr: string }>('share.qr', { url: j.result.publicUrl })).qr);
      } else addLocalLog('error', translate('分享失败：') + (typeof j.error === 'string' ? j.error : j.error?.message ?? j.status));
    } catch (e) {
      setJob({ id: '', status: 'failed', progress: 0, error: (e as Error).message });
    } finally { setBusy(false); await sleep(0); }
  };

  const serve = async (lan: boolean) => {
    const rpc = A.getRpc();
    if (!rpc || !res?.publishDir) return;
    try {
      const r = await rpc.call<{ url: string; qr: string; lan: boolean }>('share.serve', { dir: res.publishDir, lan });
      setLocal(r);
    } catch (e) { toast(translate('本机试玩启动失败：') + (e as Error).message); }
  };

  return (
    <div className="modal-back share-back" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setOpen(false); }}>
      <div className="modal share-dialog" role="dialog" aria-label={tx('分享')}>
        <div className="modal-title">{tx('分享给好友')}<span className="grow" /><button title={tx('关闭')} onClick={() => setOpen(false)} disabled={busy}>×</button></div>
        <div className="share-targets">
          {TARGETS.map((t) => (
            <label key={t.id} className={'share-target' + (target === t.id ? ' on' : '')} data-target={t.id}>
              <input type="radio" name="share-target" checked={target === t.id} onChange={() => { setTarget(t.id); setJob(null); setLocal(null); }} />
              <span><b>{tx.label(t.label)}</b> <span className="muted">· {tx.label(t.need)}</span><br /><span className="muted">{tx.label(t.desc)}</span></span>
            </label>
          ))}
        </div>
        <div className="share-fields">
          <label>{tx('标题')}<input value={title} placeholder={tx('默认用项目名')} onChange={(e) => setTitle(e.target.value)} /></label>
          <label>{tx('一句话介绍')}<input value={desc} placeholder={tx('好友看到的分享描述')} onChange={(e) => setDesc(e.target.value)} /></label>
          <label>{tx('已发布的链接')}<input value={url} placeholder={tx('发布为应用后得到的分享链接（可以先空着）')} onChange={(e) => setUrl(e.target.value)} /></label>
        </div>
        <div className="share-actions">
          <button className="primary share-build" onClick={() => void build()} disabled={busy}>{busy ? tx('构建中…') : tx('一键构建')}</button>
          {job && job.status === 'running' && <span className="share-progress"><span style={{ width: job.progress + '%' }} /></span>}
          {job && job.status === 'running' && <span className="muted">{job.message}</span>}
          {job && job.status === 'failed' && <span className="share-err">{tx('失败：')}{typeof job.error === 'string' ? job.error : job.error?.message}</span>}
        </div>
        {res && <div className="share-result">
          <div className="share-row"><span className="muted">{tx('产物')}</span><span className="mono share-path">{res.publishDir ?? res.outDir}</span><button onClick={() => void copy(res.publishDir ?? res.outDir)}>{tx('复制路径')}</button></div>
          {res.size && <div className="share-row"><span className="muted">{tx('体积')}</span><span>{res.size.files} {tx('个文件，')}{mb(res.size.bytes)}{tx('（gzip 后约')} {mb(res.size.gzipBytes)}）</span></div>}
          <div className="share-checks">{res.checks.map((c) => <div key={c.id} className={c.ok ? 'ok' : 'bad'}>{c.ok ? '✓' : '✕'} {c.detail}</div>)}</div>
          {res.warnings.length > 0 && <div className="share-warn">{res.warnings.map((w, i) => <div key={i}>{tx('注意：')}{w}</div>)}</div>}
          <div className="share-qrs">
            {isWeb && <div className="share-qr">
              <div><button onClick={() => void serve(false)}>{tx('本机试玩')}</button> <button onClick={() => void serve(true)} title={tx('在局域网里开放试玩地址，手机连同一个 Wi-Fi 扫码')}>{tx('手机扫码试玩')}</button></div>
              {local && <><img src={local.qr} alt={tx('试玩二维码')} /><a href={local.url} target="_blank" rel="noreferrer" className="mono">{local.url}</a><span className="muted">{local.lan ? tx('局域网地址：手机和电脑连同一个 Wi-Fi') : tx('本机地址：只能在这台电脑打开')}</span></>}
            </div>}
            {pubQr && res.publicUrl && <div className="share-qr"><b>{tx('已发布的链接')}</b><img src={pubQr} alt={tx('分享链接二维码')} /><span className="mono">{res.publicUrl}</span></div>}
          </div>
          <div className="share-steps"><b>{tx('接下来')}</b><ol>{res.userSteps.map((s, i) => <li key={i}>{s}</li>)}</ol></div>
          <div className="share-say"><b>{tx('在已连接山雀的 Agent 中说')}</b>{res.say.map((s, i) => <div key={i} className="share-row"><span className="share-quote">“{s}”</span><button onClick={() => void copy(s)}>{tx('复制文本')}</button></div>)}</div>
          <div className="muted">{tx('说明文件：')}{res.readme}{tx('（耗时')} {res.durationMs}{tx('ms）。这里只生成了本地文件，没有发布或上传任何东西。')}</div>
        </div>}
      </div>
    </div>
  );
}
