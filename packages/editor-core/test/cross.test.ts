// 三个功能的交叉点（合并后补的测试）：project_validate 接入脚本诊断和资产规范检查、工作流“脚本构建 0 错误”。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createProject, startCore, type CoreServer } from '@aige/editor-core';

const ENGINE = path.resolve(__dirname, '../../..');
const TEMPLATE = path.join(ENGINE, 'templates/blank-3d');

class RpcClient {
  private seq = 0;
  private pending = new Map<number, (m: { result?: unknown; error?: { message: string; data?: { code: string } } }) => void>();
  constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.id !== undefined && this.pending.has(m.id)) { this.pending.get(m.id)!(m); this.pending.delete(m.id); }
    });
  }
  static async connect(port: number, token: string, role: string) {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws?role=' + role + '&token=' + token);
    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    return new RpcClient(ws);
  }
  call<T = any>(method: string, params: unknown = {}): Promise<T> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (m) => (m.error ? reject(Object.assign(new Error(m.error.message), { code: m.error.data?.code })) : resolve(m.result as T)));
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }
}

let tmp: string;
let dir: string;
let core: CoreServer;
let ai: RpcClient;

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-cross-'));
  dir = await createProject({ templateDir: TEMPLATE, dest: path.join(tmp, 'demo'), name: 'demo' });
  core = await startCore({ projectDir: dir, uiDir: path.join(tmp, 'ui'), engineHome: ENGINE, writeSessionFile: false });
  ai = await RpcClient.connect(core.port, core.token, 'mcp');
});

afterAll(async () => {
  ai?.ws.close();
  await core?.stop();
});

describe('交叉点', () => {
  it('project_validate 列出 scripts 和 assets 校验器', async () => {
    const r = await ai.call('project.validate', {});
    const ids = r.available.map((v: { id: string }) => v.id);
    expect(ids).toEqual(expect.arrayContaining(['scenes', 'tables', 'component-rows', 'prefabs', 'scripts', 'assets']));
  });

  it('脚本错误进 project_validate（文件、行:列），修好后消失；工作流“脚本构建 0 错误”跟着变', async () => {
    await fs.mkdir(path.join(dir, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(dir, 'scripts/bad.ts'), "import { defineSystem } from '@aige/sdk';\ndefineSystem({ name: 'Bad', phase: 'logic', update() { const r = Math.random(); void r; } });\n");
    const r = await ai.call('project.validate', { only: ['scripts'] });
    const bad = r.issues.filter((i: any) => i.validator === 'scripts' && i.file === 'scripts/bad.ts' && i.severity === 'error');
    expect(bad.length).toBeGreaterThan(0);
    expect(bad[0].path).toMatch(/^2:\d+$/);
    expect(bad[0].reason).toContain('no-math-random');

    await ai.call('workflow.update', { action: 'goto', stage: 'core-gameplay', reason: '测试' });
    const wf = await ai.call('workflow.status');
    const check = (wf.checks as { id: string; status: string }[]).find((c) => c.id === 'scripts-ok');
    expect(check?.status).toBe('fail');

    await fs.writeFile(path.join(dir, 'scripts/bad.ts'), "import { defineSystem, tables } from '@aige/sdk';\ndefineSystem({ name: 'Good', phase: 'logic', update() { void tables.get('tuning', 'player'); } });\n");
    const r2 = await ai.call('project.validate', { only: ['scripts'] });
    expect(r2.issues.filter((i: any) => i.severity === 'error')).toEqual([]);
    const wf2 = await ai.call('workflow.status');
    expect((wf2.checks as { id: string; status: string }[]).find((c) => c.id === 'scripts-ok')?.status).toBe('pass');
  }, 60000);

  it('资产规范检查不通过的资产进 project_validate', async () => {
    const mod = await import(path.join(ENGINE, 'tools/make-pipeline-assets.mjs').replace(/\\/g, '/').replace(/^([A-Za-z]):/, 'file:///$1:'));
    const src = path.join(tmp, 'spr_icon.png');
    await fs.writeFile(src, mod.png(100, 60));
    await ai.call('asset.import', { paths: [src] });
    await core.project.assets.pipeline.whenIdle();
    const r = await ai.call('project.validate', { only: ['assets'] });
    const items = r.issues.filter((i: any) => i.validator === 'assets' && i.file.endsWith('spr_icon.png'));
    expect(items.some((i: any) => i.severity === 'error')).toBe(true);
    expect(r.errors).toBeGreaterThan(0);
  }, 60000);
});
