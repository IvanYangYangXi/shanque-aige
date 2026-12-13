// 后台退出原因、空闲退出、hello 里的启动器信息（docs/05 第 12 节）
import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createProject, readLastExit, startCore } from '@aige/editor-core';

const TEMPLATE = path.resolve(__dirname, '../../../templates/blank-3d');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function setup(idleExitSec = 0) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-lc-'));
  process.env.AIGE_USER_DIR = path.join(tmp, 'home');
  process.env.AIGE_LAUNCHER_PORT = '7333';
  const dir = await createProject({ templateDir: TEMPLATE, dest: path.join(tmp, 'p'), name: 'p' });
  const core = await startCore({ projectDir: dir, uiDir: path.join(tmp, 'ui'), idleExitSec });
  return { dir, core };
}
function connect(port: number, token: string) {
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws?role=editor&token=' + token);
  const events: any[] = [];
  let closeReason = '';
  ws.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.method === 'event') events.push(m.params); else if (m.id === 1) (ws as any).hello = m.result; });
  ws.on('close', (_c, r) => { closeReason = r.toString(); });
  return new Promise<{ ws: WebSocket; events: any[]; closeReason: () => string; hello: () => any }>((resolve, reject) => {
    ws.once('open', () => { ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: { role: 'editor' } })); resolve({ ws, events, closeReason: () => closeReason, hello: () => (ws as any).hello }); });
    ws.once('error', reject);
  });
}

describe('后台退出与启动器信息', () => {
  it('hello 带启动器地址和 token；停止时先通知页面原因，并写 last-exit.json', async () => {
    const { dir, core } = await setup();
    const c = await connect(core.port, core.token);
    await sleep(200);
    expect(c.hello().launcher).toMatchObject({ port: 7333, url: 'http://127.0.0.1:7333/' });
    expect(c.hello().launcher.token).toMatch(/^[0-9a-f]{32}$/);
    expect(c.hello().core.pid).toBe(process.pid);
    await core.stop('stopped');
    await sleep(200);
    expect(c.events.some((e) => e.type === 'core.exit' && e.reason === 'stopped')).toBe(true);
    expect(c.closeReason()).toBe('core stopped');
    expect(readLastExit(dir)?.reason).toBe('stopped');
  });
  it('有编辑器页面连着时不空闲退出；断开后按 idleExitSec 退出，原因 idle；重新启动时清掉 last-exit', async () => {
    const { dir, core } = await setup(1);
    let stopped = false;
    core.onStop = () => { stopped = true; };
    const c = await connect(core.port, core.token);
    await sleep(1600);
    expect(stopped).toBe(false);
    c.ws.close();
    await sleep(1600);
    expect(stopped).toBe(true);
    expect(readLastExit(dir)?.reason).toBe('idle');
    const again = await startCore({ projectDir: dir, uiDir: path.join(dir, 'ui') });
    expect(readLastExit(dir)).toBeNull();
    await again.stop();
  });
});
