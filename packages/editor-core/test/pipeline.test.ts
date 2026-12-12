import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProject, startCore, type CoreServer } from '@aige/editor-core';
import { audioInfo, imageSize, normalizeClipNames } from '@aige/asset-convert';
import { inferPreset, mergeConfig } from '../src/pipeline/presets';
// @ts-expect-error 测试素材生成脚本是纯 JS
import { mp3, oggVorbis, png, sphereGlb, wav } from '../../../tools/make-pipeline-assets.mjs';

const TEMPLATE = path.resolve(__dirname, '../../../templates/blank-3d');
let dir: string;
let core: CoreServer;
let call: <T = any>(m: string, p?: unknown) => Promise<T>;

beforeAll(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-pipe-'));
  dir = await createProject({ templateDir: TEMPLATE, dest: path.join(tmp, 'p'), name: 'p' });
  core = await startCore({ projectDir: dir, uiDir: path.join(tmp, 'ui'), writeSessionFile: false });
  const methods = (core as unknown as { methods: Record<string, (p: unknown, c: unknown) => Promise<unknown>> }).methods;
  call = (m, p = {}) => methods[m]!(p, { role: 'mcp' }) as Promise<any>;
});
afterAll(async () => { await core?.stop(); });

describe('媒体解析', () => {
  it('图片尺寸、音频时长和声道', () => {
    expect(imageSize(png(300, 200))).toEqual({ width: 300, height: 200, format: 'png' });
    expect(audioInfo(wav(1.5, 2, 22050), '.wav')).toMatchObject({ duration: 1.5, channels: 2, sampleRate: 22050 });
    expect(audioInfo(oggVorbis(2, 2, 44100), '.ogg')).toMatchObject({ duration: 2, channels: 2, sampleRate: 44100, codec: 'vorbis' });
    const m = audioInfo(mp3(3), '.mp3')!;
    expect(m.channels).toBe(2);
    expect(Math.abs(m.duration - 3)).toBeLessThan(0.1);
  });
  it('预设推断：子目录 > 前缀 > 骨骼', () => {
    const cfg = mergeConfig(null, { prefixes: { 'hero_': 'character' } });
    expect(inferPreset(cfg, 'a/prop_box.glb', 'model').preset).toBe('prop');
    expect(inferPreset(cfg, 'a/hero_cat.glb', 'model').preset).toBe('character');
    expect(inferPreset(cfg, 'a/box.glb', 'model', { inboxFolder: 'tile' }).preset).toBe('tile');
    expect(inferPreset(cfg, 'a/x.glb', 'model', { skinned: true }).preset).toBe('character');
    expect(inferPreset(cfg, 'a/prop_x.png', 'texture').preset).toBe(null);
    expect(normalizeClipNames(['Armature|Walk Cycle', 'walk cycle', ''])).toEqual(['walk_cycle', 'walk_cycle_2', 'clip_3']);
  });
});

describe('资产流水线', () => {
  it('入库：按前缀选预设和目录，规范检查写进 meta，生成 glb/LOD 和 KTX2 产物', async () => {
    const src = path.join(dir, '..', 'src');
    await fs.mkdir(src, { recursive: true });
    await fs.writeFile(path.join(src, 'prop_ball.glb'), sphereGlb({ segments: 40, name: 'Ball' }));
    await fs.writeFile(path.join(src, 'ch_hero.glb'), sphereGlb({ segments: 10, radius: 0.9, skinned: true, yOffset: 0.9 }));
    await fs.writeFile(path.join(src, 'odd.png'), png(300, 200));
    await fs.writeFile(path.join(src, 'beep.wav'), wav(0.5, 1));
    const r = await call('asset.import', { paths: ['prop_ball.glb', 'ch_hero.glb', 'odd.png', 'beep.wav'].map((n) => path.join(src, n)) });
    const by = (n: string) => r.imported.find((x: any) => x.path.endsWith(n));
    expect(by('prop_ball.glb').path).toBe('assets/props/prop_ball.glb');
    expect(by('prop_ball.glb').meta.preset).toBe('prop');
    expect(by('ch_hero.glb').path).toBe('assets/characters/ch_hero.glb');
    expect(by('ch_hero.glb').meta.import).toMatchObject({ rotationY: 180, normalize: { mode: 'height', value: 1.8 } });
    await call('asset.waitIdle');
    const info = async (n: string) => (await call('asset.list', { query: n })).items[0];
    const ball = await info('prop_ball');
    expect(ball.meta.validation.status).toBe('fail');
    expect(ball.meta.validation.items.map((i: any) => i.code)).toContain('faces');
    expect(ball.artifacts.lods.length).toBeGreaterThanOrEqual(2);
    expect(ball.artifacts.lods[1].triangles).toBeLessThan(ball.artifacts.lods[0].triangles);
    const lod0 = await fs.readFile(path.join(dir, '.aige/cache/assets', ball.artifacts.lods[0].url));
    expect(lod0.subarray(20, 20 + lod0.readUInt32LE(12)).toString()).toContain('TEXCOORD_0'); // 没有贴图的材质也保留 UV
    const hero = await info('ch_hero');
    expect(hero.meta.animations.map((a: any) => a.name)).toEqual(['walk_cycle', 'idle']);
    const odd = await info('odd.png');
    expect(odd.meta.validation.status).toBe('warn');
    expect(odd.artifacts.ktx2[0].size).toBe(300);
    const head = await fs.readFile(path.join(dir, '.aige/cache/assets', odd.artifacts.ktx2[0].url));
    expect(imageSize(head)?.format).toBe('ktx2');
    const beep = await info('beep.wav');
    expect(beep.meta.audio).toMatchObject({ duration: 0.5, channels: 1 });
    const fails = await call('asset.list', { status: ['fail'] });
    expect(fails.items.map((x: any) => x.path)).toEqual(['assets/props/prop_ball.glb']);
  }, 120000);

  it('资源包导出再导入（保留两份 / 跳过）、未使用资产', async () => {
    const unused = await call('asset.unused');
    expect(unused.items.some((x: any) => x.path === 'assets/props/prop_ball.glb')).toBe(true);
    const mat = await call('asset.createMaterial', { name: 'Odd', material: { textures: { baseColor: (await call('asset.list', { query: 'odd.png' })).items[0].guid } } });
    const pack = await call('asset.packExport', { items: [mat.asset.guid] });
    expect(pack.assets.length).toBe(2);
    const dry = await call('asset.packImport', { file: pack.file, dryRun: true });
    expect(dry.plan.assets.every((a: any) => a.conflict === 'guid')).toBe(true);
    const skip = await call('asset.packImport', { file: pack.file, onConflict: 'skip' });
    expect(skip.txn).toBe(null);
    const both = await call('asset.packImport', { file: pack.file, onConflict: 'keep-both' });
    expect(both.imported.length).toBe(2);
    const mats = await call('asset.list', { type: 'material', query: 'odd' });
    expect(mats.total).toBe(2);
    const copy = mats.items.find((m: any) => m.guid !== mat.asset.guid);
    const text = JSON.parse(await fs.readFile(path.join(dir, copy.path), 'utf8'));
    expect(text.textures.baseColor).toBe(both.imported.find((g: string) => g !== copy.guid));
    await call('history.undo', { txn: both.txn });
    expect((await call('asset.list', { type: 'material', query: 'odd' })).total).toBe(1);
  }, 60000);
});