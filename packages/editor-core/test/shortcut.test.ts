// 项目目录快捷方式（docs/03 第 3 节、docs/08 第 1.3 节）
import { describe, expect, it } from 'vitest';
import { promises as fs, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProjectShortcut, ensureProjectShortcut, projectShortcutPath, shortcutCommand, SHORTCUT_NAME } from '@aige/editor-core';

const CLI = path.resolve(__dirname, '../../cli/dist/aige.mjs');
const ext = process.platform === 'win32' ? '.lnk' : process.platform === 'darwin' ? '.command' : '.sh';

describe('项目快捷方式', () => {
  it('命令是 aige open --browser <项目目录>，开发版用当前 Node 跑 aige.mjs', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-sc-'));
    const c = shortcutCommand({ projectDir: dir, cliPath: CLI });
    expect(c.args).toContain('open --browser "' + path.resolve(dir) + '"');
    expect(c.target).toBe(process.execPath); // 开发版没有 resources/bin/aige.cmd
    const icon = path.resolve(__dirname, '../../editor-ui/dist/shanque.ico');
    expect(c.icon).toBe(existsSync(icon) ? icon : process.execPath);
    await fs.rmdir(dir);
  });

  it('在项目根目录生成快捷方式文件（Windows .lnk / 其他平台可执行脚本）', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-sc-'));
    const file = await createProjectShortcut({ projectDir: dir, cliPath: CLI });
    expect(file).toBe(path.join(dir, SHORTCUT_NAME + ext));
    const st = await fs.stat(file!);
    expect(st.size).toBeGreaterThan(0);
    if (process.platform !== 'win32') {
      const text = await fs.readFile(file!, 'utf8');
      expect(text).toContain('open --browser');
      expect(text).toContain(path.resolve(dir));
      expect(st.mode & 0o111).toBeTruthy();
    }
    // project_open 的补建：已存在时原样返回，不重写；删掉后能重新补建
    expect(await ensureProjectShortcut({ projectDir: dir, cliPath: CLI })).toBe(file);
    // Windows 可能短暂锁住刚生成的 .lnk。仅对占用错误重试，仍需实际删除并验证补建。
    for (let attempt=0; ; attempt++) {
      try { await fs.unlink(file!); break; }
      catch (e) {
        if (attempt>=10 || (e as NodeJS.ErrnoException).code!=='EBUSY') throw e;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
    }
    expect(await ensureProjectShortcut({ projectDir: dir, cliPath: CLI })).toBe(projectShortcutPath(dir));
    expect((await fs.stat(projectShortcutPath(dir))).size).toBeGreaterThan(0);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
});
