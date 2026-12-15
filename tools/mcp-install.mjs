#!/usr/bin/env node
// 把山雀的 MCP 连接器（aige mcp）写进 agent 平台的自定义 MCP 配置，开发期和内网试用用。
// print 默认只输出配置。写入时明确指定 --config 或使用宿主适配器，详见 docs/08。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(engine, 'packages', 'cli', 'bin', 'aige.mjs').split(path.sep).join('/');
const PLATFORMS = {
  generic: { label: 'Agent' },
  cursor: { label: 'Cursor', config: path.join(os.homedir(), '.cursor', 'mcp.json') },
  workbuddy: { label: 'WorkBuddy', config: path.join(process.env.WORKBUDDY_CONFIG_DIR ?? path.join(os.homedir(), '.workbuddy'), 'mcp.json') },
};
const { values, positionals } = parseArgs({ allowPositionals: true, options: { platform: { type: 'string', default: 'generic' }, format: { type: 'string', default: 'json' }, hub: { type: 'boolean' }, config: { type: 'string' }, 'projects-root': { type: 'string' }, 'no-protocol': { type: 'boolean' } } });
// aige protocol install|uninstall|status（走引擎自己的命令行，和 aige protocol 一致）
const cliDist = path.join(engine, 'packages', 'cli', 'dist', 'aige.mjs');
const protocol = (sub) => { try { return execFileSync(process.execPath, [cliDist, 'protocol', sub], { encoding: 'utf8', windowsHide: true }).trim(); } catch (e) { return '失败：' + String(e?.stderr || e?.message || e).trim(); } };
const cmd = positionals[0] ?? 'print';
const p = PLATFORMS[values.platform];
const die = (m) => { console.error('[mcp-install] ' + m); process.exit(2); };
if (!Object.hasOwn(PLATFORMS,values.platform)) die('未知平台 ' + values.platform + '，可选：' + Object.keys(PLATFORMS).join(', '));
const file = values.config ? path.resolve(values.config) : p.config;
if (cmd !== 'print' && !file) die('请指定 --config <mcp.json> 或 --platform cursor|workbuddy；只查看配置请用 print');
if (cmd !== 'print' && values.format !== 'json') die('自动写入仅支持 mcpServers JSON；其他格式请使用 print');
const wb = values.platform === 'workbuddy';
const NAME = 'shanque-aige';
const LEGACY = ['aige']; // 0.3.0 用过的名字，install 时迁移掉（只删指向本引擎的那条）
const isOurs = (c) => typeof c?.args?.[0] === 'string' && c.args[1] === 'mcp' && path.resolve(c.args[0]) === path.resolve(entry);

function load() {
  if (!existsSync(file)) return { mcpServers: {} };
  const o = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '') || '{}');
  if (!o || typeof o !== 'object' || Array.isArray(o) || 'servers' in o || 'mcp' in o) die('此文件不使用 mcpServers 格式，请改用 print');
  o.mcpServers ??= {};
  if (typeof o.mcpServers !== 'object' || Array.isArray(o.mcpServers)) die('mcpServers 应为对象');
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
  const env = values.hub ? { AIGE_USER_DIR: path.join(engine,'.aige','hub'), AIGE_LAUNCHER_PORT: process.env.SHANQUE_HUB_PORT || '7274' } : undefined;
  return { type: 'stdio', command: process.execPath, args, env };
}

if (cmd === 'print') {
  const spec = wanted(), {command,args,env} = spec;
  const encode = JSON.stringify;
  if (values.format === 'toml') {
    console.log('[mcp_servers.'+NAME+']\ncommand = '+encode(command)+'\nargs = '+encode(args));
    if (env) console.log('[mcp_servers.'+NAME+'.env]\n'+Object.entries(env).map(([k,v])=>k+' = '+encode(v)).join('\n'));
  } else {
    const formats = {
      json: { mcpServers: { [NAME]: spec } },
      vscode: { servers: { [NAME]: spec } },
      opencode: { mcp: { [NAME]: { type:'local', command:[command,...args], environment:env, enabled:true } } },
    };
    if (!Object.hasOwn(formats,values.format)) die('可选格式：json、toml、vscode、opencode');
    console.log(JSON.stringify(formats[values.format],null,2));
  }
} else if (cmd === 'install') {
  if (!existsSync(path.join(engine, 'packages', 'cli', 'dist', 'aige.mjs'))) die('还没有构建：先在引擎目录执行 pnpm install && pnpm build');
  const o = load();
  if (o.mcpServers[NAME] && !isOurs(o.mcpServers[NAME])) die('同名连接器指向其他位置，请先确认或手动调整');
  const before = JSON.stringify(o.mcpServers[NAME] ?? null);
  o.mcpServers[NAME] = wanted();
  const removed = LEGACY.filter((n) => isOurs(o.mcpServers[n]));
  for (const n of removed) delete o.mcpServers[n];
  if (removed.length) console.log('移除旧名字的配置：' + removed.join('、') + '（和插件连接器同名，会被顶掉）');
  if (!removed.length && before === JSON.stringify(o.mcpServers[NAME])) console.log('已是最新：' + file);
  else { save(o); console.log((before === 'null' ? '已写入 ' : '已更新 ') + file + (existsSync(file + '.bak-aige') ? '（原文件备份为 mcp.json.bak-aige）' : '')); }
  console.log('  ' + NAME + ' → node ' + o.mcpServers[NAME].args.join(' '));
  console.log('下一步：在 ' + p.label + ' 的 MCP 设置中启用 shanque-aige，按提示授权并重新加载工具，检查 project_status。');
  if (wb) console.log('WorkBuddy 请使用自定义连接器入口，避免与本地插件重复。');
  console.log('启动器地址以 project_open 返回的 launcherUrl 为准。');
  if (wb && process.platform === 'win32') {
    if (values['no-protocol']) console.log('跳过 aige:// 链接注册（--no-protocol）。以后可以运行 node ' + cliDist + ' protocol install');
    else {
      console.log('注册 aige:// 链接（只写当前用户的 HKCU\\Software\\Classes\\aige，不需要管理员；启动器也不在时，编辑器页面里的 aige:// 链接能直接启动后台）。不想注册请加 --no-protocol 重新执行，或运行 aige protocol uninstall。');
      console.log('  ' + protocol('install').split('\n')[0]);
    }
  }
} else if (cmd === 'uninstall') {
  const o = load();
  const names = [NAME, ...LEGACY].filter((n) => isOurs(o.mcpServers[n]));
  if (!names.length) { console.log('没有山雀的配置：' + file); process.exit(0); }
  for (const n of names) delete o.mcpServers[n];
  save(o);
  console.log('已从 ' + file + ' 移除 ' + names.join('、'));
  if (wb && process.platform === 'win32' && existsSync(cliDist) && protocol('status').replace(/\\/g, '/').includes(cliDist.replace(/\\/g, '/'))) console.log(protocol('uninstall'));
} else if (cmd === 'status') {
  const all = load().mcpServers;
  const cur = all[NAME];
  for (const n of LEGACY) if (isOurs(all[n])) console.log('! 还有旧名字 ' + n + ' 的配置（会被插件连接器顶掉），执行 install 迁移');
  if (wb && process.platform === 'win32' && existsSync(cliDist)) console.log((protocol('status').startsWith('已注册') ? '✓ ' : '· ') + protocol('status'));
  if (!cur) { console.log('✕ ' + file + ' 里没有 ' + NAME + '，请使用相同的 --config 或 --platform 执行 install'); process.exit(1); }
  const same = isOurs(cur) && (cur.command === 'node' || cur.command === process.execPath);
  if (!same) die('连接器未指向本引擎，请核对命令和路径');
  console.log('✓ 配置：' + cur.command + ' ' + entry + ' mcp');
  try {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    const client = new Client({ name: 'aige-mcp-install', version: '0.1.0' });
    await client.connect(new StdioClientTransport({ command: cur.command, args: cur.args, env: { PATH: process.env.PATH, ...(process.env.AIGE_USER_DIR ? { AIGE_USER_DIR: process.env.AIGE_USER_DIR } : {}), ...(process.env.AIGE_LAUNCHER_PORT ? { AIGE_LAUNCHER_PORT: process.env.AIGE_LAUNCHER_PORT } : {}), ...cur.env }, stderr: 'ignore' }));
    const tools = (await client.listTools()).tools.map((t) => t.name);
    await client.close();
    console.log('✓ 按配置启动成功，' + tools.length + ' 个工具：' + tools.join(', '));
    const pr = cur.args?.indexOf('--projects-root') ?? -1;
    console.log(pr >= 0 ? '! 配置里固定了项目目录 ' + cur.args[pr + 1] + '：新建项目会默认放在这里，而不是会话工作空间；去掉它请重新执行 install（不带 --projects-root）' : '✓ 项目目录：新建项目由 agent 传入当前会话的工作空间目录（project_create 的 dir）');
    if (!wb) { console.log('请在宿主的 MCP 设置中确认已启用并重新加载工具。'); process.exit(0); }
    const approvals = path.join(path.dirname(file), 'mcp-approvals.json');
    const trusted = existsSync(approvals) && Object.keys(JSON.parse(readFileSync(approvals, 'utf8') || '{}')).some((k) => k.includes(NAME));
    console.log(trusted ? '✓ 已信任（' + approvals + '）' : '✕ 还没有信任：在连接器管理页右上角的自定义连接器里对 ' + NAME + ' 点“信任”');
    console.log('信任之后要新开对话，工具才会出现。');
  } catch (e) { console.log('✕ 按配置启动失败：' + (e?.message ?? e)); process.exit(1); }
} else {
  console.log('用法：node tools/mcp-install.mjs <print|install|status|uninstall> [--format json|toml|vscode|opencode] [--platform generic|cursor|workbuddy] [--hub] [--projects-root <目录>] [--config <mcp.json>] [--no-protocol]');
  process.exit(cmd ? 2 : 0);
}
