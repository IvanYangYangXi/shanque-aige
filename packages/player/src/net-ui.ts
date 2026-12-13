// 播放器的联机外壳（docs/15 第 6 节）：读地址参数、连服务器、右上角的对局信息条（对局码、人数、邀请链接、连接状态）、
// 调试接口 window.__aigeNet（自动化测试用：状态、统计、注入输入、断线）。
import type { GameManifest, World } from '@aige/core';
import { inviteLink, NetClient, type NetStatus, type NetTransportKind } from './net-client';

export interface NetBoot { client: NetClient; attach(world: World): void }

/** Web 构建开了联机（game.json 有 multiplayer）且地址没带 offline=1 时：连服务器、加入对局 */
export async function bootNet(m: GameManifest, log: (level: 'info' | 'warn' | 'error', msg: string) => void, setStatus: (s: string) => void): Promise<NetBoot | null> {
  const q = new URLSearchParams(location.search);
  if (!m.multiplayer || q.get('offline') === '1') return null;
  const tr = q.get('transport');
  const bar = document.createElement('div');
  bar.id = 'aige-net';
  bar.style.cssText = 'position:fixed;top:8px;right:8px;z-index:20;font:12px/1.5 system-ui,sans-serif;color:#e8ecf2;background:rgba(20,24,32,.78);border-radius:8px;padding:6px 10px;max-width:300px;pointer-events:auto;user-select:none';
  document.body.appendChild(bar);
  const render = (s: NetStatus) => {
    const state = s.state === 'connected' ? '已连接' : s.state === 'reconnecting' ? '重连中…' : s.state === 'failed' ? '连接失败' : '连接中…';
    const online = s.players.filter((p) => p.connected).length;
    bar.innerHTML = '';
    const line = document.createElement('div');
    line.textContent = (s.code ? '对局 ' + s.code + ' · ' : '') + online + '/' + (m.multiplayer?.maxPlayers ?? 4) + ' 人 · ' + state + (s.transport && s.transport !== 'ws' ? '（' + (s.transport === 'sse' ? 'SSE' : '长轮询') + '）' : '');
    bar.appendChild(line);
    if (s.code) {
      const btn = document.createElement('button');
      btn.textContent = '复制邀请链接';
      btn.style.cssText = 'margin-top:4px;font:inherit;color:#111;background:#ffd166;border:0;border-radius:4px;padding:2px 8px;cursor:pointer';
      btn.onclick = () => { void navigator.clipboard?.writeText(inviteLink(location.href, s.code!)).then(() => { btn.textContent = '已复制'; setTimeout(() => (btn.textContent = '复制邀请链接'), 1500); }, () => {}); };
      bar.appendChild(btn);
    }
    if (s.message && s.state !== 'connected') { const d = document.createElement('div'); d.style.color = '#ffb4a8'; d.textContent = s.message; bar.appendChild(d); }
  };
  const client = new NetClient({
    code: q.get('join'), name: q.get('name'), settings: m.multiplayer,
    transport: tr === 'ws' || tr === 'sse' || tr === 'poll' ? (tr as NetTransportKind) : null,
    lag: Number(q.get('lag')) || 0,
    log,
    onStatus: (s) => {
      render(s);
      // 新建的对局：地址栏换成邀请链接（刷新页面会用同一个身份重连）
      if (s.code && new URLSearchParams(location.search).get('join') !== s.code) { const u = new URL(location.href); u.searchParams.set('join', s.code); history.replaceState(null, '', u.href); }
    },
  });
  // 调试 / 自动化测试接口（只读状态 + 输入注入，等价于对这个客户端用 run_input）
  let world: World | null = null;
  (window as unknown as { __aigeNet: unknown }).__aigeNet = {
    info: () => client.info(),
    /** 按住动作（axis2 传 [x, y]，button 传 true / false）；release() 恢复真实键盘 */
    hold: (action: string, value: boolean | number | [number, number]) => { world?.input.inject(action, value); },
    release: () => world?.input.endInject(),
    drop: () => client.drop(),
    leave: () => client.leave(),
    entities: (component?: string) => world ? [...world.entities.values()].filter((r) => r.alive !== false && (!component || r.components.has(component))).map((r) => ({ id: r.id, name: r.name, components: JSON.parse(JSON.stringify(Object.fromEntries(r.components))) })) : [],
  };
  setStatus('连接联机服务器…');
  try { await client.connect(); } catch (e) {
    // 满员、对局码不对、服务器连不上：停在提示上（刷新页面重试），不启动游戏
    const msg = (e as Error).message ?? String(e);
    log('warn', '无法加入对局：' + msg);
    setStatus('无法加入对局：' + msg + '（刷新页面重试）');
    await new Promise(() => {});
  }
  log('info', '已加入对局 ' + client.code + '（' + client.you + '，通道 ' + client.transport?.kind + '）');
  client.prepare();
  // 关页面按掉线处理（保留角色 reconnectSeconds 秒，刷新页面会用同一身份回来）；离开对局用 __aigeNet.leave()
  return { client, attach: (w) => { world = w; client.attach(w); } };
}
