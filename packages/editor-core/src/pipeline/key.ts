// 产物的缓存键：源文件（大小 + 修改时间）+ 导入设置 + 流水线版本。键变了产物就要重新生成。
import { createHash } from 'node:crypto';
import type { AssetMeta } from '@aige/core';

export const PIPELINE_VERSION = 'p2';
export const CACHE_DIR = '.aige/cache/assets';

export function artifactKey(st: { size: number; mtimeMs: number }, meta: AssetMeta): string {
  const h = createHash('sha1').update(JSON.stringify({ i: meta.import ?? null, p: meta.preset ?? null })).digest('hex').slice(0, 10);
  // 旧 GLB 可能已合并独立材质 ID。只让模型重新转换，其他资产沿用原缓存。
  const version = meta.type === 'model' ? PIPELINE_VERSION + '-slots2' : PIPELINE_VERSION;
  return version + '-' + st.size.toString(36) + '-' + Math.floor(st.mtimeMs).toString(36) + '-' + h;
}
