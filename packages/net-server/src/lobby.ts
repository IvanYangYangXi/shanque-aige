// 对局表（docs/15 第 3 节）：对局码、创建 / 加入 / 重连、满员、空对局回收。
import type { ClientMsg, NetSettings } from '@aige/core';
import type { GameSpec } from './game';
import type { LogFn } from './host';
import { Match, type Conn } from './match';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_RE = /^[A-Z0-9]{4,8}$/;

export function newCode(taken: (c: string) => boolean, rnd: () => number = Math.random): string {
  for (let n = 0; n < 1000; n++) {
    const c = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(rnd() * CODE_CHARS.length)]).join('');
    if (!taken(c)) return c;
  }
  throw new Error('对局码用完了');
}

export type HelloResult = { ok: true; match: Match; playerId: string } | { ok: false; code: 'FULL' | 'BAD_CODE' | 'BAD_PROTOCOL' | 'TOO_MANY'; message: string };

export interface LobbyOptions { now?: () => number; log?: LogFn; maxMatches?: number; overrides?: NetSettings }

export class Lobby {
  readonly matches = new Map<string, Match>();
  private now: () => number;
  private log: LogFn;
  private creating = new Map<string, Promise<Match>>();

  constructor(readonly game: GameSpec, private o: LobbyOptions = {}) {
    this.now = o.now ?? (() => Date.now());
    this.log = o.log ?? (() => {});
  }

  private async open(code: string): Promise<Match> {
    const m = this.matches.get(code);
    if (m) return m;
    let p = this.creating.get(code);
    if (!p) {
      p = Match.create(code, this.game, { now: this.now, log: this.log }).then((x) => { this.matches.set(code, x); this.creating.delete(code); this.log('info', '对局 ' + code + ' 已创建'); return x; });
      this.creating.set(code, p);
    }
    return p;
  }

  /** 处理客户端的 hello：没有对局码时新建；有码但对局不存在时用这个码新建（服务器重启后旧邀请链接还能用）；带 token 时尝试重连 */
  async hello(conn: Conn, msg: Extract<ClientMsg, { t: 'hello' }>): Promise<HelloResult> {
    let code = msg.code ? String(msg.code).toUpperCase() : '';
    if (code && !CODE_RE.test(code)) return { ok: false, code: 'BAD_CODE', message: '对局码格式不对：' + code };
    if (!code || !this.matches.has(code)) {
      if (this.matches.size + this.creating.size >= (this.o.maxMatches ?? 200)) return { ok: false, code: 'TOO_MANY', message: '服务器上的对局太多了，请稍后再试' };
      if (!code) code = newCode((c) => this.matches.has(c) || this.creating.has(c));
    }
    const m = await this.open(code);
    if (msg.token) { const s = m.rejoin(conn, msg.token); if (s) return { ok: true, match: m, playerId: s.id }; }
    const s = m.join(conn, msg.name);
    if (!s) return { ok: false, code: 'FULL', message: '对局已满（最多 ' + m.settings.maxPlayers + ' 人）' };
    return { ok: true, match: m, playerId: s.id };
  }

  /** 推进全部对局，回收空对局 */
  tick(now = this.now()): void {
    for (const [code, m] of [...this.matches]) {
      m.tick(now);
      if (m.idle(now)) { m.dispose(); this.matches.delete(code); this.log('info', '对局 ' + code + ' 没有玩家，已回收'); }
    }
  }

  dispose(): void { for (const m of this.matches.values()) m.dispose(); this.matches.clear(); }
}
