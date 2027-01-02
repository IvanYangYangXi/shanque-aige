import path from 'node:path';
import { promises as fs } from 'node:fs';
import { CoreError } from './errors';
import { ProjectService } from './project';
import { CoreServer, type CoreServerOptions } from './server';
import { probeSession, readSession, maintenancePath } from './session';
import { loadBinding, saveBinding } from './binding';

export * from './errors';
export * from './agent-library';
export * from './history';
export * from './project';
export * from './server';
export * from './session';
export * from './create';
export * from './shortcut';
export * from './fsutil';
export * from './binding';
export * from './assets';
export * from './tables';
export * from './prefabs';
export * from './workflow';
export * from './validate';
export * from './scenes';
export * from './tables-ext';
export { validateAssets, checkAsset, type AssetValidationReport } from './pipeline/pipeline';
export { DEFAULT_PRESETS, DEFAULT_RULES, inferPreset, mergeConfig, type PresetConfig, type PresetDef, type RuleDef } from './pipeline/presets';
export { searchAssets, unusedAssets } from './handlers/assets';
export { exportPack, importPack, PACK_FORMAT } from './pipeline/pack';
export * from './jobs';
export * from './ui-docs';
export * from './product/logs';
export * from './product/report';
export * from './product/web-build';
export * from './product/static-server';
export * from './product/cloud';
export * from './product/supabase';
export * from './product/zip';
export * from './product/share';
export * from './launcher-config';

export interface StartCoreOptions extends CoreServerOptions {
  projectDir: string;
}

/** 启动 Core：同一个项目同一时间只允许一个 Core。 */
export async function startCore(o: StartCoreOptions): Promise<CoreServer> {
  const root = path.resolve(o.projectDir);
  if (o.writeSessionFile === false) return openCore(o, root);
  const lock = maintenancePath(await fs.realpath(root));
  try { await fs.writeFile(lock, String(process.pid), { flag: 'wx' }); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new CoreError('BUSY', '工程正在启动或维护：' + lock);
    throw e;
  }
  try { return await openCore(o, root); }
  finally { await fs.rm(lock, { force: true }); }
}

async function openCore(o: StartCoreOptions, root: string): Promise<CoreServer> {
  if (o.writeSessionFile !== false) {
    const s = await readSession(root);
    if (s && s.pid !== process.pid && (await probeSession(s))) {
      throw new CoreError('BUSY', '这个项目已经有 Core 在运行（pid ' + s.pid + '）', [], ['编辑器地址：' + s.url]);
    }
  }
  const project = await ProjectService.open(root);
  // 每个项目固定端口和 token：Core 重启后，预览面板里的旧地址还能用
  const binding = o.writeSessionFile === false ? null : await loadBinding(root);
  const server = new CoreServer(project, { ...o, port: o.port ?? binding?.port, token: o.token ?? binding?.token });
  await server.start();
  if (binding) await saveBinding(root, { port: server.port, token: server.token });
  return server;
}
// 设备表（mcp 的 editor_view / run_start 的 device 参数用；mcp 只依赖 editor-core）
export { DEVICES, deviceView } from '@aige/core';
