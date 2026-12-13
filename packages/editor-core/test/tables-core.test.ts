import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createProject, startCore, type CoreServer } from '@aige/editor-core';

const TEMPLATE = path.resolve(__dirname, '../../../templates/blank-3d');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class RpcClient {
  private seq = 0;
  private pending = new Map<number, (m: { result?: unknown; error?: { message: string; data?: { code: string; details?: unknown[] } } }) => void>();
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
      this.pending.set(id, (m) => (m.error ? reject(Object.assign(new Error(m.error.message), { code: m.error.data?.code, details: m.error.data?.details })) : resolve(m.result as T)));
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }
}

let dir: string;
let core: CoreServer;
let ai: RpcClient;
const code = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return (e as { code: string }).code; } };

beforeAll(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-tables-'));
  dir = await createProject({ templateDir: TEMPLATE, dest: path.join(tmp, 'demo'), name: 'demo' });
  await fs.mkdir(path.join(dir, 'tables'), { recursive: true });
  await fs.writeFile(path.join(dir, 'tables/items.schema.json'), JSON.stringify({ format: 'aige.table-schema/1', properties: { id: { type: 'string' }, price: { type: 'integer', minimum: 0, default: 1 } }, required: ['price'] }));
  await fs.writeFile(path.join(dir, 'tables/units.schema.json'), JSON.stringify({ properties: { id: { type: 'string' }, hp: { type: 'number', minimum: 1 }, drop: { type: 'rowRef', table: 'items', nullable: true } }, required: ['hp'] }));
  core = await startCore({ projectDir: dir, uiDir: path.join(tmp, 'ui'), writeSessionFile: false });
  ai = await RpcClient.connect(core.port, core.token, 'mcp');
});

afterAll(async () => {
  ai?.ws.close();
  await core?.stop();
});

describe('配表（Core）', () => {
  it('空操作或误用 rows 时给出修正提示，不报告写入成功', async () => {
    for (const patch of [{ rows: [{ id: 'x' }] }, { upsert: [], unset: [], delete: [] }]) {
      await expect(ai.call('table.write', { table: 'items', ...patch })).rejects.toMatchObject({
        code: 'VALIDATION_FAILED', message: expect.stringContaining('upsert'),
      });
    }
  });

  it('table_write：校验、稳定写盘、撤销', async () => {
    const r = await ai.call('table.write', { table: 'items', upsert: [{ id: 'potion', price: 5 }, { id: 'apple' }] });
    expect(r.created).toEqual(['potion', 'apple']);
    expect(await fs.readFile(path.join(dir, 'tables/items.table.json'), 'utf8')).toBe('[\n{"id":"apple","price":1},\n{"id":"potion","price":5}\n]\n');
    await ai.call('table.write', { table: 'units', upsert: [{ id: 'u1', hp: 10, drop: 'potion' }] });
    // 新引入的悬空引用被拦截
    expect(await code(ai.call('table.write', { table: 'units', upsert: [{ id: 'u2', hp: 5, drop: 'sword' }] }))).toBe('VALIDATION_FAILED');
    expect(await code(ai.call('table.write', { table: 'units', upsert: [{ id: 'u2', hp: 0 }] }))).toBe('VALIDATION_FAILED');
    // 删除被引用的行：VALIDATION_FAILED；删除未被引用的行要 confirm
    expect(await code(ai.call('table.write', { table: 'items', delete: ['potion'], confirm: true }))).toBe('VALIDATION_FAILED');
    const dry = await ai.call('table.write', { table: 'items', delete: ['apple'], dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(await code(ai.call('table.write', { table: 'items', delete: ['apple'] }))).toBe('CONFIRM_REQUIRED');
    const del = await ai.call('table.write', { table: 'items', delete: ['apple'], confirm: true });
    expect(del.deleted).toEqual(['apple']);
    await ai.call('history.undo', { txn: del.txn });
    expect((await ai.call('table.query', { table: 'items' })).total).toBe(2);
    const q = await ai.call('table.query', { table: 'units', where: { hp: { gte: 10 } } });
    expect(q.rows).toEqual([{ id: 'u1', hp: 10, drop: 'potion' }]);
    expect(q.schema.refs).toEqual(['items']);
  });

  it('外部改文件：重载、广播 tables.changed、悬空引用进问题列表和 project_validate', async () => {
    ai.events.length = 0;
    await fs.writeFile(path.join(dir, 'tables/units.table.json'), '[\n{"id":"u1","hp":10,"drop":"ghost"}\n]\n');
    let ev;
    for (let i = 0; i < 40 && !ev; i++) { await sleep(50); ev = ai.events.find((e) => e.type === 'tables.changed'); }
    expect(ev).toBeTruthy();
    const st = await ai.call('project.status');
    expect(st.problems.some((p: { file: string }) => p.file === 'tables/units.table.json')).toBe(true);
    const v = await ai.call('project.validate');
    expect(v.errors).toBeGreaterThan(0);
    expect(v.issues.some((i: { reason: string }) => i.reason.includes('悬空引用'))).toBe(true);
    expect(v.available.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining(['scenes', 'tables', 'component-rows', 'prefabs']));
    await fs.writeFile(path.join(dir, 'tables/units.table.json'), '[\n{"id":"u1","hp":10,"drop":"potion"}\n]\n');
    await sleep(400);
    expect((await ai.call('project.validate')).errors).toBe(0);
  });

  it('刚写完表结构文件就 table_write：不等文件监听，直接从磁盘加载', async () => {
    await fs.writeFile(path.join(dir, 'tables/params.schema.json'), JSON.stringify({ format: 'aige.table-schema/1', properties: { id: { type: 'string' }, speed: { type: 'number', minimum: 0 } }, required: ['speed'] }));
    const r = await ai.call('table.write', { table: 'params', upsert: [{ id: 'default', speed: 6 }] });
    expect(r.created).toEqual(['default']);
    expect(await code(ai.call('table.write', { table: 'params', upsert: [{ id: 'bad', speed: -1 }] }))).toBe('VALIDATION_FAILED');
    expect(await code(ai.call('table.write', { table: 'nothere', upsert: [{ id: 'a' }] }))).toBe('NOT_FOUND');
  });
});

describe('工作流（Core）', () => {
  it('检查清单、人工确认、推进被拦、强制推进、撤销', async () => {
    const s0 = await ai.call('workflow.status');
    expect(s0.stage).toBe('concept');
    expect(s0.checks.map((c: { id: string }) => c.id)).toEqual(['concept-doc', 'concept-confirmed']);
    expect(await code(ai.call('workflow.update', { action: 'advance' }))).toBe('VALIDATION_FAILED');
    await fs.mkdir(path.join(dir, 'design'), { recursive: true });
    await fs.writeFile(path.join(dir, 'design/concept.md'), '# 概念\n## 类型\n## 视角\n## 核心循环\n## 目标体验\n## 范围\n');
    await ai.call('workflow.update', { action: 'confirm', check: 'concept-confirmed' });
    const r = await ai.call('workflow.update', { action: 'advance' });
    expect(r.status.stage).toBe('core-gameplay');
    const wf = JSON.parse(await fs.readFile(path.join(dir, 'design/workflow.json'), 'utf8'));
    expect(wf.stages.concept.status).toBe('done');
    expect(wf.log.at(-1).action).toBe('advance');
    expect(await code(ai.call('workflow.update', { action: 'skip' }))).toBe('VALIDATION_FAILED');
    await ai.call('workflow.update', { action: 'configure', features: ['tables'], reason: '校验配表' });
    const sk = await ai.call('workflow.update', { action: 'skip', reason: '先做配表' });
    expect(sk.status.stage).toBe('data');
    expect(sk.status.checks.find((c: { id: string }) => c.id === 'tables-exist').status).toBe('pass');
    await ai.call('history.undo', { txn: sk.txn });
    expect((await ai.call('workflow.status')).stage).toBe('core-gameplay');
    const st = await ai.call('project.status');
    expect(st.workflow.stage).toBe('core-gameplay');
  });
});

describe('场景管理与预制体（Core）', () => {
  it('新建、复制、重命名、删除（confirm）、切换、撤销', async () => {
    const c = await ai.call('scene.manage', { action: 'create', path: 'level2' });
    expect(c.scene).toBe('scenes/level2.scene.json');
    expect(c.activeScene).toBe('scenes/level2.scene.json');
    const d = await ai.call('scene.manage', { action: 'duplicate', from: 'level2', to: 'level3' });
    expect(d.entities).toBe(3);
    const rn = await ai.call('scene.manage', { action: 'rename', from: 'level2', to: 'arena' });
    expect(rn.activeScene).toBe('scenes/arena.scene.json');
    expect(await code(ai.call('scene.manage', { action: 'delete', path: 'level3' }))).toBe('CONFIRM_REQUIRED');
    expect(await code(ai.call('scene.manage', { action: 'delete', path: 'main' }))).toBe('VALIDATION_FAILED');
    const del = await ai.call('scene.manage', { action: 'delete', path: 'level3', confirm: true });
    expect((await ai.call('scene.manage', { action: 'list' })).scenes).toEqual(['scenes/arena.scene.json', 'scenes/main.scene.json']);
    await ai.call('history.undo', { txn: del.txn });
    expect((await ai.call('scene.manage', { action: 'list' })).scenes).toContain('scenes/level3.scene.json');
    await ai.call('history.undo', { txn: rn.txn });
    expect((await ai.call('scene.manage', { action: 'list' })).scenes).toContain('scenes/level2.scene.json');
    await ai.call('scene.manage', { action: 'switch', path: 'main' });
  });

  it('从实体创建预制体并替换为实例；实例化 + 覆盖；预制体改动传播；rowRef 检查', async () => {
    const e = await ai.call('scene.edit', { label: '灯', ops: [
      { op: 'create', ref: 'r', name: 'Lamp', components: { Transform: { pos: [2, 0, 0] }, Primitive: { shape: 'cylinder' } } },
      { op: 'create', name: 'Bulb', parent: 'r', components: { Transform: { pos: [0, 2, 0] }, Light: { type: 'point' } } },
    ] });
    const pc = await ai.call('prefab.create', { id: e.refs.r });
    expect(pc.prefab.path).toBe('prefabs/Lamp.prefab.json');
    const raw = await ai.call('scene.query', { name: 'Lamp' });
    expect(raw.items[0].prefab).toBe(pc.prefab.id);
    const exp = await ai.call('scene.query', { nameContains: 'Bulb', expandPrefabs: true });
    expect(exp.total).toBe(1);
    expect(exp.items[0].id.startsWith(pc.instance + '~')).toBe(true);
    const inst = await ai.call('scene.edit', { label: '实例化', ops: [{ op: 'instantiate', ref: 'i', prefab: 'prefabs/Lamp.prefab.json', at: { pos: [6, 0, 0] }, overrides: [{ path: 'components.Primitive.color', value: '#ff0000' }] }] });
    const view = await ai.call('scene.get');
    const i2 = view.doc.entities.find((x: { id: string }) => x.id === inst.refs.i);
    expect(i2.components.Primitive.color).toBe('#ff0000');
    // 外部改预制体文件 → 编辑器收到实例的新展开结果
    ai.events.length = 0;
    const pf = JSON.parse(await fs.readFile(path.join(dir, pc.prefab.path), 'utf8'));
    pf.entities[1].components.Light.intensity = 7;
    await fs.writeFile(path.join(dir, pc.prefab.path), JSON.stringify(pf, null, 2));
    let ev: any;
    for (let i = 0; i < 40 && !ev; i++) { await sleep(50); ev = ai.events.find((x) => x.type === 'scene.changed' && String(x.label).startsWith('预制体更新')); }
    expect(ev).toBeTruthy();
    expect(ev.entities.filter((x: { entity: { components: { Light?: { intensity: number } } } | null }) => x.entity?.components.Light?.intensity === 7)).toHaveLength(2);
    // 撤销创建预制体：文件删除，原实体恢复
    await ai.call('history.undo', { txn: inst.txn });
    await ai.call('history.undo', { txn: pc.txn });
    expect(await fs.stat(path.join(dir, pc.prefab.path)).then(() => true, () => false)).toBe(false);
    expect((await ai.call('scene.query', { name: 'Lamp' })).items[0].prefab).toBeUndefined();
  });
});
