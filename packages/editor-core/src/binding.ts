// 编辑器地址绑定：每个项目固定端口和 token，Core 重启后旧的编辑器地址（预览面板里打开的那个）仍然可用。
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { atomicWrite, readTextIfExists } from './fsutil';
import { sessionPath } from './session';

export interface EditorBinding { port: number; token: string }

export function bindingPath(projectRoot: string): string {
  return path.join(projectRoot, '.aige', 'editor.json');
}

function valid(b: Partial<EditorBinding> | null | undefined): b is EditorBinding {
  return !!b && Number.isInteger(b.port) && b.port! > 1024 && b.port! < 65536 && typeof b.token === 'string' && /^[0-9a-f]{32}$/.test(b.token);
}

/** 读取项目的端口和 token；没有 editor.json 时沿用上一次（可能已失效的）session.json，都没有就新生成 token、端口交给系统分配。 */
export async function loadBinding(projectRoot: string): Promise<{ port: number; token: string }> {
  for (const file of [bindingPath(projectRoot), sessionPath(projectRoot)]) {
    const text = await readTextIfExists(file);
    if (!text) continue;
    try { const b = JSON.parse(text); if (valid(b)) return { port: b.port, token: b.token }; } catch { /* 忽略损坏的文件 */ }
  }
  return { port: 0, token: randomBytes(16).toString('hex') };
}

export async function saveBinding(projectRoot: string, b: EditorBinding): Promise<void> {
  await atomicWrite(bindingPath(projectRoot), JSON.stringify({ format: 'aige.editor-binding/1', port: b.port, token: b.token }, null, 2) + '\n');
}
