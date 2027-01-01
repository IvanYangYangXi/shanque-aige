import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createProject, readSession, startCore, type CoreServer } from '@aige/editor-core';
import { parseScene, serializeScene } from '@aige/core';

const TEMPLATE = path.resolve(__dirname, '../../../templates/blank-3d');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class RpcClient {
  private seq = 0;
  private pending = new Map<number, (m: { result?: unknown; error?: { message: string; data?: { code: string } } }) => void>();
  events: { type: string; [k: string]: unknown }[] = [];
  constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.method === 'event') this.events.push(m.params);
      else if (m.id !== undefined && this.pending.has(m.id)) { this.pending.get(m.id)!(m); this.pending.delete(m.id); }
    });
  }
  static async connect(port: number, token: string, role: string) {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws?role=' + role + '&token=' + token);
    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    return new RpcClient(ws);
  }
  call<T = any>(method: string, params: unknown = {}): Promise<T> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (m) => (m.error ? reject(Object.assign(new Error(m.error.message), { code: m.error.data?.code })) : resolve(m.result as T)));
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }
}

let dir: string;
let core: CoreServer;
let ai: RpcClient;
const scenePath = () => path.join(dir, 'scenes/main.scene.json');

beforeAll(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-test-'));
  dir = await createProject({ templateDir: TEMPLATE, dest: path.join(tmp, 'demo'), name: 'demo' });
  core = await startCore({ projectDir: dir, uiDir: path.join(tmp, 'ui') });
  ai = await RpcClient.connect(core.port, core.token, 'mcp');
});

afterAll(async () => {
  ai?.ws.close();
  await core?.stop();
});

describe('Core', () => {
  it('建项目：重写名字和 ID，生成 .gitignore 和 session.json', async () => {
    const pj = JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8'));
    expect(pj.name).toBe('demo');
    const doc = parseScene(await fs.readFile(scenePath(), 'utf8'));
    expect(doc.entities[0]!.id).not.toBe('e_00000000000000000000000001');
    expect(await fs.readFile(path.join(dir, '.gitignore'), 'utf8')).toContain('.aige/');
    const s = await readSession(dir);
    expect(s?.port).toBe(core.port);
  });

  it('拒绝无 token 的请求', async () => {
    const r = await fetch('http://127.0.0.1:' + core.port + '/api/health');
    expect(r.status).toBe(401);
  });

  it('AI 摆放 10 个物体 → 写盘 → 撤销', async () => {
    const ops = Array.from({ length: 10 }, (_, i) => ({ op: 'create', name: 'Box' + i, components: { Transform: { pos: [i * 2 - 9, 0.5, 0] }, Primitive: { color: '#4488ff' } } }));
    const r = await ai.call('scene.edit', { label: '摆放 10 个方块', ops });
    expect(r.txn).toMatch(/^t_/);
    expect(r.changed.length).toBe(10);
    const hist = await ai.call('history.list');
    expect(hist.items.at(-1).label).toBe('AI：摆放 10 个方块');
    await sleep(500);
    let doc = parseScene(await fs.readFile(scenePath(), 'utf8'));
    expect(doc.entities.filter((e) => e.name.startsWith('Box')).length).toBe(10);
    const ev = ai.events.find((e) => e.type === 'scene.changed');
    expect((ev as any).entities.length).toBe(10);

    await ai.call('history.undo', { txn: r.txn });
    await sleep(500);
    doc = parseScene(await fs.readFile(scenePath(), 'utf8'));
    expect(doc.entities.filter((e) => e.name.startsWith('Box')).length).toBe(0);
    await ai.call('history.redo');
  });

  it('校验失败返回 VALIDATION_FAILED 和路径', async () => {
    await expect(ai.call('scene.edit', { ops: [{ op: 'create', components: { Primitive: { shape: 'torus' } } }] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('外部改文件 → 自动重载并记为外部修改事务', async () => {
    await sleep(500);
    const doc = parseScene(await fs.readFile(scenePath(), 'utf8'));
    doc.entities.find((e) => e.name === 'Box0')!.name = 'RenamedOutside';
    ai.events = [];
    await fs.writeFile(scenePath(), serializeScene(doc));
    for (let i = 0; i < 40 && !ai.events.some((e) => e.type === 'scene.changed'); i++) await sleep(50);
    const q = await ai.call('scene.query', { name: 'RenamedOutside', fields: ['name'] });
    expect(q.total).toBe(1);
    const hist = await ai.call('history.list');
    expect(hist.items.at(-1).source).toBe('external');
  });

  it('有未写盘改动时外部修改 → 冲突，写操作返回 CONFLICT', async () => {
    const q = await ai.call('scene.query', { name: 'Box1', fields: ['name'] });
    await ai.call('scene.edit', { ops: [{ op: 'update', id: q.items[0].id, name: 'InMemory' }] });
    const doc = parseScene(await fs.readFile(scenePath(), 'utf8'));
    doc.entities.find((e) => e.name === 'Box2')!.name = 'OnDisk';
    await fs.writeFile(scenePath(), serializeScene(doc));
    for (let i = 0; i < 40 && !ai.events.some((e) => e.type === 'problem'); i++) await sleep(25);
    const st = await ai.call('project.status');
    expect(st.problems.some((p: any) => p.kind === 'conflict')).toBe(true);
    await expect(ai.call('scene.edit', { ops: [{ op: 'create' }] })).rejects.toMatchObject({ code: 'CONFLICT' });
    await ai.call('project.resolveConflict', { keep: 'disk' });
    const q2 = await ai.call('scene.query', { name: 'OnDisk' });
    expect(q2.total).toBe(1);
  });

  it('Core 重启后沿用同一个端口和 token（旧的编辑器地址仍然可用）', async () => {
    const { port, token, url } = core;
    ai.ws.close();
    await core.stop();
    core = await startCore({ projectDir: dir, uiDir: path.join(dir, 'no-ui') });
    expect(core.port).toBe(port);
    expect(core.token).toBe(token);
    expect(core.url).toBe(url);
    ai = await RpcClient.connect(core.port, core.token, 'mcp');
    const q = await ai.call('scene.query', { name: 'OnDisk' });
    expect(q.total).toBe(1);
  });

  it('没有编辑器页面时运行和截图返回 EDITOR_UNAVAILABLE', async () => {
    await expect(ai.call('run.observe', { screenshot: true })).rejects.toMatchObject({ code: 'EDITOR_UNAVAILABLE' });
  });

  it('运行和截图转发给编辑器页面', async () => {
    const ed = await RpcClient.connect(core.port, core.token, 'editor');
    ed.ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.method === 'ui.screenshot') ed.ws.send(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { dataUrl: 'data:image/png;base64,iVBORw0KGgo=', width: 1, height: 1, view: 'game' } }));
      if (m.method === 'ui.run') ed.ws.send(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { ok: true } }));
    });
    await ed.call('hello', { role: 'editor', name: 'test-editor', activeAt: Date.now(), visible: true });
    const r = await ai.call('run.start');
    expect(r.running).toBe(true);
    ed.ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'runtime.log', params: { level: 'error', msg: 'boom' } }));
    await sleep(50);
    const o = await ai.call('run.observe', { screenshot: true });
    expect(o.screenshot.path).toMatch(/^\.aige\/screenshots\/shot-.*\.png$/);
    expect(o.errors).toBe(1);
    ed.ws.close();
  });
});
describe('编辑器页面心跳与运行状态自愈', () => {
  it('只在全部页面都不可见时提示复用页面，避免重复开窗', async () => {
    const ed = await RpcClient.connect(core.port, core.token, 'editor');
    const other = await RpcClient.connect(core.port, core.token, 'editor');
    const hints = async () => (await ai.call('project.status')).hints.join(' ');
    try {
      await ed.call('hello', { role: 'editor', visible: false });
      await other.call('hello', { role: 'editor', visible: true });
      expect(await hints()).not.toContain('当前不可见');
      await other.call('editor.active', { visible: false });
      expect(await hints()).toContain('复用已有页面');
      await ed.call('editor.active', { visible: true });
      expect(await hints()).not.toContain('当前不可见');
    } finally { ed.ws.close(); other.ws.close(); }
  });

  it('editor.stats 上报 playing=false 时清掉 Core 的 running；editorPages 带 lastPongAt', async () => {
    const ed = await RpcClient.connect(core.port, core.token, 'editor');
    try {
      await ed.call('hello', { role: 'editor', activeAt: Date.now() });
      core.running = { scene: 'scenes/main.scene.json', since: new Date().toISOString() };
      await ed.call('editor.stats', { playing: false, fps: 60 });
      expect(core.running).toBeNull();
      const st = await ai.call('project.status');
      expect(st.editorPages[0].lastPongAt).toBeGreaterThan(0);
    } finally { ed.ws.close(); core.running = null; }
  });

  it('心跳两轮没回 pong 的编辑器页被剔除，重连后重新出现在 editorPages', async () => {
    const ed = await RpcClient.connect(core.port, core.token, 'editor');
    await ed.call('hello', { role: 'editor', name: 'zombie-editor' });
    const c = core.editors().find((x) => x.name === 'zombie-editor')!;
    expect(c).toBeTruthy();
    c.alive = false; // 模拟页面挂起，没回 pong
    (core as unknown as { heartbeat: () => void }).heartbeat();
    await sleep(80);
    expect(core.editors().some((x) => x.name === 'zombie-editor')).toBe(false);
    const ed2 = await RpcClient.connect(core.port, core.token, 'editor');
    try {
      await ed2.call('hello', { role: 'editor', name: 'back-editor' });
      expect(core.editors().some((x) => x.name === 'back-editor')).toBe(true);
    } finally { ed2.ws.close(); ed.ws.close(); }
  });
});

describe('编辑器 ▶ 按钮走 Core 运行入口（AIGE-08）', () => {
  it('从编辑器页面自己调 run.start/run.stop：ui.run 发回该页面且带 scripts / input，不会发给活跃度更高的旧标签页', async () => {
    const older = await RpcClient.connect(core.port, core.token, 'editor');
    const mine = await RpcClient.connect(core.port, core.token, 'editor');
    const seen: Record<string, Record<string, unknown>[]> = { older: [], mine: [] };
    const hook = (c: RpcClient, bucket: Record<string, unknown>[]) => c.ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.method === 'ui.run') {
        bucket.push(m.params ?? {});
        c.ws.send(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { ok: true } }));
      }
    });
    hook(older, seen.older!);
    hook(mine, seen.mine!);
    try {
      // older 是 visible / 最近活跃，按 editors() 排序会排第一；▶ 所在页反而是后台页
      await older.call('hello', { role: 'editor', name: 'older-tab', activeAt: Date.now(), visible: true });
      await mine.call('hello', { role: 'editor', name: 'play-button-tab', activeAt: Date.now() - 100000, visible: false });
      expect(core.editors()[0]?.name).toBe('older-tab');
      const r = await mine.call('run.start');
      expect(r.running).toBe(true);
      expect(seen.older!.length, '旧标签页不该收到 ui.run').toBe(0);
      expect(seen.mine!.length).toBe(1);
      expect(seen.mine![0]!.action).toBe('start');
      expect('scripts' in seen.mine![0]!, 'run.start 下发了 scripts（bundle）').toBe(true);
      expect('input' in seen.mine![0]!, 'run.start 下发了输入配置').toBe(true);
      expect(core.running?.scene).toBe('scenes/main.scene.json');
      const s = await mine.call('run.stop');
      expect(s.running).toBe(false);
      expect(seen.mine!.length).toBe(2);
      expect(seen.mine![1]!.action).toBe('stop');
      expect(core.running).toBeNull();
    } finally { older.ws.close(); mine.ws.close(); core.running = null; }
  });
});
