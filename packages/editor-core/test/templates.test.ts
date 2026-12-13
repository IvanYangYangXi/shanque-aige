// 模板自带的工作流状态必须和引擎的阶段定义一致（新建项目即报「stage 不是已知阶段」的回归防护）。
import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { STAGE_DEFS } from '@aige/editor-core';

const TEMPLATES = path.resolve(__dirname, '../../../templates');
const ids = new Set(STAGE_DEFS.map((s) => s.id));

describe('模板 design/workflow.json', () => {
  it('每个模板的 stage / stages 键都是已知阶段，当前阶段标为 active', async () => {
    const dirs = (await fs.readdir(TEMPLATES, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
    expect(dirs.length).toBeGreaterThan(0);
    for (const name of dirs) {
      const file = path.join(TEMPLATES, name, 'design/workflow.json');
      const doc = JSON.parse(await fs.readFile(file, 'utf8')) as { format: string; stage: string; stages: Record<string, { status: string }> };
      expect(doc.format, name).toBe('aige.workflow/1');
      expect(ids.has(doc.stage), name + ' 的 stage=' + doc.stage + ' 不是 ' + [...ids].join(' / ')).toBe(true);
      for (const key of Object.keys(doc.stages)) expect(ids.has(key), name + ' 的 stages.' + key).toBe(true);
      expect(doc.stages[doc.stage]?.status, name + ' 当前阶段应为 active').toBe('active');
    }
  });
});
