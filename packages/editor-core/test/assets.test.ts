import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProject, startCore, type CoreServer } from '@aige/editor-core';

const TEMPLATE = path.resolve(__dirname, '../../../templates/blank-3d');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8ffff3f0005fe02fea7d6a4c80000000049454e44ae426082', 'hex');

let dir: string;
let core: CoreServer;
let call: <T = any>(m: string, p?: unknown) => Promise<T>;

beforeAll(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-assets-'));
  dir = await createProject({ templateDir: TEMPLATE, dest: path.join(tmp, 'p'), name: 'p' });
  core = await startCore({ projectDir: dir, uiDir: path.join(tmp, 'ui'), writeSessionFile: false });
  // 直接用服务端方法表做 RPC（和 WS 走同一套实现）
  const methods = (core as unknown as { methods: Record<string, (p: unknown, c: unknown) => Promise<unknown>> }).methods;
  call = (m, p = {}) => methods[m]!(p, { role: 'mcp' }) as Promise<any>;
});

afterAll(async () => { await core?.stop(); });

const exists = (rel: string) => fs.access(path.join(dir, rel)).then(() => true, () => false);

describe('资产库', () => {
  it('放进 _inbox 的文件自动入库并生成 meta', async () => {
    await fs.mkdir(path.join(dir, 'assets/_inbox'), { recursive: true });
    await fs.writeFile(path.join(dir, 'assets/_inbox/wood.png'), PNG);
    let list: any;
    for (let i = 0; i < 60; i++) { await sleep(100); list = await call('asset.list', { type: 'texture' }); if (list.total) break; }
    expect(list.items[0].path).toBe('assets/textures/wood.png');
    expect(await exists('assets/textures/wood.png.meta')).toBe(true);
    expect(await exists('assets/_inbox/wood.png')).toBe(false);
  });

  it('上传：目录里有模型时整体移到 assets/models/<名称>/（外部贴图保持相对路径），散文件按类型分开', async () => {
    const port = core.port, token = core.token;
    for (const [name, body] of [['robot/robot.fbx', Buffer.from('fake-fbx')], ['robot/tex/robot_d.png', PNG], ['sky.hdr', Buffer.from('#?RADIANCE')]] as const) {
      const r = await fetch('http://127.0.0.1:' + port + '/api/upload?path=' + encodeURIComponent('assets/_inbox/.upload-1/' + name), { method: 'POST', body, headers: { 'x-aige-token': token } });
      expect(r.status).toBe(200);
    }
    const r = await call('asset.processInbox', { folder: '.upload-1' });
    expect(r.imported.map((x: any) => x.path).sort()).toEqual(['assets/hdri/sky.hdr', 'assets/models/robot/robot.fbx', 'assets/models/robot/tex/robot_d.png']);
    expect(await exists('assets/_inbox/.upload-1')).toBe(false);
    expect(r.imported.find((x: any) => x.type === 'model').meta.import).toEqual({ scale: 1, pivot: 'bottom-center' });
  });

  it('认不出类型的文件交给编辑器扩展导入器（registerImporter）：成功移到 assets/data/，失败或没有导入器时留在 _inbox', async () => {
    const assets = core.project.assets;
    const prev = assets.extImporter;
    const seen: string[] = [];
    assets.extImporter = async (rel) => {
      seen.push(rel);
      if (rel.endsWith('.csv')) return { importer: 'test.csv', result: { rows: (await fs.readFile(path.join(dir, rel), 'utf8')).trim().split('\n').length } };
      if (rel.endsWith('.lvl')) return { importer: 'test.lvl', error: '格式不对' };
      return null;
    };
    try {
      await fs.mkdir(path.join(dir, 'assets/_inbox/.up-ext'), { recursive: true });
      await fs.writeFile(path.join(dir, 'assets/_inbox/.up-ext/level.csv'), 'a,b\n1,2\n3,4\n');
      await fs.writeFile(path.join(dir, 'assets/_inbox/.up-ext/bad.lvl'), 'x');
      await fs.writeFile(path.join(dir, 'assets/_inbox/.up-ext/notes.xyz'), 'x');
      const r = await call('asset.processInbox', { folder: '.up-ext' });
      expect(seen.map((s) => path.posix.basename(s)).sort()).toEqual(['bad.lvl', 'level.csv', 'notes.xyz']);
      expect(r.extImported).toEqual([{ file: 'level.csv', importer: 'test.csv', keptAs: 'assets/data/level.csv', result: { rows: 3 } }]);
      expect(await exists('assets/data/level.csv')).toBe(true);
      expect(r.skipped.map((s: string) => path.posix.basename(s)).sort()).toEqual(['bad.lvl', 'notes.xyz']);
      expect(r.warnings.some((w: string) => w.includes('test.lvl') && w.includes('格式不对'))).toBe(true);
      expect(await exists('assets/_inbox/.up-ext/bad.lvl')).toBe(true);
      // assets/data 下的原始文件不进资产索引
      expect((await call('asset.list', { query: 'level' })).total).toBe(0);
    } finally {
      assets.extImporter = prev;
      await fs.rm(path.join(dir, 'assets/_inbox/.up-ext'), { recursive: true, force: true });
    }
  });

  it('上传路径只能在 _inbox 下', async () => {
    const r = await fetch('http://127.0.0.1:' + core.port + '/api/upload?path=scenes/evil.json', { method: 'POST', body: 'x', headers: { 'x-aige-token': core.token } });
    expect(r.status).toBe(400);
  });

  it('材质：新建、修改、贴图校验、撤销', async () => {
    const tex = (await call('asset.list', { type: 'texture', query: 'wood' })).items[0];
    const created = await call('asset.createMaterial', { name: 'Metal', material: { params: { metallic: 1, roughness: 0.2 } } });
    expect(created.asset.path).toBe('materials/Metal.material.json');
    const g = created.asset.guid;
    const e1 = await call('asset.editMaterial', { guid: g, set: { 'params.roughness': 0.6, 'textures.baseColor': tex.guid, 'features.rim.enabled': true, 'alpha.mode': 'dither' } });
    const doc = JSON.parse(await fs.readFile(path.join(dir, 'materials/Metal.material.json'), 'utf8'));
    expect(doc.params.roughness).toBe(0.6);
    expect(doc.textures.baseColor).toBe(tex.guid);
    expect(doc.features.rim.enabled).toBe(true);
    expect(doc.features.rim.color).toBe('#4cc9ff');
    expect(doc.alpha.mode).toBe('dither');

    const model = (await call('asset.list', { type: 'model' })).items[0];
    await expect(call('asset.editMaterial', { guid: g, set: { 'textures.normal': model.guid } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(call('asset.editMaterial', { guid: g, set: { 'features.glow.enabled': true } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    await call('history.undo', { txn: e1.txn });
    expect(JSON.parse(await fs.readFile(path.join(dir, 'materials/Metal.material.json'), 'utf8')).params.roughness).toBe(0.2);
    await call('history.undo', { txn: created.txn });
    expect(await exists('materials/Metal.material.json')).toBe(false);
    expect((await call('asset.list', { type: 'material' })).total).toBe(0);
    await call('history.redo');
    expect((await call('asset.list', { type: 'material' })).items[0].guid).toBe(g);
  });

  it('场景引用资产时校验存在和类型', async () => {
    const mat = (await call('asset.list', { type: 'material' })).items[0];
    const model = (await call('asset.list', { type: 'model' })).items[0];
    await expect(call('scene.edit', { ops: [{ op: 'create', components: { Primitive: { material: 'a_00000000000000000000000000' } } }] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(call('scene.edit', { ops: [{ op: 'create', components: { Model: { asset: mat.guid } } }] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(call('scene.edit', { ops: [{ op: 'create', components: { Model: { asset: model.guid, slots: { Body: model.guid } } } }] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const r = await call('scene.edit', { ops: [{ op: 'create', name: 'Robot', components: { Model: { asset: model.guid, material: mat.guid, slots: { Body: mat.guid } } } }] });
    expect(r.changed.length).toBe(1);
    const info = await call('asset.info', { guid: model.guid, slots: false });
    expect(info.usedBy.map((u: any) => u.name)).toEqual(['Robot']);
  });

  it('meta：改导入缩放可撤销；复制的文件和 meta 会换新 GUID', async () => {
    const model = (await call('asset.list', { type: 'model' })).items[0];
    const r = await call('asset.updateMeta', { guid: model.guid, set: { 'import.scale': 0.01 } });
    expect(r.asset.meta.import.scale).toBe(0.01);
    await call('history.undo', { txn: r.txn });
    expect((await call('asset.info', { guid: model.guid, slots: false })).meta.import.scale).toBe(1);

    const mat = (await call('asset.list', { type: 'material' })).items[0];
    const r2 = await call('asset.updateMeta', { guid: model.guid, set: { 'materials.Body_01': mat.guid } });
    expect(r2.asset.meta.materials).toEqual({ Body_01: mat.guid });
    await expect(call('asset.updateMeta', { guid: model.guid, set: { 'materials.Body_01': model.guid } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect((await call('asset.info', { guid: mat.guid })).usedBy.some((u: any) => u.entity === model.guid)).toBe(true);
    await call('asset.updateMeta', { guid: model.guid, set: { 'materials.Body_01': null } });
    expect((await call('asset.info', { guid: model.guid, slots: false })).meta.materials).toBeUndefined();

    await fs.copyFile(path.join(dir, 'assets/textures/wood.png'), path.join(dir, 'assets/textures/wood2.png'));
    await fs.copyFile(path.join(dir, 'assets/textures/wood.png.meta'), path.join(dir, 'assets/textures/wood2.png.meta'));
    let list: any;
    for (let i = 0; i < 40; i++) { await sleep(50); list = await call('asset.list', { type: 'texture', query: 'textures/wood' }); if (list.total === 2) break; }
    expect(list.total).toBe(2);
    expect(new Set(list.items.map((x: any) => x.guid)).size).toBe(2);
  });

  it('文件夹：新建、移动资源（GUID 不变）、重命名、撤销', async () => {
    const tex = (await call('asset.list', { type: 'texture', query: 'textures/wood.png' })).items[0];
    const mk = await call('asset.mkdir', { path: 'assets/textures/wood/old' });
    expect(mk.path).toBe('assets/textures/wood/old');
    expect((await call('asset.folders')).folders.map((f: any) => f.path)).toContain('assets/textures/wood/old');
    const mv = await call('asset.move', { items: [tex.guid], to: 'assets/textures/wood' });
    expect(mv.moved[0].to).toBe('assets/textures/wood/wood.png');
    expect(await exists('assets/textures/wood/wood.png.meta')).toBe(true);
    let info = await call('asset.info', { guid: tex.guid, slots: false });
    expect(info.path).toBe('assets/textures/wood/wood.png');
    const rn = await call('asset.rename', { item: tex.guid, name: 'oak' });
    expect(rn.to).toBe('assets/textures/wood/oak.png');
    expect((await call('asset.info', { guid: tex.guid, slots: false })).path).toBe('assets/textures/wood/oak.png');
    await expect(call('asset.move', { items: ['assets/textures/wood'], to: 'assets/textures/wood/old' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(call('asset.rename', { item: 'assets', name: 'x' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await call('history.undo', { txn: rn.txn });
    await call('history.undo', { txn: mv.txn });
    expect((await call('asset.info', { guid: tex.guid, slots: false })).path).toBe('assets/textures/wood.png');
    await call('history.undo', { txn: mk.txn });
    expect(await exists('assets/textures/wood')).toBe(false);
  });

  it('删除：先确认，列出引用；移到回收站，可撤销', async () => {
    const model = (await call('asset.list', { type: 'model' })).items[0];
    const plan = await call('asset.delete', { items: [model.guid], dryRun: true });
    expect(plan.references.some((r: any) => r.by === 'Robot')).toBe(true);
    await expect(call('asset.delete', { items: [model.guid] })).rejects.toMatchObject({ code: 'CONFIRM_REQUIRED' });
    const d = await call('asset.delete', { items: ['assets/models/robot'], confirm: true });
    expect(d.assets).toBe(2);
    expect(await exists('assets/models/robot')).toBe(false);
    expect((await call('asset.list', { type: 'model' })).total).toBe(0);
    await call('history.undo', { txn: d.txn });
    expect((await call('asset.info', { guid: model.guid, slots: false })).path).toBe('assets/models/robot/robot.fbx');
  });

  it('删除后立即撤销、反复移动，GUID 都不变（和文件监听并发）', async () => {
    const tex = (await call('asset.list', { type: 'texture', query: 'textures/wood.png' })).items[0];
    await call('asset.mkdir', { path: 'assets/textures/race' });
    for (let i = 0; i < 8; i++) {
      const d = await call('asset.delete', { items: [tex.guid], confirm: true });
      await call('history.undo', { txn: d.txn });
      const m = await call('asset.move', { items: [tex.guid], to: i % 2 ? 'assets/textures' : 'assets/textures/race' });
      expect(m.moved.length).toBe(1);
    }
    await sleep(400); // 等文件监听处理完
    const info = await call('asset.info', { guid: tex.guid, slots: false });
    expect(info.path).toBe('assets/textures/wood.png');
    const meta = JSON.parse(await fs.readFile(path.join(dir, 'assets/textures/wood.png.meta'), 'utf8'));
    expect(meta.guid).toBe(tex.guid);
  });

  it('外部移动文件（连同 meta）时保留 GUID', async () => {
    const tex = (await call('asset.list', { type: 'texture', query: 'textures/wood.png' })).items[0];
    await fs.mkdir(path.join(dir, 'assets/textures/moved'), { recursive: true });
    await fs.rename(path.join(dir, 'assets/textures/wood.png'), path.join(dir, 'assets/textures/moved/wood.png'));
    await fs.rename(path.join(dir, 'assets/textures/wood.png.meta'), path.join(dir, 'assets/textures/moved/wood.png.meta'));
    let p = '';
    for (let i = 0; i < 40 && p !== 'assets/textures/moved/wood.png'; i++) { await sleep(50); p = (await call('asset.info', { guid: tex.guid, slots: false }).catch(() => ({ path: '' }))).path; }
    expect(p).toBe('assets/textures/moved/wood.png');
  });

  it('导入到指定文件夹：保持原样，不按类型分开', async () => {
    const r = await fetch('http://127.0.0.1:' + core.port + '/api/upload?path=' + encodeURIComponent('assets/_inbox/.up-2/x.png'), { method: 'POST', body: PNG, headers: { 'x-aige-token': core.token } });
    expect(r.status).toBe(200);
    await call('asset.mkdir', { path: 'assets/ui' });
    const res = await call('asset.processInbox', { folder: '.up-2', targetDir: 'assets/ui' });
    expect(res.imported.map((x: any) => x.path)).toEqual(['assets/ui/x.png']);
    const m = await call('asset.createMaterial', { name: 'UiMat', dir: 'assets/ui' });
    expect(m.asset.path).toBe('assets/ui/UiMat.material.json');
  });
});
it('repairs missing texture metadata without breaking GUID references', async()=>{
  const guid='a_01M9SGKAYV4CD06MJSDAWC1234';
  const file=path.join(dir,'assets','road-markings.png');
  await fs.writeFile(file+'.meta',JSON.stringify({format:'aige.meta/1',guid,type:'texture'}));
  await fs.writeFile(file,PNG);
  for(let i=0;i<60;i++){
    await sleep(100);
    const list=await call('asset.list',{type:'texture',query:'road-markings'});
    if(list.items.length) break;
  }
  const meta=JSON.parse(await fs.readFile(file+'.meta','utf8'));
  expect(meta).toMatchObject({guid,tags:[],source:{kind:'imported',originalName:'road-markings.png'}});
});
