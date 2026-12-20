// aige build web（docs/04 第 12 节）：输出静态站点到 build/web/。
// - 只带用到的资产：从要发布的场景、配表、预制体里找资产 GUID，再沿材质贴图、图块集贴图、模型默认材质递归；
// - 资产优先用 .aige/cache 里处理过的产物（findProcessedAsset），没有时用源文件；
// - 打包运行时播放器（packages/player 的构建产物）和项目脚本 bundle（getScriptBundle，找不到时跳过并警告）；
// - 生成 index.html 和 game.json。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { cloudInfo } from './cloud';
import { netServerFileFor, writeNetServer } from './net-build';
import { uiTemplateDir, parseUiTemplate, ENGINE_VERSION, GAME_MANIFEST_FORMAT, netSettingsOf, parseScene, serializeScene, worldSettingsOf, heightToU16, type GameAsset, type GameManifest } from '@aige/core';
import type { AssetRecord } from '../assets';
import { CoreError } from '../errors';
import type { ProjectService } from '../project';
import { expandForRuntime, tablesExt } from '../tables-ext';
import { ScriptBuilder, writeTsconfigBase } from '@aige/scripting';
import { uiDocs } from '../ui-docs';

const GUID_RE = /\ba_[0-9A-HJKMNP-TV-Z]{26}\b/g;

/** 项目脚本 bundle（scripts 车道发布到 .aige/scripts/build-<id>.js，见 docs/04 第 13.4 节） */
export interface ScriptBundle { buildId: number; file: string; code: string; /** 清单里的组件 Schema（没有清单时为空） */ components?: unknown[]; /** 清单里的系统数（没有清单时为 undefined） */ systems?: number }

/** 处理过的资产（assets 车道写入 .aige/cache，例如 KTX2 贴图、压缩过的 glb） */
export interface ProcessedAsset { /** 相对项目根目录 */ file: string }

export interface WebBuildOptions {
  /** 播放器构建产物目录（含 index.html、player.js）：packages/editor-ui/dist/player */
  playerDir: string;
  /** 默认 <项目>/build/web；必须在项目的 build/ 下 */
  outDir?: string;
  /** 要发布的场景；默认读 settings/build.json 的 scenes，再没有就是全部场景 */
  scenes?: string[];
  compileWith?: string;
  getScriptBundle?: (root: string) => Promise<ScriptBundle | null>;
  resolveProcessed?: (root: string, rec: AssetRecord) => Promise<ProcessedAsset | null>;
  /** 写进 game.json 的错误上报地址（默认不写，即关闭） */
  errorReportUrl?: string | null;
  /** 联机（docs/15）：true 时输出 server.mjs + package.json；不写时按 project.json 的 multiplayer.enabled */
  multiplayer?: boolean;
  /** 联机服务器单文件（默认按 playerDir 找 packages/cli/dist/net-server.mjs） */
  netServerFile?: string;

  /** 输出目录里这些旧文件即使这次没有产出也保留（project_share 随后会重写的分享文件） */
  keep?: (rel: string) => boolean;

}

export interface WebBuildResult {
  outDir: string;
  entry: string;
  scenes: string[];
  assets: { included: number; excluded: number; processed: number; missing: string[] };
  scripts: { buildId: number } | null;
  files: number;
  bytes: number;
  warnings: string[];
  durationMs: number;
  /** 联机构建：服务器文件和启动方式（没开联机时为 null） */
  multiplayer?: { server: string; start: string; maxPlayers: number } | null;
}

/** 配表数据（SDK tables 用）；配表模块没有加载时返回 null */
async function allTableRows(p: ProjectService): Promise<Record<string, Record<string, unknown>[]> | null> {
  try {
    const ext = tablesExt(p);
    await ext.ready;
    return ext.tables.allRows() as Record<string, Record<string, unknown>[]>;
  } catch { return null; }
}

const exists = (p: string) => fs.stat(p).then(() => true, () => false);
const readJson = async (p: string): Promise<any> => { try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return null; } };

/**
 * 取得项目脚本 bundle 的接口：读 .aige/scripts/manifest.json 的 buildId（字段 buildId 或 id），
 * 没有清单时取 .aige/scripts/ 下编号最大的 build-<id>.js。都没有返回 null。
 */
export async function getScriptBundle(root: string): Promise<ScriptBundle | null> {
  const dir = path.join(root, '.aige', 'scripts');
  const m = await readJson(path.join(dir, 'manifest.json'));
  let id = Number(m?.buildId ?? m?.id);
  if (!Number.isFinite(id) || id <= 0) {
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    id = Math.max(0, ...names.map((n) => Number(/^build-(\d+)\.js$/.exec(n)?.[1] ?? 0)));
  }
  if (!id) return null;
  const file = path.join(dir, 'build-' + id + '.js');
  const code = await fs.readFile(file, 'utf8').catch(() => null);
  if (code === null) return null;
  // 组件 Schema：清单的 buildId 和这次取的 bundle 一致时才用（否则播放器里项目组件没有 Schema，场景数据无法补默认值）
  const components = m && Number(m.buildId ?? m.id) === id && Array.isArray(m.components) ? m.components : [];
  const systems = m && Number(m.buildId ?? m.id) === id && Array.isArray(m.systems) ? m.systems.length : undefined;
  return { buildId: id, file, code, components, systems };
}

/**
 * 处理过的资产：读 .aige/cache/manifest.json 的 items[guid].path（相对项目根目录），
 * 如果记录了 sourceVersion，必须和当前资产版本一致（源文件改过就不用旧产物）。
 */
export async function findProcessedAsset(root: string, rec: AssetRecord): Promise<ProcessedAsset | null> {
  const m = await readJson(path.join(root, '.aige', 'cache', 'manifest.json'));
  const it = m?.items?.[rec.guid];
  if (!it || typeof it.path !== 'string') return null;
  if (it.sourceVersion && it.sourceVersion !== rec.version) return null;
  return (await exists(path.join(root, it.path))) ? { file: it.path.replace(/\\/g, '/') } : null;
}

async function walk(root: string, rel: string, filter: (r: string) => boolean): Promise<string[]> {
  const out: string[] = [];
  let items: import('node:fs').Dirent[];
  try { items = await fs.readdir(path.join(root, rel), { withFileTypes: true }); } catch { return out; }
  for (const it of items) {
    const r = rel ? rel + '/' + it.name : it.name;
    if (it.isDirectory()) out.push(...(await walk(root, r, filter)));
    else if (filter(r)) out.push(r);
  }
  return out;
}

export async function buildWeb(p: ProjectService, o: WebBuildOptions): Promise<WebBuildResult> {
  const t0 = Date.now();
  const root = p.root;
  const warnings: string[] = [];
  const buildRoot = path.join(root, 'build');
  const outDir = path.resolve(o.outDir ? path.resolve(root, o.outDir) : path.join(buildRoot, 'web'));
  if (!outDir.startsWith(buildRoot + path.sep)) throw new CoreError('VALIDATION_FAILED', '输出目录必须在项目的 build/ 下：' + outDir);
  if (!(await exists(path.join(o.playerDir, 'player.js')))) throw new CoreError('NOT_FOUND', '运行时播放器还没有构建：' + o.playerDir, [], ['在引擎目录执行 pnpm build']);

  // CLI without a running Core: rebuild before parsing scenes with project components.
  if (o.compileWith) {
    const builder = new ScriptBuilder({ root, engineHome: o.compileWith });
    try {
      await builder.loadPrevious();
      await writeTsconfigBase(root, o.compileWith);
      const result = await builder.ensureBuilt();
      if (result.status === 'failed') throw new CoreError('VALIDATION_FAILED', '脚本构建失败',
        result.diagnostics.map(d => ({ path: d.file + ':' + d.line, reason: d.message + ' ' + (d.hint ?? '') })));
    } finally { await builder.dispose(); }
  }
  // 1. 场景
  const all = await p.listScenes();
  const buildCfg = await readJson(path.join(root, 'settings', 'build.json'));
  let scenes = o.scenes?.length ? o.scenes : Array.isArray(buildCfg?.scenes) && buildCfg.scenes.length ? (buildCfg.scenes as string[]) : all;
  scenes = scenes.map((s) => s.replace(/\\/g, '/'));
  for (const s of scenes) if (!all.includes(s)) throw new CoreError('NOT_FOUND', '场景不存在：' + s, [], ['可用场景：' + all.join('、')]);
  if (!scenes.includes(p.manifest.startScene)) scenes.unshift(p.manifest.startScene);

  // 2. 收集引用的资产 GUID
  const texts: { from: string; text: string }[] = [];
  /** 发布产物里的场景一律是展开后的整份 doc：静态播放器 bootStatic 直接 parseScene，不处理 prefab 实例 */
  const sceneText = new Map<string, string>();
  /** 大场景（scenes/<名字>/scene.json + chunks/）另有地形和植被文件要复制 */
  const largeScenes = new Set<string>();
  const terrainTextures = new Set<string>();
  for (const s of scenes) {
    const text = await fs.readFile(path.join(root, s), 'utf8');
    parseScene(text); // 场景文件坏了直接报错，不发布坏包
    const st = await p.getScene(s);
    // 普通场景以磁盘当前内容为准（ProjectService 的场景缓存可能还没刷新，不能发布旧数据）；
    // 大场景的实体分散在 chunks/ 里，只能用 getScene 合并后的 doc。
    const doc = st.large ? st.doc : parseScene(text);
    const runtimeDoc=await expandForRuntime(p,s,doc);
    // 运行时只读合成高度，剔除编辑元数据时不可改动工程文档。
    const world=runtimeDoc.settings?.world as Record<string,unknown>|undefined;
    const baked = serializeScene(world?.heightLayers ? {...runtimeDoc,
      settings:{...runtimeDoc.settings,world:{...world,heightLayers:undefined}}} : runtimeDoc);
    sceneText.set(s, baked);
    if (st.large) largeScenes.add(s);
    for (const layer of worldSettingsOf(doc)?.layers ?? []) {
      if (layer.texture) terrainTextures.add(layer.texture);
      if (layer.packed) terrainTextures.add(layer.packed);
    }
    // 用展开后的文本收集 GUID：预制体里的资产引用也要打进产物，否则发布后模型/贴图缺失
    texts.push({ from: s, text: baked });
  }
  for (const rel of [...(await walk(root, 'tables', (r) => r.endsWith('.json'))), ...(await walk(root, 'prefabs', (r) => r.endsWith('.json')))]) {
    let text = await fs.readFile(path.join(root, rel), 'utf8');
    // 预制体根 id 与资产 GUID 同形，但它是定义。保留组件里的全部引用。
    if (rel.endsWith('.prefab.json')) {
      try {
        const prefab = JSON.parse(text);
        if (prefab?.format === 'aige.prefab/1') {
          delete prefab.id;
          text = JSON.stringify(prefab);
        }
      } catch { /* 未使用的损坏文件仍按原文扫描 */ }
    }
    texts.push({ from: rel, text });
  }
  const screens = uiDocs(p);
  await screens.ready;
  const ui = screens.all();
  const templateFiles = new Set<string>();
  for (const doc of ui) texts.push({ from: 'ui/' + doc.name + '.ui.json', text: JSON.stringify(doc) });
  for (const name of new Set(ui.map(doc => doc.vars.viewTemplate).filter(Boolean))) {
    const dir = uiTemplateDir(name);
    const manifestFile = dir + '/view.json';
    // Do not publish unrelated files or follow links outside the template.
    for (const part of ['ui', 'ui/views', dir]) {
      if (!(await fs.lstat(path.join(root, part))).isDirectory()) throw Error('Invalid UI directory: ' + part);
    }
    const realRoot = await fs.realpath(root);
    const check = async (rel: string) => {
      const src = path.join(root, rel);
      if (await fs.realpath(src) !== path.join(realRoot, rel) || !(await fs.stat(src)).isFile())
        throw Error('Invalid template file: ' + rel);
      templateFiles.add(rel);
    };
    await check(manifestFile);
    const list = parseUiTemplate(JSON.parse(await fs.readFile(path.join(root, manifestFile), 'utf8')));
    for (const file of [...list.styles, ...list.markup, ...list.scripts]) await check(dir + '/' + file);
    for (const guid of Object.values(list.images)) {
      if (!p.assets.index.has(guid)) throw Error(manifestFile + ' 缺少资产 ' + guid);
      texts.push({ from: manifestFile, text: guid });
    }
  }
  const used = new Map<string, AssetRecord>();
  const missing = new Set<string>();
  const queue: { guid: string; from: string }[] = [];
  for (const t of texts) for (const g of t.text.match(GUID_RE) ?? []) queue.push({ guid: g, from: t.from });
  while (queue.length) {
    const { guid, from } = queue.shift()!;
    if (used.has(guid) || missing.has(guid)) continue;
    const rec = p.assets.index.get(guid);
    if (!rec) { missing.add(guid); warnings.push(from + ' 引用的资产不存在：' + guid); continue; }
    used.set(guid, rec);
    const more = [...(JSON.stringify(rec.meta.materials ?? {}).match(GUID_RE) ?? [])];
    // 材质引用贴图；图块集（2D）和其他 JSON 资产引用的贴图也要带上（手机上打开 2D 模板不能缺图块）
    if (rec.type === 'material' || rec.type === 'tileset' || rec.path.endsWith('.json')) more.push(...((await fs.readFile(path.join(root, rec.path), 'utf8').catch(() => '')).match(GUID_RE) ?? []));



    for (const g of more) queue.push({ guid: g, from: rec.path });
  }

  // 3. 覆盖写入输出目录，最后只删掉这次没有产出的旧文件（不整个删除目录：部分宿主会限制批量删除）
  await fs.mkdir(outDir, { recursive: true });
  const previous = await walk(outDir, '', () => true);
  const produced = new Set<string>();
  let files = 0, bytes = 0;
  const copy = async (srcAbs: string, destRel: string) => {
    const dest = path.join(outDir, destRel);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.copyFile(srcAbs, dest);
    produced.add(destRel);
    files++;
    bytes += (await fs.stat(dest)).size;
  };
  const write = async (destRel: string, data: string) => {
    const dest = path.join(outDir, destRel);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, data, 'utf8');
    produced.add(destRel);
    files++;
    bytes += Buffer.byteLength(data);
  };

  for (const s of scenes) {
    await write('project/' + s, sceneText.get(s)!);
    if (!largeScenes.has(s)) continue;
    const dir = path.posix.dirname(s);
    const files = [...(await walk(root, dir + '/terrain', rel => !rel.endsWith('.height.png.layers'))), ...(await walk(root, dir + '/foliage', () => true))];
    for (const f of files) await copy(path.join(root, f), 'project/' + f);
    const settings = worldSettingsOf((await p.getScene(s)).doc);
    if (settings) await write('project/' + dir + '/terrain/index.json', JSON.stringify({
      flat: heightToU16(settings, 0), heightRes: settings.heightRes, files: files.map(f => f.slice(dir.length + 1)),
    }));
  }
  // 烘焙好的导航网格（.aige/cache/nav/<场景>.tilecache → project/nav/），播放器的 navigation 用它；game.json 的 navmeshes 列出有导航网格的场景
  const navmeshes: string[] = [];
  for (const s of scenes) {
    const name = s.replace(/[\/.]/g, '_') + '.tilecache';
    const src = path.join(root, '.aige', 'cache', 'nav', name);
    if (await exists(src)) { await copy(src, 'project/nav/' + name); navmeshes.push(s); }
  }
  const resolveProcessed = o.resolveProcessed ?? findProcessedAsset;
  const assets: GameAsset[] = [];
  const copiedDirs = new Set<string>();
  let processed = 0;
  for (const rec of used.values()) {
    // 地形用原始通道构建数组纹理，避免通用压缩丢失高度或 AO。
    const proc = terrainTextures.has(rec.guid) ? null : await resolveProcessed(root, rec);
    let rel = rec.path;
    if (proc) { rel = proc.file; processed++; await copy(path.join(root, proc.file), 'project/' + proc.file); }
    else await copy(path.join(root, rec.path), 'project/' + rec.path);
    // gltf / fbx / obj 可能引用同目录下的外部文件（.bin、贴图、.mtl）：整个目录一起带上
    if (!proc && rec.type === 'model' && !/\.glb$/i.test(rec.path)) {
      const dir = path.posix.dirname(rec.path);
      if (!copiedDirs.has(dir) && dir !== 'assets' && dir !== 'assets/models') {
        copiedDirs.add(dir);
        for (const f of await walk(root, dir, (r) => !r.endsWith('.meta') && r !== rec.path)) await copy(path.join(root, f), 'project/' + f);
      } else if (!copiedDirs.has(dir)) {
        warnings.push(rec.path + ' 直接放在 ' + dir + '/ 下，外部引用的文件（.bin、贴图）可能没有带上；建议把模型和它的文件放进单独的文件夹');
      }
    }
    assets.push({ guid: rec.guid, type: rec.type, path: rel, version: rec.version, meta: rec.meta });
  }

  // 4. 脚本
  const getBundle = o.getScriptBundle ?? getScriptBundle;
  const bundle = await getBundle(root);
  let scripts: GameManifest['scripts'] = null;
  // 没有任何组件和系统的空 bundle（项目没写脚本时 Core 也会构建出 build 1）不打包
  if (bundle && bundle.components?.length === 0 && bundle.systems === 0) { /* 空脚本 */ }
  else if (bundle) {
    const rel = 'scripts/game-' + bundle.buildId + '.js';
    await write(rel, bundle.code);
    scripts = { buildId: bundle.buildId, url: rel, components: bundle.components ?? [] };
  } else if ((await walk(root, 'scripts', (r) => r.endsWith('.ts') && !r.endsWith('.d.ts') && !r.startsWith('scripts/editor/'))).length) {
    warnings.push('项目里有脚本，但没有找到脚本构建产物（.aige/scripts/build-<id>.js），这次构建不含脚本：先用 script_check 或打开编辑器让 Core 构建脚本，再重新构建');
  }

  // 5. 设置、清单、播放器
  const settings: GameManifest['settings'] = {};
  for (const k of ['physics', 'rendering', 'input'] as const) {
    const v = await readJson(path.join(root, 'settings', k + '.json'));
    if (v) (settings as Record<string, unknown>)[k] = v;
  }
  const builtAt = new Date().toISOString();
  const manifest: GameManifest = {
    format: GAME_MANIFEST_FORMAT, name: p.manifest.name, displayName: p.manifest.displayName ?? p.manifest.name,
    engineVersion: ENGINE_VERSION, startScene: p.manifest.startScene, scenes, assets, settings, scripts,
    tables: await allTableRows(p),
    ui,
    navmeshes,
    errorReport: o.errorReportUrl ? { url: o.errorReportUrl } : null, builtAt,
    orientation: p.manifest.orientation ?? 'any',
  };
  const mp = o.multiplayer ?? p.manifest.multiplayer?.enabled === true;
  const {runtime,legacy}=await cloudInfo(root);
  if (runtime) manifest.cloud=runtime;
  const embedded=legacy || (runtime && !runtime.endpoint);
  if (embedded && !mp) {
    await copy(path.join(path.dirname(netServerFileFor(o.playerDir)), 'game-server.mjs'), 'server.mjs');
    await write('game-services.json', JSON.stringify({ accounts: true, cloud:runtime }));
    await write('package.json', JSON.stringify({ private: true, scripts: { start: 'node server.mjs' }, engines: { node: '>=24' } }, null, 2));
    await write('Dockerfile', ['FROM node:24-alpine', 'WORKDIR /app', 'COPY . .', 'RUN mkdir -p /data && chown node /data',
      'ENV HOST=0.0.0.0 PORT=8080 AIGE_DATA_DIR=/data', 'USER node', 'VOLUME ["/data"]', 'EXPOSE 8080', 'CMD ["node","server.mjs"]', ''].join('\n'));
  } else if (mp && embedded) warnings.push('联机服务器未内置账号服务，请另配 gameServices 地址');
  if (mp) manifest.multiplayer = netSettingsOf({ ...(p.manifest.multiplayer ?? {}), enabled: true });
  for (const file of templateFiles) await copy(path.join(root, file), 'project/' + file);
  await write('game.json', JSON.stringify(manifest, null, 2));
  const html = (await fs.readFile(path.join(o.playerDir, 'index.html'), 'utf8')).replace('<title>山雀 · AIGE</title>', '<title>' + escapeHtml(manifest.displayName) + '</title>');
  if (html.includes('./shanque-128.png')) await copy(path.join(o.playerDir, 'shanque-128.png'), 'shanque-128.png');
  await write('index.html', html.replace('data-aige-player="template"', 'data-aige-player="game"'));
  const icon=path.join(o.playerDir,'shanque.png');
  if(await exists(icon)) await copy(icon,'shanque.png');
  await copy(path.join(o.playerDir, 'player.js'), 'player.js');
  let multiplayer: WebBuildResult['multiplayer'] = null;
  if (mp) {
    const nb = await writeNetServer(outDir, { name: p.manifest.name, serverFile: o.netServerFile ?? netServerFileFor(o.playerDir), settings: manifest.multiplayer! });
    files += 2; bytes += nb.bytes;
    multiplayer = { server: nb.server, start: 'node server.mjs（端口读 PORT 环境变量，默认 8080）', maxPlayers: nb.settings.maxPlayers };
  }

  await pruneStale(outDir, previous.filter((f) => !produced.has(f) && !o.keep?.(f)));

  const excluded = p.assets.index.size - used.size;
  return {
    outDir, entry: path.join(outDir, 'index.html'), scenes,
    assets: { included: used.size, excluded, processed, missing: [...missing] },
    scripts: scripts ? { buildId: scripts.buildId } : null,
    files, bytes, warnings, durationMs: Date.now() - t0, multiplayer,
  };
}

/** 逐个删除旧文件，再删掉变空的目录（不递归删除整个目录） */
export async function pruneStale(dir: string, stale: string[]): Promise<void> {
  const dirs = new Set<string>();
  for (const f of stale) {
    await fs.unlink(path.join(dir, f)).catch(() => {});
    for (let d = path.posix.dirname(f); d !== '.' && d !== ''; d = path.posix.dirname(d)) dirs.add(d);
  }
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) await fs.rmdir(path.join(dir, d)).catch(() => {});
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}