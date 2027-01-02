// skills 车道 e2e：用真实 MCP（stdio）核对技能里写的工具行为（docs/开发报告/skills.md）。
// 用法：node tools/e2e-skills.mjs [--root <项目父目录>]（默认 wt/projects-skills；不需要编辑器页面）
// 核对项：server instructions、sdk_docs 四个 topic 的内容完整性、project_status 的工作流字段、
// 技能里写到的错误码（NOT_RUNNING、VALIDATION_FAILED、CONFIRM_REQUIRED、NOT_FOUND）、asset_manage presets、
// workflow_update 人工确认、tiers.md 和引擎档位实现一致、check-skills-tools 0 错误。
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { createHash } from 'node:crypto';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { root: { type: 'string' } } });
const root = path.resolve(values.root ?? path.join(engine, '..', 'projects-skills'));
await fs.mkdir(root, { recursive: true });
let failures = 0, passes = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (cond) passes++; else failures++; };

const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', root], stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-skills', version: '0.1.0' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return JSON.parse(r.content.find((c) => c.type === 'text')?.text ?? '{}');
};

console.log('1. 工具清单和 instructions');
const tools = (await client.listTools()).tools;
const byName = new Map(tools.map((t) => [t.name, t]));
check(tools.length >= 35, 'listTools ' + tools.length + ' 个工具');
const instr = client.getInstructions() ?? '';
for (const k of ['project_status', 'hints.next', 'workflow_update', 'scene_manage', 'table_write', 'project_validate', 'dry_run', 'run_control', 'job_status', 'project_build', 'scriptErrors']) check(instr.includes(k), 'instructions 提到 ' + k);
check(/scriptErrors/.test(byName.get('run_observe').description), 'run_observe 描述写了 scriptErrors');
check(/独立/.test(byName.get('run_stop').description) && /独立运行时/.test(byName.get('run_control').description), 'run_stop / run_control 描述覆盖独立运行时');
check(/tables/.test(byName.get('sdk_docs').description), 'sdk_docs 描述列出 tables 等运行时 API');

console.log('2. 新建项目，sdk_docs 四个 topic');
for (const k of ['skill_list', 'skill_search', 'skill_read'])
  check(instr.includes(k) && byName.get(k)?.annotations.readOnlyHint, '免安装入口 ' + k);
const request = (method, params = {}) => client.request({ method, params: {
  _meta: {'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': {name: 'test', version: '1'}, 'io.modelcontextprotocol/clientCapabilities': {}},
  ...params,
}}, ResultSchema);
const capability = 'io.modelcontextprotocol/skills';
check(client.getServerCapabilities().extensions?.[capability] &&
  (await request('server/discover')).capabilities.extensions[capability], '两种发现方式均声明 MCP Skills');
const native = (await request('skills/list')).skills;
const manifest = JSON.parse(await fs.readFile(path.join(engine, 'skills/skills.json'), 'utf8'));
const catalog = await call('skill_list');
check(!catalog.warnings && native.length === manifest.skills.length &&
  catalog.data.total === native.length && catalog.data.version === manifest.version, '未绑定项目时使用引擎目录');
const listing = (await client.listResources()).resources;
let verified = 0;
for (const skill of native) {
  const info = (await request('skills/get', {uri:skill.uri})).skill;
  if (JSON.stringify(info) !== JSON.stringify(skill)) break;
  for (const resource of info.resources) {
    const {uri, size, digest} = resource;
    const text = (await client.readResource({uri})).contents[0].text;
    const file = uri.slice(info.uri.lastIndexOf('/')+1);
    const viaTool = await call('skill_read', {name: info.frontmatter.name, file});
    if (text === viaTool.data?.text && Buffer.byteLength(text) === size && listing.some(r=>r.uri===uri)
        && 'sha256:' + createHash('sha256').update(text).digest('hex') === digest) verified++;
  }
}
check(verified === listing.length && verified > native.length, '逐文件核对工具、资源、长度和摘要 ' + verified);
check((await call('skill_search', {query:'有点无聊，不好玩'})).data.items[0].name==='aige-playability', '从诉求定位玩法诊断');
const forest = (await call('skill_search', {query:'森林地图、隐藏道路和宝箱'})).data.items.map(i=>i.name);
check(['aige-terrain','aige-design-shortcut','aige-design-surprise'].every(n=>forest.includes(n)), '跨岗位匹配');
check((await call('skill_list',{role:'Art',category:'地编'})).data.total===1, '双语分类筛选');
const chapter = await call('skill_read',{name:'aige-guide',file:'references/world.md',section:'先确定对象和范围'});
check(chapter.data.text.startsWith('## 先确定') && !chapter.data.text.includes('## 道路和独立曲线'), '只读取目标章节');
for (const file of ['../skills.json','..\\skills.json','references/../../package.json','C:/Windows/win.ini','references/missing.md']) {
  check((await call('skill_read',{name:'aige-guide',file})).error?.code === 'NOT_FOUND', '拒绝未登记文件 ' + file);
}
const badUri = 'skill://shanque/aige-guide/%2e%2e/skills.json';
check(await request('skills/get',{uri:badUri}).then(()=>false,e=>e.code===-32602), '拒绝未知技能 URI');
check(await client.readResource({uri:badUri}).then(()=>false,e=>e.code===-32002), '拒绝未知资源 URI');
const name = 'skills-e2e-' + Date.now().toString(36);
const created = await call('project_create', { name, displayName: 'skills e2e' });
check(created.ok, 'project_create ' + (created.data?.path ?? JSON.stringify(created.error)));
const sdk = await call('sdk_docs', { topic: 'sdk' });
const md = sdk.data?.markdown ?? '';
for (const k of ['defineComponent', 'defineSystem', 'tables.get', 'evalCurve', 'audio.play', 'ui.cards', 'save.get', 'physics.raycast', 'scene.load', 'animation.setParam', 'shake(strength', 'perf.tier', 'navigation.findPath', 'regions.onEnter', 'debug.watch', 'Math.random', '当前项目的输入动作']) check(md.includes(k), 'sdk_docs(sdk) 含 ' + k);
const comps = await call('sdk_docs', { topic: 'components' });
const cm = JSON.stringify(comps.data ?? {});
for (const k of ['Transform', 'SkyLight', 'CharacterController', 'CameraFollow', 'RegionVolume', 'Animator', 'AudioSource']) check(cm.includes(k), 'sdk_docs(components) 含 ' + k);
const mats = await call('sdk_docs', { topic: 'materials' });
const mm = mats.data?.markdown ?? '';
check(/\| tiers \|/.test(mm) && /T0 去掉 clearcoat/.test(mm), 'sdk_docs(materials) 写了 tiers 覆盖和默认降级规则');
check(/rim/.test(mm) && /dither/.test(mm), 'sdk_docs(materials) 含 rim 特性和 dither 透明模式');
const se = await call('sdk_docs', { topic: 'scene_edit' });
check(/instantiate/.test(se.data?.markdown ?? ''), 'sdk_docs(scene_edit) 含 instantiate（预制体）');

console.log('3. project_status 的工作流字段（aige-guide 第 3 节、stages.md）');
const st = await call('project_status');
check(st.data.agentLibrary?.recommended?.includes('aige-playability'), '按工程阶段推荐');
const pluginName = 'mod-levelkit-routes';
for (const op of ['add','remove']) {
  const args = { [op]: ['@aige/mod-levelkit'] };
  const plan = await call('module_manage', {action:'preview', ...args});
  const applied = await call('module_manage', {action:'apply', ...args, token:plan.data?.token});
  const read = await call('skill_read', {name:pluginName});
  const listed = (await request('skills/list')).skills.some(s=>s.frontmatter.name === pluginName);
  check(applied.ok && read.ok === (op==='add') && listed === read.ok, '插件指引同步 ' + op);
}
const wf = st.data?.workflow;
check(wf?.stage === 'concept', '新项目在 concept 阶段');
const c0 = wf?.checks?.[0];
check(c0 && ['id', 'label', 'manual', 'status'].every((k) => k in c0), 'checks 每项有 id、label、manual、status');
const manual = wf?.checks?.find((c) => c.manual);
check(manual?.status === 'pending' && manual.id === 'concept-confirmed', '人工项 status 为 pending（' + manual?.id + '）');
check(Array.isArray(st.hints?.next) && st.hints.next.length > 0, 'hints.next 非空');
const stagesJson = JSON.parse(await fs.readFile(path.join(engine, 'packages/editor-core/src/workflow-stages.json'), 'utf8'));
const stagesMd = await fs.readFile(path.join(engine, 'skills/aige-guide/references/stages.md'), 'utf8');
const allIds = stagesJson.stages.flatMap((s) => s.checks.map((c) => c.id));
const missing = allIds.filter((id) => !stagesMd.includes('| ' + id + ' |'));
check(missing.length === 0, 'stages.md 列出 workflow-stages.json 的全部 ' + allIds.length + ' 个检查项' + (missing.length ? '，缺 ' + missing.join('、') : ''));
const conf = await call('workflow_update', { action: 'confirm', check: 'concept-confirmed' });
check(conf.ok && typeof conf.txn === 'string', 'workflow_update confirm 成功并返回 txn');
const adv = await call('workflow_update', { action: 'advance' });
check(!adv.ok && adv.error?.code === 'VALIDATION_FAILED' && adv.error.details?.some((d) => d.path === 'concept-doc'), '检查没通过时 advance 返回 VALIDATION_FAILED，details 指出 concept-doc');

console.log('4. 技能里写到的错误码');
const ri = await call('run_input', { steps: [{ do: 'wait', seconds: 0.1 }] });
check(ri.error?.code === 'NOT_RUNNING', 'run_input 没运行 → NOT_RUNNING');
const rc = await call('run_control', { pause: true });
check(rc.error?.code === 'NOT_RUNNING', 'run_control 没运行 → NOT_RUNNING');
const re = await call('run_eval', { expr: '1' });
check(re.error?.code === 'NOT_RUNNING', 'run_eval 没运行 → NOT_RUNNING');
const nf = await call('asset_info', { guid: 'a_00000000000000000000000000' });
check(nf.error?.code === 'NOT_FOUND', 'asset_info 不存在的 GUID → NOT_FOUND');
const del = await call('scene_manage', { action: 'create', path: 'tmp-del' });
const del1 = await call('scene_manage', { action: 'delete', path: 'tmp-del' });
check(del.ok && del1.error?.code === 'CONFIRM_REQUIRED', 'scene_manage delete 不带 confirm → CONFIRM_REQUIRED');
const vf = await call('scene_edit', { label: 'bad', ops: [{ op: 'create', name: 'X', components: { Primitive: { shape: 'pyramid' } } }] });
check(vf.error?.code === 'VALIDATION_FAILED' && vf.error.details?.length > 0, 'scene_edit 非法字段 → VALIDATION_FAILED 带 details');

console.log('5. aige-assets 的预设表');
const pr = await call('asset_manage', { action: 'presets' });
const prText = JSON.stringify(pr.data ?? {});
check(['character', 'building', 'prop', 'tile', 'foliage', 'sprite', 'ui'].every((k) => prText.includes('"' + k + '"')), 'asset_manage presets 含 7 个默认预设');
const assetsMd = await fs.readFile(path.join(engine, 'skills/aige-assets/SKILL.md'), 'utf8');
for (const k of ['ch_', 'bld_', 'prop_', 'tile_', 'fol_', 'spr_', 'ui_']) check(prText.includes(k) && assetsMd.includes(k), '前缀 ' + k + ' 在引擎和技能里一致');

console.log('6. tiers.md 和引擎实现一致');
const perfSrc = await fs.readFile(path.join(engine, 'packages/runtime/src/perf.ts'), 'utf8');
const tiersMd = await fs.readFile(path.join(engine, 'skills/aige-render-perf/references/tiers.md'), 'utf8');
const budgets = [...perfSrc.matchAll(/budget: \{ drawCalls: (\d+), triangles: ([\d_]+), textureMB: (\d+), p99Ms: (\d+) \}/g)].map((m) => m.slice(1).map((x) => Number(x.replace(/_/g, ''))));
const dcRow = tiersMd.split('\n').find((l) => l.startsWith('| Draw Call'));
check(budgets.length === 4 && budgets.every((b, i) => dcRow.split('|')[i + 2].includes(String(b[0]))), 'Draw Call 预算一致（' + budgets.map((b) => b[0]).join('/') + '）');
const p99Row = tiersMd.split('\n').find((l) => l.startsWith('| P99'));
check(budgets.every((b, i) => p99Row.split('|')[i + 2].includes(String(b[3]))), 'P99 帧时间预算一致');
const dens = [...perfSrc.matchAll(/vegetationDensity: ([\d.]+)/g)].map((m) => Number(m[1]));
const densRow = tiersMd.split('\n').find((l) => l.startsWith('| 植被密度倍率'));
check(dens.length === 4 && dens.every((d, i) => Number(densRow.split('|')[i + 2]) === d), '植被密度倍率一致（' + dens.join('/') + '）');
const playSrc = await fs.readFile(path.join(engine, 'packages/runtime/src/play-runtime.ts'), 'utf8');
const postSrc = await fs.readFile(path.join(engine, 'packages/runtime/src/post.ts'), 'utf8');
const aaRow = tiersMd.split('\n').find(l => l.startsWith('| 抗锯齿'))?.split('|').map(x => x.trim());
check(/T3: \{[^\n]*aa: 'taa'/.test(perfSrc) && /aa: s\.aa,/.test(playSrc)
  && /T2: \{[^\n]*aa: 'smaa'/.test(perfSrc)
  && /color = traa\(.*getTextureNode\('velocity'\)/.test(postSrc)
  && postSrc.includes('p.outputNode = color') && postSrc.includes('this.grade.output(color)')
  && aaRow?.[4] === 'SMAA' && aaRow?.[5]?.includes('TRAA') && aaRow[5].includes('velocity'),
  'T2 保持 SMAA，T3 按运行时实现标注 TRAA 与速度缓冲');

console.log('7. check-skills-tools');
let out = '';
try { out = execFileSync(process.execPath, [path.join(engine, 'tools/check-skills-tools.mjs')], { encoding: 'utf8' }); } catch (e) { out = String(e.stdout ?? e); }
check(/✓ 技能里的工具名和参数都和 MCP 一致/.test(out), 'check-skills-tools 0 错误');
console.log(out.trim().split('\n').map((l) => '    ' + l).join('\n'));

await client.close();
console.log(failures ? '✕ 失败 ' + failures + ' 项（通过 ' + passes + ' 项）' : '✓ 全部通过，通过 ' + passes + ' 项');
process.exit(failures ? 1 : 0);
