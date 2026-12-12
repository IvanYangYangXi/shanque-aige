#!/usr/bin/env node
// 把山雀的 MCP 连接器（aige mcp）写进 agent 平台的自定义 MCP 配置，开发期和内网试用用。
// 用法：
//   node tools/mcp-install.mjs install [--platform workbuddy] [--projects-root <目录>] [--config <mcp.json>]
//   node tools/mcp-install.mjs status  [--platform workbuddy] [--config <mcp.json>]   # 检查配置，并真实启动一次列出工具
//   node tools/mcp-install.mjs uninstall [--platform workbuddy] [--config <mcp.json>]
// 说明见 docs/08 第 1.1 节。WorkBuddy 写入后不会自动生效：要在连接器管理页右上角的自定义连接器里对 aige 点“信任”，再开新对话。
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
const { values, positionals } = parseArgs({ allowPositionals: true, options: { platform: { type: 'string', default: 'workbuddy' }, config: { type: 'string' }, 'projects-root': { type: 'string' } } });
const cmd = positionals[0];
const p = PLATFORMS[values.platform];
const die = (m) => { console.error('[mcp-install] ' + m); process.exit(2); };
if (!p) die('未知平台 ' + values.platform + '，可选：' + Object.keys(PLATFORMS).join(', '));
const file = path.resolve(values.config ?? p.config);
const NAME = 'aige';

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
  if (before === JSON.stringify(o.mcpServers[NAME])) console.log('已是最新：' + file);
  else { save(o); console.log((before === 'null' ? '已写入 ' : '已更新 ') + file + (existsSync(file + '.bak-aige') ? '（原文件备份为 mcp.json.bak-aige）' : '')); }
  console.log('  ' + NAME + ' → node ' + o.mcpServers[NAME].args.join(' '));
  console.log('下一步（' + p.label + '）：打开连接器管理页，点右上角的自定义连接器入口，对 aige 点“信任”；然后新开一个对话，工具列表里应出现 project_status 等 19 个工具。');
} else if (cmd === 'uninstall') {
  const o = load();
  if (!o.mcpServers[NAME]) { console.log('没有 aige 配置：' + file); process.exit(0); }
  delete o.mcpServers[NAME];
  save(o);
  console.log('已从 ' + file + ' 移除 aige');
} else if (cmd === 'status') {
  const cur = load().mcpServers[NAME];
  if (!cur) { console.log('✕ ' + file + ' 里没有 aige，执行：node tools/mcp-install.mjs install'); process.exit(1); }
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
    console.log('如果新对话里仍然没有这些工具：确认在连接器管理页对 aige 点过“信任”，并且是在信任之后新开的对话。');
  } catch (e) { console.log('✕ 按配置启动失败：' + (e?.message ?? e)); process.exit(1); }
} else {
  console.log('用法：node tools/mcp-install.mjs <install|status|uninstall> [--platform workbuddy] [--projects-root <目录>] [--config <mcp.json>]');
  process.exit(cmd ? 2 : 0);
}
