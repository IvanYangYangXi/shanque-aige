// node tools/e2e-rules.mjs（先构建）。用真实 MCP、新建项目和无头模拟验证规则与回合模块。
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../packages/cli/bin/aige.mjs', import.meta.url));
const root = await mkdtemp(path.join(os.tmpdir(), 'aige-rules-'));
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
  await assert.rejects(call('project_create', { name: 'flow', modules: ['@aige/mod-missing'] }), /VALIDATION_FAILED/);
  const { path: dir } = await call('project_create', { name: 'flow', modules: ['@aige/mod-turns'] });
  const project = JSON.parse(await readFile(path.join(dir, 'project.json'), 'utf8'));
  assert.equal(project.modules['@aige/mod-rules'], '0.1.0');
  assert.equal(project.modules['@aige/mod-turns'], '0.1.0');

  async function simulate(script, targets) {
    await writeFile(path.join(dir, 'scripts/flow.ts'), script);
    const checked = await call('script_check');
    assert.equal(checked.errors, 0, JSON.stringify(checked.diagnostics));
    let { job } = await call('sim_run', { runs: 12, seed: 1, duration: 3, targets, wait_ms: 30000 });
    for (let i = 0; i < 5 && job.status === 'running'; i++) {
      ({ job } = await call('job_status', { job_id: job.id, wait_ms: 10000 }));
    }
    assert.equal(job.status, 'done', JSON.stringify(job.error));
    assert.equal(job.result.assessment.pass, true, JSON.stringify(job.result.assessment));
    console.log(JSON.stringify(job.result.assessment.checks));
  }

  await simulate(`
import { defineSystem, metrics, events } from '@aige/sdk';
import { turnRules, createMachine } from '@aige/mod-turns';
const book = turnRules(['open', 'close'], 3);
const market = createMachine(book);
defineSystem({
  name: 'Trade', phase: 'logic', query: [],
  update() {
    for (const signal of market.send('next').emitted) events.emit(signal);
  },
});
defineSystem({
  name: 'Report', phase: 'logic', after: ['Trade'], query: [],
  update() {
    for (const event of events.read('round.end')) metrics.count('settlements', 1);
    if (events.read('turns.done').length) metrics.finish('closed');
  },
});
`, [
    { source: 'outcomes', name: 'closed', min: 1 },
    { source: 'totals', name: 'settlements', min: 3, max: 3 },
  ]);

  await simulate(`
import { defineSystem, metrics, rng } from '@aige/sdk';
import { createMachine } from '@aige/mod-rules';
const story = createMachine({
  initial: 'start', states: ['start', 'test', 'exit'], values: { clues: 0 },
  rules: [
    { from: 'start', on: 'search', to: 'start', add: { clues: 1 } },
    { from: 'start', on: 'leave', to: 'test', queue: ['resolve'] },
    { from: 'test', on: 'resolve', when: [{ key: 'clues', min: 1 }], to: 'exit', emit: ['secret'] },
    { from: 'test', on: 'resolve', when: [{ key: 'clues', max: 0 }], to: 'exit', emit: ['ordinary'] },
  ],
});
defineSystem({
  name: 'Story', phase: 'logic', query: [],
  update() {
    const found = rng.next() < 0.5;
    if (found) story.send('search');
    const result = story.send('leave');
    if (result.emitted[0] !== (found ? 'secret' : 'ordinary')) throw new Error('wrong branch');
    metrics.count('steps', result.trace.length);
    metrics.finish(result.emitted[0]!);
  },
});
`, [
    { source: 'outcomes', name: 'secret', min: 0.01 },
    { source: 'outcomes', name: 'ordinary', min: 0.01 },
    { source: 'outcomes', name: 'timeout', max: 0 },
    { source: 'totals', name: 'steps', min: 2, max: 2 },
  ]);
} finally {
  await client.close();
}
