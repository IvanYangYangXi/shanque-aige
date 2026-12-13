#!/usr/bin/env node
// 把山雀的 MCP 连接器（aige mcp）写进 agent 平台的自定义 MCP 配置，开发期和内网试用用。
// 用法：
//   node tools/mcp-install.mjs install [--platform workbuddy] [--projects-root <目录>] [--config <mcp.json>] [--no-protocol]
//   node tools/mcp-install.mjs status  [--platform workbuddy] [--config <mcp.json>]   # 检查配置，并真实启动一次列出工具
//   node tools/mcp-install.mjs uninstall [--platform workbuddy] [--config <mcp.json>]
// install 默认同时注册 aige:// 链接（Windows 当前用户，HKCU\Software\Classes\aige；编辑器后台停了、启动器也不在时用它启动），--no-protocol 跳过；
// uninstall 时如果 aige:// 指向本引擎也一起删除。
// 说明见 docs/08 第 1.1 节。WorkBuddy 写入后不会自动生效：要在连接器管理页右上角的自定义连接器里对 shanque-aige 点“信任”，再开新对话。
// 名字不能叫 aige：WorkBuddy 把插件连接器和 mcp.json 里的连接器都编成 custom-mcp:<名字>，
// 和本地插件 aige 的连接器同名时，自定义的这条会被插件那条顶掉（界面上点“连接”报“连接器 aige 尚未同步到本机”）。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(engine, 'packages', 'cli', 'bin', 'aige.mjs').split(path.sep).join('/');
const PLATFORMS = {
  workbuddy: { label: 'WorkBuddy', config: path.join(process.env.WORKBUDDY_CONFIG_DIR ?? path.join(os.homedir(), '.workbuddy'), 'mcp.json') },
};
const { values, positionals } = parseArgs({ allowPositionals: true, options: { platform: { type: 'string', default: 'workbuddy' }, config: { type: 'string' }, 'projects-root': { type: 'string' }, 'no-protocol': { type: 'boolean' } } });
// aige protocol install|uninstall|status（走引擎自己的命令行，和 aige protocol 一致）
const cliDist = path.join(engine, 'packages', 'cli', 'dist', 'aige.mjs');
const protocol = (sub) => { try { return execFileSync(process.execPath, [cliDist, 'protocol', sub], { encoding: 'utf8', windowsHide: true }).trim(); } catch (e) { return '失败：' + String(e?.stderr || e?.message || e).trim(); } };
const cmd = positionals[0];
const p = PLATFORMS[values.platform];
const die = (m) => { console.error('[mcp-install] ' + m); process.exit(2); };
if (!p) die('未知平台 ' + values.platform + '，可选：' + Object.keys(PLATFORMS).join(', '));
const file = path.resolve(values.config ?? p.config);
const NAME = 'shanque-aige';
const LEGACY = ['aige']; // 0.3.0 用过的名字，install 时迁移掉（只删指向本引擎的那条）
const isOurs = (c) => c && c.command === 'node' && typeof c.args?.[0] === 'string' && c.args[0].replace(/\\/g, '/').endsWith('/packages/cli/bin/aige.mjs');

function load() {
  if (!existsSync(file)) return { mcpServers: {} };
  const o = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '') || '{}');
  o.mcpServers ??= {};
  return o;
}
function save(o) {
  mkdirSync(path.dirname(file), { recursive: true });
  if (existsSync(file)) copyFileSync(file, file + '.bak-aige');
  const tmp = file + '.tmp-' + process.pid;
  writeFileSync(tmp, JSON.stringify(o, null, 2) + '\n');
  renameSync(tmp, file);
}
// 用 node + 引擎里的入口脚本，不依赖 aige 是否在 PATH 里（Windows 上 stdio 连接器也不一定能解析 .cmd）
function wanted() {
  const args = [entry, 'mcp'];
  if (values['projects-root']) args.push('--projects-root', path.resolve(values['projects-root']).split(path.sep).join('/'));
  return { type: 'stdio', command: 'node', args };
}

if (cmd === 'install') {
  if (!existsSync(path.join(engine, 'packages', 'cli', 'dist', 'aige.mjs'))) die('还没有构建：先在引擎目录执行 pnpm install && pnpm build');
  const o = load();
  const before = JSON.stringify(o.mcpServers[NAME] ?? null);
  o.mcpServers[NAME] = wanted();
  const removed = LEGACY.filter((n) => isOurs(o.mcpServers[n]));
  for (const n of removed) delete o.mcpServers[n];
  if (removed.length) console.log('移除旧名字的配置：' + removed.join('、') + '（和插件连接器同名，会被顶掉）');
  if (!removed.length && before === JSON.stringify(o.mcpServers[NAME])) console.log('已是最新：' + file);
  else { save(o); console.log((before === 'null' ? '已写入 ' : '已更新 ') + file + (existsSync(file + '.bak-aige') ? '（原文件备份为 mcp.json.bak-aige）' : '')); }
  console.log('  ' + NAME + ' → node ' + o.mcpServers[NAME].args.join(' '));
  console.log('下一步（' + p.label + '）：打开连接器管理页，点右上角的自定义连接器入口，对 ' + NAME + ' 点“信任”；然后新开一个对话，工具列表里应出现 project_status 等山雀工具（数量以 status 命令列出的为准）。');
  console.log('注意：不要点插件“山雀-AI游戏编辑器”里的“山雀编辑器”连接器，那条走插件市场，会报“尚未同步到本机”。');
  console.log('启动器：连接器运行时自动托管 http://127.0.0.1:7210/（最近项目、启动 / 停止编辑器后台），编辑器页面断线时点“启动后台”就行，不需要终端。');
  if (process.platform === 'win32') {
    if (values['no-protocol']) console.log('跳过 aige:// 链接注册（--no-protocol）。以后可以运行 node ' + cliDist + ' protocol install');
    else {
      console.log('注册 aige:// 链接（只写当前用户的 HKCU\\Software\\Classes\\aige，不需要管理员；启动器也不在时，编辑器页面里的 aige:// 链接能直接启动后台）。不想注册请加 --no-protocol 重新执行，或运行 aige protocol uninstall。');
      console.log('  ' + protocol('install').split('\n')[0]);
    }
  }
} else if (cmd === 'uninstall') {
  const o = load();
  const names = [NAME, ...LEGACY.filter((n) => isOurs(o.mcpServers[n]))].filter((n) => o.mcpServers[n]);
  if (!names.length) { console.log('没有山雀的配置：' + file); process.exit(0); }
  for (const n of names) delete o.mcpServers[n];
  save(o);
  console.log('已从 ' + file + ' 移除 ' + names.join('、'));
  if (process.platform === 'win32' && existsSync(cliDist) && protocol('status').replace(/\\/g, '/').includes(cliDist.replace(/\\/g, '/'))) console.log(protocol('uninstall'));
} else if (cmd === 'status') {
  const all = load().mcpServers;
  const cur = all[NAME];
  for (const n of LEGACY) if (isOurs(all[n])) console.log('! 还有旧名字 ' + n + ' 的配置（会被插件连接器顶掉），执行 install 迁移');
  if (process.platform === 'win32' && existsSync(cliDist)) console.log((protocol('status').startsWith('已注册') ? '✓ ' : '· ') + protocol('status'));
  if (!cur) { console.log('✕ ' + file + ' 里没有 ' + NAME + '，执行：node tools/mcp-install.mjs install'); process.exit(1); }
  const same = cur.command === 'node' && cur.args?.[0] === entry;
  console.log((same ? '✓ ' : '! ') + '配置：' + cur.command + ' ' + (cur.args ?? []).join(' ') + (same ? '' : '（指向的不是当前引擎目录 ' + entry + '，需要重新 install）'));
  try {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    const client = new Client({ name: 'aige-mcp-install', version: '0.1.0' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: cur.args, stderr: 'ignore' }));
    const tools = (await client.listTools()).tools.map((t) => t.name);
    await client.close();
    console.log('✓ 按配置启动成功，' + tools.length + ' 个工具：' + tools.join(', '));
    const pr = cur.args?.indexOf('--projects-root') ?? -1;
    console.log(pr >= 0 ? '! 配置里固定了项目目录 ' + cur.args[pr + 1] + '：新建项目会默认放在这里，而不是会话工作空间；去掉它请重新执行 install（不带 --projects-root）' : '✓ 项目目录：新建项目由 agent 传入当前会话的工作空间目录（project_create 的 dir）');
    const approvals = path.join(path.dirname(file), 'mcp-approvals.json');
    const trusted = existsSync(approvals) && Object.keys(JSON.parse(readFileSync(approvals, 'utf8') || '{}')).some((k) => k.includes(NAME));
    console.log(trusted ? '✓ 已信任（' + approvals + '）' : '✕ 还没有信任：在连接器管理页右上角的自定义连接器里对 ' + NAME + ' 点“信任”');
    console.log('信任之后要新开对话，工具才会出现。');
  } catch (e) { console.log('✕ 按配置启动失败：' + (e?.message ?? e)); process.exit(1); }
} else {
  console.log('用法：node tools/mcp-install.mjs <install|status|uninstall> [--platform workbuddy] [--projects-root <目录>] [--config <mcp.json>] [--no-protocol]');
  process.exit(cmd ? 2 : 0);
}