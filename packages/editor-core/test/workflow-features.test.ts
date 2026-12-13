import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProject, ProjectService, WorkflowService, STAGE_DEFS, stageChecksFor } from '@aige/editor-core';
import { validateSimParams } from '../src/handlers/sim';

function ids(template: string) {
  const p = { manifest: { template: { id: template } } } as ProjectService;
  const doc = JSON.parse(readFileSync(path.resolve(__dirname, '../../../templates', template, 'design/workflow.json'), 'utf8'));
  return STAGE_DEFS.flatMap((s) => stageChecksFor(p, s, doc).map((c) => c.id));
}

describe('按玩法配置验收', () => {
  it('通用、塔防和肉鸽使用不同检查，保留质量检查', () => {
    const generic = ids('blank-3d');
    for (const id of ['bot-clear', 'nav-coverage', 'spawn-to-exit', 'sim-balance', 'tables-exist', 'placeholder-ratio', 'level-chain']) expect(generic).not.toContain(id);
    for (const id of ['scripts-ok', 'run-no-errors', 'validate-zero', 'flow-review', 'goal-review', 'assets-no-fail', 'build-ok']) expect(generic).toContain(id);
    expect(ids('tower-defense')).toContain('tables-exist');
    expect(ids('tower-defense')).not.toContain('level-chain');
    expect(ids('roguelike-hades')).toContain('level-chain');
    expect(ids('roguelike-hades')).not.toContain('spawn-to-exit');
  });

  it('保存、确认和撤销使用同一份检查清单', async () => {
    const dest = path.join(await mkdtemp(path.join(os.tmpdir(), 'aige-check-')), 'demo');
    await createProject({ templateDir: path.resolve(__dirname, '../../../templates/blank-3d'), dest, name: 'demo' });
    const project = await ProjectService.open(dest);
    try {
      const wf = new WorkflowService(project);
      await wf.update({ action: 'goto', stage: 'level', reason: '流程测试' }, 'ai');
      expect((await wf.status()).blocking).toEqual(['flow-review']);
      for (const features of [['bad'], ['models', 'models'], null]) {
        await expect(wf.update({ action: 'configure', features, reason: '检查' }, 'ai')).rejects.toThrow(/features/);
      }
      await expect(wf.update({ action: 'configure', features: [] }, 'ai')).rejects.toThrow(/reason/);
      const change = await wf.update({ action: 'configure', features: ['procedural'], reason: '程序化关卡' }, 'ai');
      expect((await new WorkflowService(project).status()).blocking).toEqual(['level-chain']);
      await expect(wf.update({ action: 'confirm', check: 'flow-review' }, 'ai')).rejects.toThrow(/不存在/);
      await project.history.popUndo(change.txn)[0]!.custom!.undo();
      expect((await wf.status()).blocking).toEqual(['flow-review']);
      await wf.update({ action: 'confirm', check: 'flow-review' }, 'ai');
      expect((await wf.status()).blocking).toEqual([]);
    } finally { await project.close(); }
  });

  it('拒绝不合法的验收区间', () => {
    for (const target of [{ source: 'values', name: 'gold' }, { source: 'outcomes', name: 'won', min: 2 },
      { source: 'totals', name: 'moves', min: 5, max: 1 }, { source: 'typo', name: 'x', min: 0 }]) {
      expect(validateSimParams({ targets: [target] }, [])[0]?.path).toBe('targets[0]');
    }
  });
});
