// 分享相关的 Core RPC（docs/16、docs/07 第 13 节）：
// - project.share：按渠道生成分享产物（长任务，返回 job；wait 毫秒内结束就直接带结果）；
// - share.status：分享设置、最近一次分享、本机试玩服务；
// - share.serve / share.stopServe：本机试玩（静态服务，默认只监听 127.0.0.1；lan=true 时监听局域网，手机连同一个 Wi-Fi 扫码试玩）；
// - share.qr：把一个链接生成二维码图片（离线），编辑器“分享”对话框显示用。
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CoreError } from '../errors';
import type { CoreServer } from '../server';
import { qrPng, readShareSettings, runShare, SHARE_TARGETS, type ShareParams, type ShareTarget } from '../product/share';
import { serveStatic, type StaticServer } from '../product/static-server';
import type { WebBuildResult } from '../product/web-build';

type Handler = (params: Record<string, unknown>, client: { role: string }) => Promise<unknown>;

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** 局域网 IPv4 地址（第一个非内部地址） */
export function lanAddress(): string | null {
  // 受限运行环境可能不允许枚举网卡，本机试玩和分享状态仍可用。
  let interfaces: ReturnType<typeof os.networkInterfaces>;
  try { interfaces = os.networkInterfaces(); } catch { return null; }
  for (const list of Object.values(interfaces)) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  return null;
}

const dataUrl = (png: Uint8Array) => 'data:image/png;base64,' + Buffer.from(png).toString('base64');

export function shareHandlers(server: CoreServer): Record<string, Handler> {
  const p = server.project;
  let local: { server: StaticServer; dir: string; url: string; lan: boolean } | null = null;
  // 本机试玩服务随 Core 一起结束
  const stopLocal = async () => { const l = local; local = null; if (l) await l.server.close().catch(() => {}); };
  process.once('exit', () => { void stopLocal(); });

  /** project.build 由 product 车道在最外层包装（同一把构建锁、last-build 记录、联机构建参数），运行时从最终的方法表取 */
  const callBuild = async (o: { outDir: string; multiplayer?: boolean }, client: { role: string }) => {
    const methods = (server as unknown as { methods: Record<string, Handler> }).methods;
    const fn = methods['project.build'];
    if (!fn) throw new CoreError('INTERNAL', '没有 project.build');
    return (await fn({ target: 'web', outDir: o.outDir, keepShareFiles: true, ...(o.multiplayer ? { multiplayer: true } : {}) }, client)) as WebBuildResult;
  };

  const screenshot = async (): Promise<Uint8Array | null> => {
    const ed = server.editors()[0];
    if (!ed) return null;
    const shot = (await server.request(ed, 'ui.screenshot', { maxSize: 1280 }, 8000)) as { dataUrl?: string };
    const m = /^data:image\/(?:png|jpeg);base64,(.+)$/.exec(shot?.dataUrl ?? '');
    return m ? new Uint8Array(Buffer.from(m[1]!, 'base64')) : null;
  };

  return {
    'project.share': async (params, client) => {
      const target = str(params.target) as ShareTarget | undefined;
      if (!target || !SHARE_TARGETS.includes(target)) throw new CoreError('VALIDATION_FAILED', 'target 必须是 ' + SHARE_TARGETS.join(' / '));
      await p.flush();
      const sp: ShareParams = {
        target,
        title: str(params.title), description: str(params.description), publicUrl: str(params.publicUrl), multiplayerUrl: str(params.multiplayerUrl),
        cover: str(params.cover), appId: str(params.appId), appName: str(params.appName), slogan: str(params.slogan), version: str(params.version),
        xhsMode: params.xhsMode === 'game' ? 'game' : params.xhsMode === 'card' ? 'card' : undefined,
      };
      const job = server.jobs.start('project_share', '分享：' + target, async (ctx) => runShare({
        project: p,
        playerDir: path.join(server.opts.uiDir, 'player'),
        build: (o) => callBuild(o, client),
        screenshot,
        progress: (pct, msg) => { ctx.check(); ctx.progress(pct, msg); },
      }, sp), { key: 'share' });
      const wait = Math.min(Math.max(Number(params.wait) || 0, 0), 120000);
      if (wait > 0) return { job: await server.jobs.wait(job.id, wait) };
      return { job };
    },

    'share.status': async () => {
      const settings = await readShareSettings(p.root);
      let last: unknown = null;
      try { last = JSON.parse(await fs.readFile(path.join(p.root, '.aige', 'last-share.json'), 'utf8')); } catch { /* 还没有分享过 */ }
      return { settings, last, targets: SHARE_TARGETS, local: local ? { url: local.url, dir: local.dir, lan: local.lan } : null, lanAddress: lanAddress() };
    },

    'share.serve': async (params) => {
      const which = str(params.dir) ?? 'build/share/web';
      const dir = path.resolve(p.root, which);
      if (!dir.startsWith(path.join(p.root, 'build') + path.sep)) throw new CoreError('VALIDATION_FAILED', '只能试玩项目 build/ 下的目录：' + which);
      if (!(await fs.stat(path.join(dir, 'index.html')).then(() => true, () => false))) throw new CoreError('NOT_FOUND', '还没有构建：' + which + '/index.html 不存在', [], ['先 project_share(target="web")']);
      const lan = params.lan === true;
      if (local && (local.dir !== dir || local.lan !== lan)) await stopLocal();
      if (!local) {
        const ip = lan ? lanAddress() : null;
        if (lan && !ip) throw new CoreError('VALIDATION_FAILED', '无法获取局域网地址，请检查网络连接和网卡访问权限');
        const srv = await serveStatic(dir, 0, lan ? '0.0.0.0' : '127.0.0.1');
        local = { server: srv, dir, lan, url: lan ? 'http://' + ip + ':' + srv.port + '/' : srv.url };
      }
      return { url: local.url, dir: local.dir, lan: local.lan, qr: dataUrl(qrPng(local.url, 6)) };
    },

    'share.stopServe': async () => { const had = !!local; await stopLocal(); return { stopped: had }; },

    'share.qr': async (params) => {
      const url = str(params.url);
      if (!url) throw new CoreError('VALIDATION_FAILED', '缺少 url');
      return { url, qr: dataUrl(qrPng(url, Number(params.scale) || 6)) };
    },
  };
}