// 项目目录规则自测：按 WorkBuddy 的配置启动 aige mcp（不带 --projects-root），
// 新建项目必须传 dir（会话工作空间目录），不传或传相对路径、引擎目录都要报错。
// 用法：node tools/e2e-projectdir.mjs --workspace <模拟的会话工作空间目录>
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { workspace: { type: 'string' } } });
const ws = path.resolve(values.workspace ?? path.join(engine, '..', 'wt', 'projects-projectdir', 'session-' + Date.now()));
mkdirSync(ws, { recursive: true });
let failures = 0;
const check = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✕ ') + msg); if (!cond) failures++; };

const env = { ...process.env }; delete env.AIGE_PROJECTS_ROOT;
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp'], env, stderr: 'ignore' });
const client = new Client({ name: 'aige-e2e-projectdir', version: '0.1.0' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.find((c) => c.type === 'text')?.text ?? '{}';
  // 参数不符合 inputSchema 时由 MCP SDK 直接拒绝，返回的是纯文本
  try { return JSON.parse(text); } catch { return { ok: false, error: { code: 'SCHEMA', message: text } }; }
};

const tool = (await client.listTools()).tools.find((t) => t.name === 'project_create');
check(tool?.inputSchema?.required?.includes('dir'), 'project_create 的 dir 是必填参数');
check(/工作空间/.test(tool?.inputSchema?.properties?.dir?.description ?? ''), 'dir 的说明要求传会话工作空间目录');

const noDir = await call('project_create', { name: 'pd-a' });
check(!noDir.ok && /dir/.test(noDir.error?.message ?? ''), '不传 dir 被拒绝（' + (noDir.error?.code ?? 'ok') + '）');
const rel = await call('project_create', { name: 'pd-a', dir: 'relative/dir' });
check(!rel.ok && rel.error?.code === 'VALIDATION_FAILED', '相对路径被拒绝');
const eng = await call('project_create', { name: 'pd-a', dir: path.join(engine, 'tmp-projects') });
check(!eng.ok && eng.error?.code === 'VALIDATION_FAILED' && !existsSync(path.join(engine, 'tmp-projects')), '引擎目录被拒绝，且没有写入引擎目录');

const created = await call('project_create', { name: 'pd-game', dir: ws });
const expect = path.join(ws, 'pd-game');
check(created.ok && path.resolve(created.data?.path ?? '') === expect, '项目建在 <工作空间>/pd-game：' + created.data?.path);
check(existsSync(path.join(expect, 'project.json')), 'project.json 已写入工作空间');

const openRel = await call('project_open', { path: 'pd-game' });
check(!openRel.ok && openRel.error?.code === 'VALIDATION_FAILED', 'project_open 只给项目名时要求绝对路径');
const openAbs = await call('project_open', { path: expect });
check(openAbs.ok && !!openAbs.data?.url, 'project_open 绝对路径成功');
const openWrong = await call('project_open', { path: ws });
check(!openWrong.ok && (openWrong.hints?.next ?? []).some((h) => h.includes('pd-game')), '打开工作空间本身时提示里面的项目 pd-game');

const st = await call('project_status');
check(st.ok, 'project_status 正常');
// 结束本测试拉起的 Core
try { const s = await import('node:fs').then((fs) => JSON.parse(fs.readFileSync(path.join(expect, '.aige', 'session.json'), 'utf8'))); process.kill(s.pid); } catch {}
await client.close();
console.log(failures ? '失败 ' + failures + ' 项' : '全部通过（工作空间 ' + ws + '）');
process.exit(failures ? 1 : 0);