// 旧模板项目（stage=core）读入时归一到 core-gameplay，不再把工作流重置回立项并报「stage 不是已知阶段」。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProject, ProjectService, WorkflowService } from '@aige/editor-core';

const TEMPLATE = path.resolve(__dirname, '../../../templates/blank-3d');
let dir: string, p: ProjectService, file: string;

beforeAll(async () => {
  dir = await createProject({ templateDir: TEMPLATE, dest: path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'aige-wf-alias-')), 'demo'), name: 'demo' });
  p = await ProjectService.open(dir);
  file = path.join(dir, 'design/workflow.json');
  await fs.writeFile(file, JSON.stringify({
    format: 'aige.workflow/1', stage: 'core',
    stages: { concept: { status: 'done' }, core: { status: 'active', checks: { 'scripts-ok': 'pass' } } },
    log: [{ at: '2026-12-13T09:00:00.000Z', action: 'advance', from: 'concept', to: 'core', by: 'ai' }],
  }, null, 2));
});
afterAll(async () => { await p?.close(); });

describe('旧阶段名 core 的兼容', () => {
  it('read() 归一 stage / stages 键 / log，且不给 error', async () => {
    const r = await new WorkflowService(p).read();
    expect(r.error).toBeUndefined();
    expect(r.doc.stage).toBe('core-gameplay');
    expect(r.doc.stages.core).toBeUndefined();
    expect(r.doc.stages['core-gameplay']?.status).toBe('active');
    expect(r.doc.stages['core-gameplay']?.checks?.['scripts-ok']).toBe('pass');
    expect(r.doc.log?.[0]?.to).toBe('core-gameplay');
    // read() 不写盘：文件保持原样，交给下一次 update 的 save() 落地
    expect((JSON.parse(await fs.readFile(file, 'utf8')) as { stage: string }).stage).toBe('core');
  });

  it('status() 停在核心玩法阶段，hints 里没有阶段非法报错', async () => {
    const s = await new WorkflowService(p).status();
    expect(s.stage).toBe('core-gameplay');
    expect(s.error).toBeUndefined();
    expect(s.hints.some((h) => h.includes('不是已知阶段'))).toBe(false);
  });

  it('下一次 workflow_update 把归一结果写回文件，undo 前文本仍是旧文件', async () => {
    const wf = new WorkflowService(p);
    await wf.update({ action: 'confirm', check: 'playtest-confirmed' }, 'ai');
    const doc = JSON.parse(await fs.readFile(file, 'utf8')) as { stage: string; stages: Record<string, unknown> };
    expect(doc.stage).toBe('core-gameplay');
    expect(doc.stages.core).toBeUndefined();
  });
});
