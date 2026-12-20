// 产品化：独立运行的调试桥协议、Web 构建（资产裁剪、处理过的产物、脚本 bundle）、问题报告、错误日志、zip。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { buildWeb, createProject, createZip, ErrorLog, exportReport, getScriptBundle, ProjectService, readRecentErrors, readZip, startCore, type CoreServer } from '@aige/editor-core';

const TEMPLATE = path.resolve(__dirname, '../../../templates/blank-3d');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Peer {
  private seq = 0;
  private pending = new Map<number, (m: any) => void>();
  handlers = new Map<string, (p: any) => unknown>();
  constructor(readonly ws: WebSocket) {
    ws.on('message', async (d) => {
      const m = JSON.parse(d.toString());
      if (m.method && m.id !== undefined) {
        const fn = this.handlers.get(m.method);
        ws.send(JSON.stringify(fn ? { jsonrpc: '2.0', id: m.id, result: await fn(m.params) } : { jsonrpc: '2.0', id: m.id, error: { code: -1, message: 'no ' + m.method } }));
      } else if (m.id !== undefined && this.pending.has(m.id)) { this.pending.get(m.id)!(m); this.pending.delete(m.id); }
    });
  }
  static async connect(port: number, token: string, role: string) {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws?role=' + role + '&token=' + token);
    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    return new Peer(ws);
  }
  call<T = any>(method: string, params: unknown = {}): Promise<T> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (m) => (m.error ? reject(Object.assign(new Error(m.error.message), { code: m.error.data?.code })) : resolve(m.result as T)));
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }
  notify(method: string, params: unknown) { this.ws.send(JSON.stringify({ jsonrpc: '2.0', method, params })); }
}

let tmp: string;
const savedEnv = { log: process.env.AIGE_LOG_DIR, user: process.env.AIGE_USER_DIR };
beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-product-'));
  process.env.AIGE_LOG_DIR = path.join(tmp, 'logs');
  process.env.AIGE_USER_DIR = path.join(tmp, 'user');
});
afterAll(() => {
  if (savedEnv.log === undefined) delete process.env.AIGE_LOG_DIR; else process.env.AIGE_LOG_DIR = savedEnv.log;
  if (savedEnv.user === undefined) delete process.env.AIGE_USER_DIR; else process.env.AIGE_USER_DIR = savedEnv.user;
});

describe('zip', () => {
  it('写出的 zip 能读回（中文文件名、压缩和不压缩）', () => {
    const z = createZip([{ name: '日志/a.txt', data: 'x'.repeat(5000) }, { name: 'b.bin', data: Buffer.from([1, 2, 3]) }]);
    const back = readZip(z);
    expect(back.map((e) => e.name)).toEqual(['日志/a.txt', 'b.bin']);
    expect(back[0]!.data.toString()).toBe('x'.repeat(5000));
    expect([...back[1]!.data]).toEqual([1, 2, 3]);
    expect(z.length).toBeLessThan(5000);
  });
});

describe('错误日志', () => {
  it('同一条消息 10 秒内只记一次；按项目过滤读取', async () => {
    const log = new ErrorLog(path.join(tmp, 'p1'));
    log.append('error', 'runtime', 'boom-1');
    log.append('error', 'runtime', 'boom-1');
    new ErrorLog(path.join(tmp, 'p2')).append('error', 'editor', 'other-project');
    const files = await readRecentErrors(1, path.join(tmp, 'p1'));
    const msgs = files.flatMap((f) => f.entries.map((e) => e.msg));
    expect(msgs.filter((m) => m === 'boom-1').length).toBe(1);
    expect(msgs).not.toContain('other-project');
  });
});

describe('Web 构建', () => {
  let dir: string;
  let p: ProjectService;
  let playerDir: string;
  const guids: Record<string, string> = {};

  beforeAll(async () => {
    dir = await createProject({ templateDir: TEMPLATE, dest: path.join(tmp, 'web'), name: 'web' });
    await fs.mkdir(path.join(dir, 'assets/textures'), { recursive: true });
    await fs.writeFile(path.join(dir, 'assets/textures/used.png'), 'png-used');
    await fs.writeFile(path.join(dir, 'assets/textures/unused.png'), 'png-unused');
    await fs.mkdir(path.join(dir, 'assets/models/robot'), { recursive: true });
    await fs.writeFile(path.join(dir, 'assets/models/robot/robot.gltf'), '{}');
    await fs.writeFile(path.join(dir, 'assets/models/robot/robot.bin'), 'bin');
    p = await ProjectService.open(dir);
    for (const a of p.assets.index.values()) guids[a.name] = a.guid;
    // 材质引用 used.png；场景引用材质和模型
    await fs.mkdir(path.join(dir, 'materials'), { recursive: true });
    await fs.writeFile(path.join(dir, 'materials/M.material.json'), JSON.stringify({ format: 'aige.material/1', textures: { baseColor: guids['used.png'] } }));
    await p.assets.scan();
    for (const a of p.assets.index.values()) guids[a.name] = a.guid;
    const scene = JSON.parse(await fs.readFile(path.join(dir, 'scenes/main.scene.json'), 'utf8'));
    scene.entities.push({ id: 'e_0000000000000000000000000X', name: 'Box', parent: null, components: { Transform: { pos: [0, 1, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, Primitive: { shape: 'box', material: guids['M.material.json'] } } });
    scene.entities.push({ id: 'e_0000000000000000000000000Y', name: 'Robot', parent: null, components: { Transform: { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, Model: { asset: guids['robot.gltf'] } } });
    await fs.writeFile(path.join(dir, 'scenes/main.scene.json'), JSON.stringify(scene, null, 2));
    playerDir = path.join(tmp, 'player');
    await fs.mkdir(playerDir, { recursive: true });
    await fs.writeFile(path.join(playerDir, 'index.html'), '<html data-aige-player="template"><title>山雀 · AIGE</title>');
    await fs.writeFile(path.join(playerDir, 'player.js'), '// player');
  });
  afterAll(async () => { await p?.close(); });

  it('只带用到的资产，gltf 带上同目录的外部文件，生成 game.json 和 index.html', async () => {
    const r = await buildWeb(p, { playerDir });
    const out = r.outDir;
    const game = JSON.parse(await fs.readFile(path.join(out, 'game.json'), 'utf8'));
    expect(game.format).toBe('aige.game/1');
    expect(game.assets.map((a: { path: string }) => a.path).sort()).toEqual(['assets/models/robot/robot.gltf', 'assets/textures/used.png', 'materials/M.material.json']);
    expect(r.assets.excluded).toBe(1);
    await expect(fs.stat(path.join(out, 'project/assets/models/robot/robot.bin'))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(out, 'project/assets/textures/unused.png'))).rejects.toThrow();
    await expect(fs.stat(path.join(out, 'project/scenes/main.scene.json'))).resolves.toBeTruthy();
    expect(await fs.readFile(path.join(out, 'index.html'), 'utf8')).toContain('<title>web</title>');
    expect(await fs.readFile(path.join(out, 'index.html'), 'utf8')).toContain('data-aige-player="game"');
    expect(r.scripts).toBeNull();
    expect(r.warnings).toEqual([]);
  });

  it('优先使用 .aige/cache 里处理过的产物；源文件改过（版本不一致）就不用', async () => {
    const used = p.assets.index.get(guids['used.png']!)!;
    await fs.mkdir(path.join(dir, '.aige/cache'), { recursive: true });
    await fs.writeFile(path.join(dir, '.aige/cache/used.ktx2'), 'ktx2');
    await fs.writeFile(path.join(dir, '.aige/cache/manifest.json'), JSON.stringify({ items: { [used.guid]: { path: '.aige/cache/used.ktx2', sourceVersion: used.version } } }));
    let r = await buildWeb(p, { playerDir });
    let game = JSON.parse(await fs.readFile(path.join(r.outDir, 'game.json'), 'utf8'));
    expect(game.assets.find((a: { guid: string }) => a.guid === used.guid).path).toBe('.aige/cache/used.ktx2');
    expect(r.assets.processed).toBe(1);
    await fs.writeFile(path.join(dir, '.aige/cache/manifest.json'), JSON.stringify({ items: { [used.guid]: { path: '.aige/cache/used.ktx2', sourceVersion: 'old' } } }));
    r = await buildWeb(p, { playerDir });
    game = JSON.parse(await fs.readFile(path.join(r.outDir, 'game.json'), 'utf8'));
    expect(game.assets.find((a: { guid: string }) => a.guid === used.guid).path).toBe('assets/textures/used.png');
  });

  it('脚本：有 bundle 就打包；有脚本没有 bundle 时警告并跳过', async () => {
    await fs.mkdir(path.join(dir, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(dir, 'scripts/a.ts'), 'export {}');
    let r = await buildWeb(p, { playerDir });
    expect(r.scripts).toBeNull();
    expect(r.warnings.join()).toContain('脚本构建产物');
    await fs.mkdir(path.join(dir, '.aige/scripts'), { recursive: true });
    await fs.writeFile(path.join(dir, '.aige/scripts/build-2.js'), '/*2*/');
    await fs.writeFile(path.join(dir, '.aige/scripts/build-3.js'), '/*3*/');
    expect((await getScriptBundle(dir))?.buildId).toBe(3);
    r = await buildWeb(p, { playerDir });
    expect(r.scripts).toEqual({ buildId: 3 });
    expect(await fs.readFile(path.join(r.outDir, 'scripts/game-3.js'), 'utf8')).toBe('/*3*/');
  });

  it('输出目录必须在项目 build/ 下', async () => {
    await expect(buildWeb(p, { playerDir, outDir: '../elsewhere' })).rejects.toThrow('build/');
  });

  it('问题报告：日志、环境、项目摘要，不含资产文件', async () => {
    const r = await exportReport({ project: p, note: '测试' });
    const names = readZip(await fs.readFile(r.path)).map((e) => e.name);
    expect(names).toContain('env.json');
    expect(names).toContain('project/summary.json');
    expect(names.some((n) => /\.(png|gltf|bin|material\.json)$/.test(n))).toBe(false);
    expect(r.path.startsWith(path.join(dir, 'build', 'reports'))).toBe(true);
  });
});

describe('独立运行（调试桥协议）', () => {
  let core: CoreServer;
  let mcp: Peer;
  beforeAll(async () => {
    const dir = await createProject({ templateDir: TEMPLATE, dest: path.join(tmp, 'run'), name: 'run' });
    core = await startCore({ projectDir: dir, uiDir: path.join(tmp, 'ui') });
    mcp = await Peer.connect(core.port, core.token, 'mcp');
    await mcp.call('hello', { role: 'mcp' });
  });
  afterAll(async () => { mcp?.ws.close(); await core?.stop(); });

  it('mode=browser 返回播放器地址；播放器连上后 run_observe 的截图和状态走播放器；run_stop 下发停止', async () => {
    const r = await mcp.call('run.start', { mode: 'browser' });
    expect(r.waiting).toBe(true);
    expect(r.url).toContain('/editor/player/index.html?token=' + core.token);
    const run = new URL(r.url).searchParams.get('run');
    const player = await Peer.connect(core.port, core.token, 'runtime');
    let stopped = false;
    player.handlers.set('ui.screenshot', () => ({ dataUrl: 'data:image/png;base64,iVBORw0KGgo=', width: 1, height: 1, view: 'game' }));
    player.handlers.set('ui.state', () => ({ mode: 'play', frame: 7, entities: [] }));
    player.handlers.set('ui.run', (p: { action: string }) => { if (p.action === 'stop') stopped = true; return { running: false }; });
    await player.call('hello', { role: 'runtime', run });
    const boot = await player.call('player.boot', { run });
    expect(boot.manifest.format).toBe('aige.game/1');
    expect(boot.doc.entities.length).toBeGreaterThan(0);
    player.notify('runtime.status', { running: true, scene: boot.scene, run });
    player.notify('runtime.log', { level: 'error', msg: 'player-error-x', source: 'runtime' });
    await sleep(100);
    const st = await mcp.call('project.status');
    expect(st.running.mode).toBe('browser');
    const obs = await mcp.call('run.observe', { screenshot: true, state: {} });
    expect(obs.mode).toBe('browser');
    expect(obs.screenshot.view).toBe('game');
    expect(obs.state.frame).toBe(7);
    expect(obs.logs.some((l: { msg: string }) => l.msg === 'player-error-x')).toBe(true);
    const stop = await mcp.call('run.stop');
    expect(stop.mode).toBe('browser');
    expect(stopped).toBe(true);
    expect((await mcp.call('project.status')).running).toBeNull();
    const logs = await readRecentErrors(1);
    expect(logs.flatMap((f) => f.entries).some((e) => e.msg === 'player-error-x')).toBe(true);
    player.ws.close();
  });

  it('mode 不合法时报 VALIDATION_FAILED', async () => {
    await expect(mcp.call('run.start', { mode: 'tv' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('预制体实例：发布产物和 player.boot 都拿到展开后的场景', () => {
  const PF = 'a_00000000000000000000000001';
  const INST = 'e_0000000000000000000000000P';
  let dir: string, p: ProjectService, playerDir: string;

  const prefabDoc = () => ({
    format: 'aige.prefab/1', id: PF, name: 'RoomChunk',
    entities: [
      { id: 'e_root', name: 'Floor', parent: null, components: { Transform: { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, Primitive: { shape: 'box', size: [4, 0.2, 4] } } },
      { id: 'e_child', name: 'Pillar', parent: 'e_root', components: { Transform: { pos: [1, 1, 1], rot: [0, 0, 0], scale: [1, 1, 1] }, Primitive: { shape: 'cylinder' } } },
    ],
  });

  const makeProject = async (name: string, withPrefab: boolean) => {
    const root = await createProject({ templateDir: TEMPLATE, dest: path.join(tmp, name), name });
    if (withPrefab) {
      await fs.mkdir(path.join(root, 'prefabs'), { recursive: true });
      await fs.writeFile(path.join(root, 'prefabs/RoomChunk.prefab.json'), JSON.stringify(prefabDoc(), null, 2));
    }
    const scene = JSON.parse(await fs.readFile(path.join(root, 'scenes/main.scene.json'), 'utf8'));
    scene.entities.push({ id: INST, name: 'RoomChunk_Instance', parent: null, prefab: PF,
      components: { Transform: { pos: [10, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] } } });
    await fs.writeFile(path.join(root, 'scenes/main.scene.json'), JSON.stringify(scene, null, 2));
    return root;
  };

  beforeAll(async () => {
    dir = await makeProject('prefab-web', true);
    p = await ProjectService.open(dir);
    playerDir = path.join(tmp, 'player-prefab');
    await fs.mkdir(playerDir, { recursive: true });
    await fs.writeFile(path.join(playerDir, 'index.html'), '<html data-aige-player="template"><title>山雀 · AIGE</title>');
    await fs.writeFile(path.join(playerDir, 'player.js'), '// player');
  });
  afterAll(async () => { await p?.close(); });

  it('Web 构建写出的场景没有 prefab 字段，且带展开出的子实体', async () => {
    const r = await buildWeb(p, { playerDir });
    const text = await fs.readFile(path.join(r.outDir, 'project/scenes/main.scene.json'), 'utf8');
    const doc = JSON.parse(text);
    expect(text).not.toContain('"prefab"');
    expect(r.warnings.some((w) => w.includes(PF))).toBe(false);
    expect(doc.entities.some((e: { id: string }) => e.id === INST + '~e_child')).toBe(true);
    expect(doc.entities.find((e: { id: string }) => e.id === INST)?.components.Primitive.shape).toBe('box');
    // 展开后的文本参与 GUID 收集，发布产物的 game.json 仍能正常生成
    expect(JSON.parse(await fs.readFile(path.join(r.outDir, 'game.json'), 'utf8')).scenes).toContain('scenes/main.scene.json');
  });

  it('player.boot 返回展开后的场景（播放器自己不处理 prefab）', async () => {
    const core = await startCore({ projectDir: dir, uiDir: path.join(tmp, 'ui-prefab') });
    const peer = await Peer.connect(core.port, core.token, 'mcp');
    try {
      const boot = await peer.call('player.boot');
      expect(boot.doc.entities.some((e: { id: string }) => e.id === INST + '~e_child')).toBe(true);
      expect(boot.doc.entities.every((e: { prefab?: string }) => !e.prefab)).toBe(true);
    } finally { peer.ws.close(); await core.stop(); }
  });

  it('预制体没解析开时报错，而不是静默发布黑屏包', async () => {
    const bad = await makeProject('prefab-missing', false);
    const q = await ProjectService.open(bad);
    try {
      await expect(buildWeb(q, { playerDir })).rejects.toThrow('没能完整展开');
    } finally { await q.close(); }
  });
});

it('Web UI 模板只发布清单引用的资源，保留播放器标记，缺文件时停止构建', async () => {
  const dir = await createProject({ templateDir: TEMPLATE, dest: path.join(tmp, 'views'), name: 'views' });
  const view = path.join(dir, 'ui/views/shop');
  const playerDir = path.join(tmp, 'template-player');
  await fs.mkdir(view, { recursive: true });
  await fs.mkdir(playerDir);
  await fs.writeFile(path.join(playerDir, 'index.html'), '<html data-aige-player="template"><head></head></html>');
  await fs.writeFile(path.join(playerDir, 'player.js'), '');
  await fs.writeFile(path.join(dir, 'ui/shop.ui.json'), JSON.stringify({
    format: 'aige.ui/1', name: 'shop', vars: { viewTemplate: 'shop', viewRoot: true, viewHideFullscreen: true }, widgets: [],
  }));
  await fs.writeFile(path.join(view, 'view.json'), JSON.stringify({ scripts: ['shop.js'] }));
  await fs.writeFile(path.join(view, 'draft.js'), 'unpublished');
  const project = await ProjectService.open(dir);
  try {
    await expect(buildWeb(project, { playerDir })).rejects.toThrow(/shop.js/);
    await fs.writeFile(path.join(view, 'shop.js'), 'ready()');
    const { outDir } = await buildWeb(project, { playerDir });
    expect((await fs.readdir(path.join(outDir, 'project/ui/views/shop'))).sort()).toEqual(['shop.js', 'view.json']);
    const html = await fs.readFile(path.join(outDir, 'index.html'), 'utf8');
    expect(html).toContain('data-aige-player="game"');
    const game = JSON.parse(await fs.readFile(path.join(outDir, 'game.json'), 'utf8'));
    expect(game.ui[0].vars.viewHideFullscreen).toBe(true);
  } finally { await project.close(); }
});
