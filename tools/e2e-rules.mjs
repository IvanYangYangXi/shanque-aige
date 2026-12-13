// node tools/e2e-rules.mjs（先构建）。用真实 MCP、新建项目和无头模拟验证规则与回合模块。
// 可选 --playwright <playwright-core 目录> 追加 Edge 交互回归。
import { createRequire } from 'node:module';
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
  const { path: dir, url } = await call('project_create', { name: 'flow', modules: ['@aige/mod-turns'] });
  const project = JSON.parse(await readFile(path.join(dir, 'project.json'), 'utf8'));
  assert.equal(project.modules['@aige/mod-rules'], '0.1.0');
  assert.equal(project.modules['@aige/mod-turns'], '0.1.0');

  if (process.argv.includes('--playwright')) {
    const { chromium } = createRequire(import.meta.url)(path.resolve(process.argv[process.argv.indexOf('--playwright') + 1]));
    const browser = await chromium.launch({ channel:'msedge', headless:true, args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
    try {
      const page = await browser.newPage({ viewport:{width:1480,height:940} });
      await page.addInitScript(() => localStorage.setItem('aige.onboarding.v1','done'));
      await page.goto(url);
      const click = (text) => page.getByText(text,{exact:true}).filter({visible:true}).first().click();
      await click('模块');
      await page.getByPlaceholder('搜索名称或功能').fill('mod-kit');
      await page.locator('dialog input[type=checkbox]').check();
      await click('预览变更');
      await page.getByText(/添加.*mod-kit/).first().waitFor();
      await click('关闭');
      await click('规则图');
      await click('编辑规则图');
      await click('启动');
      await click('补充');
      await click('启动');
      const trace = await page.locator('dialog[open]').innerText();
      assert.match(trace,/条件不足/);
      assert.match(trace,/energy=0.*通知 ready/);
      await click('退一步');
      assert.doesNotMatch(await page.locator('dialog[open]').innerText(),/通知 ready/);
      await click('保存到实体');
      await page.getByText('已保存，可撤销').waitFor();
      await call('editor_undo',{});
      console.log('Edge: module preview, rule trace, step back, save and undo passed');
    } finally { await browser.close(); }
  }

  const add = ['@aige/mod-kit'];
  const plan = await call('module_manage', { action: 'preview', add });
  assert.deepEqual(plan.added, add);
  assert.deepEqual(plan.conflicts, []);
  await call('module_manage', { action: 'apply', add, token: plan.token });
  assert.equal((await call('module_manage', { action: 'list' })).current[add[0]], '0.1.0');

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

  await simulate(`
import { defineSystem, metrics, events } from '@aige/sdk';
import { createSession, replay } from '@aige/mod-rules';
const book = { initial:'a', states:['a','b'], rules:[{from:'a',to:'b',on:'go',emit:['ok']}] };
let id = '';
defineSystem({
  name:'Trigger', phase:'logic', before:['Rules.Dispatch'], query:[],
  update({ world }) {
    if (!id) {
      id = world.spawn({name:'Gate',components:{RuleFlow:{book:JSON.stringify(book),snapshot:''}}}).id;
      return;
    }
    events.emit('rules.send',{id,event:'go'});
  },
});
defineSystem({
  name:'Check', phase:'logic', after:['Rules.Dispatch'], query:[],
  update() {
    for (const msg of events.read<{id:string;signal:string;state:string}>('rules.output')) {
      const session = createSession(book);
      session.dispatch({kind:'after',event:'go',id:'alarm',delay:2});
      session.dispatch({kind:'advance',ticks:2});
      if (msg.id === id && msg.signal === 'ok' && replay(book,session.recording()).snapshot.state === msg.state) metrics.finish('passed');
    }
  },
});
`, [{source:'outcomes',name:'passed',min:1}]);

  for (const [mode, operation] of [
    ['cards', "const played = play(draw(shuffle(['ore','ore'], 9)),0,bag,{coin:1},{ore:1}); const b = place({width:1,height:1,cells:{}},played.card,0,0); if (b.cells['0,0'] === 'ore') bag = played.bag;"],
    ['market', "const catalog = draw(shuffle(['ore','ore'], 2)); bag = exchange(bag,{coin:1},{[catalog.hand[0]!]:1});"],
    ['puzzle', "const b = place(place({width:2,height:1,cells:{}},'key',0,0),'key',1,0); if (b.cells['1,0']) bag = exchange(bag,{coin:1},{ore:1});"],
    ['story', "bag = choose({a:[{id:'ask',text:'Ask',to:'b',grant:{ore:1}}],b:[]},{node:'a',tags:[],bag,completed:[]},'ask').bag;"],
  ]) {
    await simulate(`
import { defineSystem, metrics } from '@aige/sdk';
import { exchange, draw, shuffle, play, place, attribute, choose, options, tally } from '@aige/mod-kit';
defineSystem({
  name:'Demo', phase:'logic', query:[],
  update() {
    let bag: Record<string,number> = {coin:1};
    ${operation}
    const story = {a:[{id:'pay',text:'Collect',to:'a',cost:{ore:1},tags:['paid'],complete:'first'}]};
    const p = choose(story,{node:'a',tags:[],bag,completed:[]},'pay');
    const score = attribute(1,p.tags,[{id:'bonus',tags:['paid'],factor:2}]);
    if (p.bag.ore === 0 && !options(story,p).length && tally(0,score,2,0).outcome === 'win') metrics.finish('${mode}');
  },
});
`, [{source:'outcomes',name:mode,min:1}]);
  }
  // 轻量模型第三版。仅判定胜负会漏掉初始币多发的问题。
  await simulate(`
import { defineSystem, metrics } from '@aige/sdk';
import { exchange, draw, shuffle, play, tally } from '@aige/mod-kit';
function trial() {
  const bag = exchange({ coin: 2 }, { coin: 2 }, { ticket: 1 });
  if (bag.coin !== 0) throw new Error('币余额应为零');
  const deal = draw(shuffle(['star'], 7), 1);
  const result = play(deal, 0, bag, { ticket: 1 }, { fruit: 3 });
  return tally(0, result.bag.fruit, 3, 0);
}
defineSystem({
  name:'Trial', phase:'logic', query:[],
  update() {
    const result = trial();
    metrics.count('score', result.score);
    metrics.finish(result.outcome);
  },
});
`, [{source:'outcomes',name:'win',min:1},{source:'totals',name:'score',min:3,max:3}]);

  // 直接从创作指引读取示例，避免文档和实际 API 漂移。
  const guide = await readFile(new URL('../skills/aige-scripting/references/rules.md', import.meta.url), 'utf8');
  const example = guide.split(/\x60\x60\x60ts\r?\n/).find((block) => block.startsWith('import ') && block.split('\n')[0].includes('@aige/mod-kit'));
  assert.ok(example, '缺少组合玩法示例');
  const [imports, ...body] = example.split('\x60\x60\x60')[0].split('\n');
  await simulate(`
import { defineSystem, metrics } from '@aige/sdk';
${imports}
defineSystem({
  name:'Guide', phase:'logic', query:[],
  update() {
    ${body.join('\n')}
    metrics.count('score', end.score);
    metrics.finish(end.outcome);
  },
});
`, [{source:'outcomes',name:'win',min:1},{source:'totals',name:'score',min:4,max:4}]);
} finally {
  await client.close();
  // 仅结束本次临时项目创建的独立 Core，避免连续运行保留服务进程。
  try {
    const session = JSON.parse(await readFile(path.join(root, 'flow/.aige/session.json'), 'utf8'));
    if (Number.isSafeInteger(session.pid) && session.pid > 1) process.kill(session.pid);
  } catch (e) {
    if (!['ENOENT', 'ESRCH'].includes(e.code)) throw e;
  }
}
