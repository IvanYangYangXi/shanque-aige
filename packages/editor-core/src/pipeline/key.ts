// 产物的缓存键：源文件（大小 + 修改时间）+ 导入设置 + 流水线版本。键变了产物就要重新生成。
import { createHash } from 'node:crypto';
import type { AssetMeta } from '@aige/core';

export const PIPELINE_VERSION = 'p1';
export const CACHE_DIR = '.aige/cache/assets';

export function artifactKey(st: { size: number; mtimeMs: number }, meta: AssetMeta): string {
  const h = createHash('sha1').update(JSON.stringify({ i: meta.import ?? null, p: meta.preset ?? null })).digest('hex').slice(0, 10);
  return PIPELINE_VERSION + '-' + st.size.toString(36) + '-' + Math.floor(st.mtimeMs).toString(36) + '-' + h;
}
