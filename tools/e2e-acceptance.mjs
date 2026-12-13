// node tools/e2e-acceptance.mjs（先构建）。用真实 MCP、新建项目和无头模拟验证非战斗规则。
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../packages/cli/bin/aige.mjs', import.meta.url));
const root = await mkdtemp(path.join(os.tmpdir(), 'aige-accept-'));
const client = new Client({ name: 'aige-acceptance', version: '1.0.0' });
const transport = new StdioClientTransport({ env: { AIGE_NO_LAUNCHER: '1' }, command: process.execPath, args: [cli, 'mcp', '--projects-root', root] });
const call = async (name, args = {}) => {
  const response = await client.callTool({ name, arguments: args }, undefined, { timeout: 90000 });
  const result = JSON.parse(response.content.find((c) => c.type === 'text').text);
  assert.ok(result.ok, name + ' ' + JSON.stringify(result.error));
  return result.data;
};

try {
  await client.connect(transport);
  const { path: dir } = await call('project_create', { name: 'market', template: 'blank-3d' });
  assert.deepEqual((await call('project_status')).workflow.features, []);
  const configured = await call('workflow_update', { action: 'configure', features: ['tables'], reason: '货物配表' });
  assert.deepEqual(configured.features, ['tables']);
  const level = await call('workflow_update', { action: 'goto', stage: 'level', reason: '核对流程检查项' });
  assert.deepEqual(level.blocking, ['flow-review']);
  await writeFile(path.join(dir, 'scripts/market.ts'), `
import { defineSystem, metrics, rng } from '@aige/sdk';
let cash = 50;
let day = 0;
defineSystem({
  name: 'Settle', phase: 'logic', query: [],
  update() {
    const sold = rng.int(1, 3);
    cash += sold * 3 - 4;
    metrics.count('days', 1);
    if (++day === 5) {
      metrics.set('cash', cash);
      metrics.finish('settled');
    }
  },
});
`);
  const checked = await call('script_check');
  assert.equal(checked.errors, 0, JSON.stringify(checked.diagnostics));
  const run = async (targets, options = {}) => {
    let { job } = await call('sim_run', { runs: 12, seed: 1, duration: 5, ...options, targets, wait_ms: 30000 });
    for (let i = 0; i < 4 && job.status === 'running'; i++) {
      ({ job } = await call('job_status', { job_id: job.id, wait_ms: 10000 }));
    }
    assert.equal(job.status, 'done', JSON.stringify(job.error));
    const saved = JSON.parse(await readFile(path.join(dir, job.result.report), 'utf8'));
    assert.deepEqual(saved.assessment, job.result.assessment);
    return job.result.assessment;
  };
  const good = await run([
    { source: 'values', name: 'cash', min: 40, max: 80 },
    { source: 'outcomes', name: 'timeout', max: 0 },
    { source: 'outcomes', name: 'settled', min: 1 },
    { source: 'totals', name: 'days', min: 5, max: 5 },
  ]);
  assert.equal(good.pass, true, JSON.stringify(good));
  const bad = await run([{ source: 'values', name: 'cash', min: 1000 }]);
  assert.equal(bad.pass, false);
  assert.equal(bad.checks[0].actual, good.checks[0].actual);
  console.log('经营项目，12 局固定种子复测通过', JSON.stringify(good));

  // 在同一个项目里切换到种子生成的转盘规则，验证新目标不依赖上一个脚本。
  const puzzle = await call('workflow_update', { action: 'configure', features: ['procedural'], reason: '种子生成转盘初始位置' });
  assert.deepEqual(puzzle.blocking, ['level-chain']);
  await writeFile(path.join(dir, 'scripts/market.ts'), `
import { defineBot, defineSystem, input, metrics, rng } from '@aige/sdk';
let dial = -1;
defineBot({ name: 'pathfinder', think(bot) { bot.press('interact'); } });
defineSystem({
  name: 'Dial', phase: 'logic', query: [],
  update() {
    if (dial < 0) dial = rng.int(0, 7);
    if (!input.pressed('interact')) return;
    dial = (dial + 1) % 8;
    metrics.count('moves', 1);
    if (dial === 0) metrics.finish('complete');
  },
});
`);
  const second = await call('script_check');
  assert.equal(second.errors, 0, JSON.stringify(second.diagnostics));
  await assert.rejects(call('sim_run', { action: 'bots', runs: 30 }), /VALIDATION_FAILED/);
  const result = await run([
    { source: 'outcomes', name: 'complete', min: 0.9 },
    { source: 'totals', name: 'moves', max: 16 },
    { source: 'outcomes', name: 'timeout', max: 0 },
  ], { runs: 30, bot: { name: 'pathfinder' } });
  assert.equal(result.pass, true, JSON.stringify(result));
  console.log('解谜规则，30 局通过', JSON.stringify(result));
} finally {
  await client.close();
}
