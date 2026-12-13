import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addRecent, aigeLinkProject, argvValue, cliShimCmd, listTemplates, nextProjectName, parseEditorUrl, readRecent } from '../src/engine';

describe('桌面版主进程逻辑', () => {
  it('模板列表来自引擎的 templates/', () => {
    const t = listTemplates(path.resolve(__dirname, '../../..'));
    expect(t.some((x) => x.id === 'blank-3d' && x.displayName)).toBe(true);
  });
  it('最近项目：去重、最新在前、过滤已删除的项目', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-desk-'));
    process.env.AIGE_USER_DIR = path.join(tmp, 'u');
    for (const n of ['a', 'b']) { await fs.mkdir(path.join(tmp, n)); await fs.writeFile(path.join(tmp, n, 'project.json'), '{}'); }
    await addRecent(path.join(tmp, 'a'), 'A');
    await addRecent(path.join(tmp, 'b'), 'B');
    await addRecent(path.join(tmp, 'a'), 'A');
    expect(readRecent().map((r) => r.name)).toEqual(['A', 'B']);
    await fs.rm(path.join(tmp, 'b'), { recursive: true });
    expect(readRecent().map((r) => r.name)).toEqual(['A']);
    delete process.env.AIGE_USER_DIR;
  });
  it('项目名自动编号', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-desk-'));
    expect(nextProjectName(tmp)).toBe('my-game');
    await fs.mkdir(path.join(tmp, 'my-game'));
    expect(nextProjectName(tmp)).toBe('my-game-2');
  });
  it('aige.cmd 用 AIGE.exe 自带的 Node 运行命令行', () => {
    const s = cliShimCmd();
    expect(s).toContain('ELECTRON_RUN_AS_NODE=1');
    expect(s).toContain('engine\\packages\\cli\\dist\\aige.mjs');
  });
  it('命令行参数：--player=<url> 和被 Chromium 插入开关后的两段写法', () => {
    const url = 'http://127.0.0.1:5000/editor/player/index.html?token=t&run=r';
    const isUrl = (v: string) => v.startsWith('http://127.0.0.1');
    expect(argvValue(['AIGE.exe', '--player=' + url], '--player', isUrl)).toBe(url);
    expect(argvValue(['AIGE.exe', '--player', '--allow-file-access-from-files', url], '--player', isUrl)).toBe(url);
    expect(argvValue(['AIGE.exe'], '--player', isUrl)).toBeNull();
  });
  it('解析 aige open 的编辑器地址', () => {
    expect(parseEditorUrl('编辑器地址：http://127.0.0.1:5123/editor/?token=x\n')).toBe('http://127.0.0.1:5123/editor/?token=x');
  });
});

describe('桌面版 aige:// 链接', () => {
  it('从命令行参数里取 aige://open?project= 的项目目录（目录里要有 project.json）', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-desk-'));
    await fs.writeFile(path.join(tmp, 'project.json'), '{}');
    expect(aigeLinkProject(['AIGE.exe', '--allow-file-access', 'aige://open?project=' + encodeURIComponent(tmp)])).toBe(path.resolve(tmp));
    expect(aigeLinkProject(['AIGE.exe', 'aige://open?project=' + encodeURIComponent(os.tmpdir())])).toBeNull();
    expect(aigeLinkProject(['AIGE.exe', '--project', tmp])).toBeNull();
  });
});
