// M1 验收自测：通过真实的 MCP（stdio）走一遍“新建 → 摆 10 个物体 → 撤销 → 外部改文件自动重载 → 运行截图”。
// 用法：
//   node tools/e2e-m1.mjs setup --root <项目父目录> --name <项目名>   # 第 1 段：不需要编辑器页面
//   （把输出的 url 打开到预览面板）
//   node tools/e2e-m1.mjs play --project <项目目录>                   # 第 2 段：运行 + 截图
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values, positionals } = parseArgs({ allowPositionals: true, options: { root: { type: 'string' }, name: { type: 'string' }, project: { type: 'string' } } });
const phase = positionals[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (!cond) failures++; };

async function connect(args) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', ...args], stderr: 'ignore' });
  const client = new Client({ name: 'aige-e2e', version: '0.1.0' });
  await client.connect(transport);
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = r.content.find((c) => c.type === 'text')?.text ?? '{}';
    const body = JSON.parse(text);
    body.images = r.content.filter((c) => c.type === 'image');
    return body;
  };
  return { client, call };
}

if (phase === 'setup') {
  const root = path.resolve(values.root ?? '.');
  const name = values.name ?? 'm1-demo';
  const { client, call } = await connect(['--projects-root', root]);
  const tools = (await client.listTools()).tools.map((t) => t.name);
  console.log('MCP 工具（' + tools.length + '）：' + tools.join(', '));

  console.log('1. 新建空白项目');
  const created = await call('project_create', { name, displayName: 'M1 验收' });
  check(created.ok, 'project_create ok：' + (created.data?.path ?? JSON.stringify(created.error)));
  if (!created.ok) process.exit(1);
  const dir = created.data.path;

  console.log('2. 通过 MCP 摆放 10 个物体');
  const colors = ['#e76f51', '#f4a261', '#e9c46a', '#2a9d8f', '#264653', '#8ab17d', '#6d597a', '#b56576', '#457b9d', '#e63946'];
  const shapes = ['box', 'sphere', 'cylinder', 'capsule', 'cone'];
  const ops = colors.map((color, i) => {
    const shape = shapes[i % shapes.length];
    const h = shape === 'capsule' ? 2 : 1;
    const angle = (i / 10) * Math.PI * 2;
    return {
      op: 'create', name: 'Prop_' + i,
      components: {
        Transform: { pos: [Math.cos(angle) * 5, i < 5 ? h / 2 : 3 + i * 0.6, Math.sin(angle) * 5], rot: [0, i * 36, 0] },
        Primitive: { shape, size: [1, h, 1], color },
        ...(i >= 5 ? { RigidBody: { type: 'dynamic' }, Collider: {} } : {}),
      },
    };
  });
  const edit = await call('scene_edit', { label: '摆放 10 个物体', ops });
  check(edit.ok && edit.data.changed.length === 10, 'scene_edit 创建 10 个实体，txn=' + edit.txn);
  const q = await call('scene_query', { nameContains: 'Prop_', fields: ['name'] });
  check(q.data?.total === 10, 'scene_query 查到 10 个');

  console.log('3. 撤销 AI 的操作，再重做');
  const hist = await call('editor_undo', { action: 'list' });
  check(hist.data.items.at(-1).label === 'AI：摆放 10 个物体', '撤销历史里标记为“AI：摆放 10 个物体”');
  await call('editor_undo', { action: 'undo', txn: edit.txn });
  const q2 = await call('scene_query', { nameContains: 'Prop_', fields: ['name'] });
  check(q2.data.total === 0, '撤销后 0 个');
  await sleep(500);
  let disk = JSON.parse(await fs.readFile(path.join(dir, 'scenes/main.scene.json'), 'utf8'));
  check(!disk.entities.some((e) => e.name.startsWith('Prop_')), '撤销结果已写盘');
  await call('editor_undo', { action: 'redo' });
  await sleep(500);
  disk = JSON.parse(await fs.readFile(path.join(dir, 'scenes/main.scene.json'), 'utf8'));
  check(disk.entities.filter((e) => e.name.startsWith('Prop_')).length === 10, '重做后 10 个，已写盘');

  console.log('4. 外部改文件 → Core 自动重载');
  const target = disk.entities.find((e) => e.name === 'Prop_0');
  target.name = 'Prop_0_外部改名';
  target.components.Primitive.color = '#ffffff';
  await fs.writeFile(path.join(dir, 'scenes/main.scene.json'), JSON.stringify(disk, null, 2) + '\n');
  let found = 0;
  for (let i = 0; i < 30 && !found; i++) { await sleep(100); found = (await call('scene_query', { name: 'Prop_0_外部改名' })).data.total; }
  check(found === 1, '外部改名被 Core 重载');
  const hist2 = await call('editor_undo', { action: 'list' });
  check(hist2.data.items.at(-1).source === 'external', '外部修改记为可撤销的“外部修改”事务');

  console.log('5. 没有编辑器页面时运行/截图的错误提示');
  const st = await call('project_status');
  check(st.ok && st.data.activeScene.entities === 14, 'project_status：场景实体 14 个');
  const obs = await call('run_observe', { screenshot: true });
  check(!obs.ok && obs.error.code === 'EDITOR_UNAVAILABLE', '未打开编辑器时返回 EDITOR_UNAVAILABLE（' + (obs.error?.message ?? '') + '）');

  const open = await call('project_open', { path: dir });
  console.log('\n编辑器地址：' + open.data.url);
  console.log('项目目录：' + dir);
  await client.close();
} else if (phase === 'play') {
  const dir = path.resolve(values.project);
  const { client, call } = await connect(['--project', dir]);
  const st = await call('project_status');
  check(st.data.editors > 0, '编辑器页面已连接（' + st.data.editors + ' 个）');
  const v = await call('editor_view', { camera: 'topdown', screenshot: true });
  check(v.ok && v.images.length === 1, '编辑器截图：' + (v.data?.screenshot?.absPath ?? JSON.stringify(v.error)));
  if (v.images[0]) await fs.writeFile(path.join(dir, '.aige', 'e2e-editor.png'), Buffer.from(v.images[0].data, 'base64'));
  const run = await call('run_start', {});
  check(run.ok, 'run_start ok');
  await sleep(2500);
  const obs = await call('run_observe', { screenshot: true, state: { components: ['Transform'] } });
  check(obs.ok && obs.images.length === 1 && obs.data.screenshot.view === 'game', '运行时截图：' + (obs.data?.screenshot?.absPath ?? JSON.stringify(obs.error)));
  const fallen = obs.data?.state?.entities?.filter((e) => /^Prop_[5-9]$/.test(e.name)).map((e) => e.components.Transform.pos[1]) ?? [];
  check(fallen.length === 5 && fallen.every((y) => y < 1.2), '物理生效：5 个动态物体已落地（y=' + fallen.map((y) => y.toFixed(2)).join(', ') + '）');
  check(obs.data.errors === 0, '运行日志 0 报错');
  if (obs.images[0]) await fs.writeFile(path.join(dir, '.aige', 'e2e-game.png'), Buffer.from(obs.images[0].data, 'base64'));
  await call('run_stop');
  const q = await call('scene_query', { name: 'Prop_5', fields: ['components.Transform.pos'] });
  check(q.data.items[0].components.Transform.pos[1] > 3, '停止运行后编辑数据未被物理改动');
  await client.close();
} else {
  console.log('用法见文件头注释');
  process.exit(1);
}
console.log(failures ? '\n失败 ' + failures + ' 项' : '\n全部通过');
process.exit(failures ? 1 : 0);
