import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addRecentProject, clearLastExit, isLocalOrigin, launcherUrl, loadLauncherConfig, readLastExit, readRecentProjects, writeLastExit } from '@aige/editor-core';
import { Launcher, pingLauncher } from '../src/launcher';
import { uniqueEditor } from '../src/discovery';

it('自动绑定按工程计数，跳过纯后台，多个工程或状态未知时不猜测', () => {
  const a = { name: 'a', path: 'a', running: true, editors: 2 };
  const b = { name: 'b', path: 'b', running: true, editors: 0 };
  expect(uniqueEditor([])).toBeUndefined();
  expect(uniqueEditor([b])).toBeUndefined();
  expect(uniqueEditor([a, b])).toBe('a');
  expect(uniqueEditor([a, { ...b, editors: 1 }])).toBeUndefined();
  expect(uniqueEditor([a, { ...b, editors: null, running: null }])).toBeUndefined();
});

let home: string;
const saved = { ...process.env };
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'aige-launcher-'));
  process.env.AIGE_USER_DIR = home;
  delete process.env.AIGE_LAUNCHER_PORT;
  delete process.env.AIGE_IDLE_EXIT_SEC;
});
afterEach(() => { process.env = { ...saved }; });

const mkProject = (name: string, displayName?: string) => {
  const dir = path.join(home, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'project.json'), JSON.stringify({ name, displayName }));
  return dir;
};

describe('启动器配置', () => {
  it('第一次读取时生成 token，之后读到同一份；环境变量覆盖端口和空闲退出', () => {
    const a = loadLauncherConfig();
    expect(a.port).toBe(7210);
    expect(a.idleExitSec).toBe(900);
    expect(a.token).toMatch(/^[0-9a-f]{32}$/);
    expect(loadLauncherConfig().token).toBe(a.token);
    expect(JSON.parse(readFileSync(path.join(home, 'launcher.json'), 'utf8')).token).toBe(a.token);
    process.env.AIGE_LAUNCHER_PORT = '7311';
    process.env.AIGE_IDLE_EXIT_SEC = '0';
    const b = loadLauncherConfig();
    expect([b.port, b.idleExitSec, b.token]).toEqual([7311, 0, a.token]);
  });
  it('launcher.json 损坏时重新生成', () => {
    writeFileSync(path.join(home, 'launcher.json'), '{坏');
    expect(loadLauncherConfig().token).toMatch(/^[0-9a-f]{32}$/);
  });
  it('本机来源判断', () => {
    for (const o of ['http://127.0.0.1:7210', 'http://localhost', 'http://127.0.0.1']) expect(isLocalOrigin(o)).toBe(true);
    for (const o of ['https://127.0.0.1:7210', 'http://127.0.0.1.evil.com', 'http://evil.com', 'null', 'http://localhost:80/x']) expect(isLocalOrigin(o)).toBe(false);
  });
  it('启动器地址带项目参数', () => {
    expect(launcherUrl(7210)).toBe('http://127.0.0.1:7210/');
    expect(launcherUrl(7210, path.join(home, 'p'))).toBe('http://127.0.0.1:7210/?project=' + encodeURIComponent(path.join(home, 'p')));
  });
  it('最近项目：最新的在前、去重、过滤掉已删除的目录、名字取 displayName', () => {
    const a = mkProject('a', '甲');
    const b = mkProject('b');
    addRecentProject(a);
    addRecentProject(b);
    addRecentProject(a);
    addRecentProject(path.join(home, 'gone'));
    const list = readRecentProjects();
    expect(list.map((r) => r.path)).toEqual([a, b]);
    expect(list[0]!.name).toBe('甲');
    expect(list[1]!.name).toBe('b');
  });
  it('Core 退出原因读写', () => {
    const p = mkProject('c');
    expect(readLastExit(p)).toBeNull();
    writeLastExit(p, 'stopped', 123);
    expect(readLastExit(p)).toMatchObject({ reason: 'stopped', pid: 123 });
    clearLastExit(p);
    expect(readLastExit(p)).toBeNull();
  });
});

describe('启动器 HTTP 服务', () => {
  const req = async (port: number, p: string, init: RequestInit = {}) => { const r = await fetch('http://127.0.0.1:' + port + p, init); return { status: r.status, headers: r.headers, body: await r.text() }; };
  it('同一端口只有一个托管；校验 Origin、token 和项目目录', async () => {
    const port = 7400 + Math.floor(Math.random() * 400);
    const a = new Launcher({ cliPath: 'x', host: 'cli', version: 't', port });
    const b = new Launcher({ cliPath: 'x', host: 'mcp', version: 't', port });
    try {
      expect(await a.tryHost()).toBe('hosting');
      expect(await b.tryHost()).toBe('other-launcher');
      expect((await pingLauncher(port))?.host).toBe('cli');
      const token = loadLauncherConfig().token;
      expect((await req(port, '/api/projects')).status).toBe(401);
      expect((await req(port, '/api/projects', { headers: { 'x-aige-launcher-token': token } })).status).toBe(200);
      const evil = await req(port, '/api/projects', { headers: { 'x-aige-launcher-token': token, origin: 'https://evil.example' } });
      expect(evil.status).toBe(403);
      expect(evil.headers.get('access-control-allow-origin')).toBeNull();
      const local = await req(port, '/api/projects', { headers: { 'x-aige-launcher-token': token, origin: 'http://127.0.0.1:5555' } });
      expect(local.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:5555');
      const notProject = await req(port, '/api/start', { method: 'POST', headers: { 'x-aige-launcher-token': token }, body: JSON.stringify({ project: home }) });
      expect(notProject.status).toBe(404);
      const relative = await req(port, '/api/start', { method: 'POST', headers: { 'x-aige-launcher-token': token }, body: JSON.stringify({ project: 'rel/dir' }) });
      expect(relative.status).toBe(400);
      const page = await req(port, '/');
      expect(page.body).toContain('山雀 AIGE · 启动器');
      expect(page.body).toContain(token);
      a.close();
      expect(await b.tryHost()).toBe('hosting'); // 托管者退出后接手
    } finally { a.close(); b.close(); }
  });
});
