// 检查 Skills 里引用的 MCP 工具名和参数是否和真实的 MCP 工具一致（docs/13 第 9 节）。
// 用法：node tools/check-skills-tools.mjs [--strict] [--json]
//   - 真实启动 aige mcp（stdio）取 listTools；没有构建（packages/cli/dist/aige.mjs 不存在）时跳过，--strict 时算失败
//   - 扫描 skills/**/*.md 里反引号包住的工具名（工具名前缀和真实工具一致的 snake_case，参数名除外；代码块不扫）
//   - 技能里引用了但 MCP 没有的工具 → 错误；只有在标题含“还没有提供”的章节的表格第一列登记过的才允许（算“待提供”）
//   - 待提供表里登记了但 MCP 已经有的 → 警告（提示从表里删掉）
//   - 形如 tool(key=value, ...) 的写法：参数名必须存在，字符串值必须在枚举里
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const strict = process.argv.includes('--strict');
const asJson = process.argv.includes('--json');
const cli = path.join(engine, 'packages/cli/dist/aige.mjs');
if (!existsSync(cli)) {
  console.log('check-skills-tools：跳过（还没有构建 packages/cli/dist/aige.mjs，先 pnpm build）');
  process.exit(strict ? 1 : 0);
}

// ---------- 1. 真实 MCP 的工具清单 ----------
const projectsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'aige-skills-check-'));
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', '--projects-root', projectsRoot], stderr: 'ignore' });
const client = new Client({ name: 'aige-check-skills-tools', version: '0.1.0' });
await client.connect(transport);
const tools = (await client.listTools()).tools;
await client.close();
await fs.rm(projectsRoot, { recursive: true, force: true }).catch(() => {});

const toolMap = new Map(tools.map((t) => [t.name, t]));
const prefixes = new Set(tools.map((t) => t.name.split('_')[0]));
const paramNames = new Set();
for (const t of tools) for (const k of Object.keys(t.inputSchema?.properties ?? {})) paramNames.add(k);

// ---------- 2. 扫描技能 ----------
async function walk(dir) {
  const out = [];
  for (const d of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) out.push(...(await walk(p)));
    else if (d.name.endsWith('.md')) out.push(p);
  }
  return out;
}
const NAME = /^([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?=$|[\s(])/;
const refs = []; // { file, line, name, args, pending }
const files = (await walk(path.join(engine, 'skills'))).sort();
for (const mod of await fs.readdir(path.join(engine, 'modules'), {withFileTypes:true})) {
  const library = path.join(engine, 'modules', mod.name, 'skills');
  if (mod.isDirectory() && existsSync(library)) files.push(...await walk(library));
}
for (const f of files) {
  const rel = path.relative(engine, f).replace(/\\/g, '/');
  const lines = (await fs.readFile(f, 'utf8')).split(/\r?\n/);
  let fence = false, pendingSection = false;
  lines.forEach((text, i) => {
    if (/^\s*```/.test(text)) { fence = !fence; return; }
    if (fence) return;
    const h = /^(#{1,6})\s+(.*)$/.exec(text);
    if (h) { pendingSection = /还没有提供/.test(h[2]); return; }
    // 待提供登记只认“还没有提供”章节里表格行的第一列
    const firstCell = pendingSection && /^\s*\|/.test(text) ? text.split('|')[1] ?? '' : '';
    for (const m of text.matchAll(/`([^`]+)`/g)) {
      const span = m[1].trim();
      const n = NAME.exec(span);
      if (!n) continue;
      const name = n[1];
      const pending = firstCell.includes(m[0]);
      if (!prefixes.has(name.split('_')[0]) && !pending) continue;
      if (paramNames.has(name) && !toolMap.has(name)) continue; // job_id、wait_ms、dry_run 这类参数名
      const call = /^[a-z0-9_]+\((.*)\)$/s.exec(span);
      refs.push({ file: rel, line: i + 1, name, args: call ? call[1] : null, pending });
    }
  });
}

// ---------- 3. 判断 ----------
const pendingDeclared = new Set(refs.filter((r) => r.pending).map((r) => r.name));
const errors = [], warnings = [];
const at = (r) => r.file + ':' + r.line;

function splitTop(s) {
  const out = []; let depth = 0, q = null, cur = '';
  for (const ch of s) {
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}
function enumOf(prop) {
  if (!prop) return null;
  if (Array.isArray(prop.enum)) return prop.enum;
  if (Array.isArray(prop.items?.enum)) return prop.items.enum;
  for (const alt of prop.anyOf ?? prop.oneOf ?? []) { const e = enumOf(alt); if (e) return e; }
  return null;
}

for (const r of refs) {
  const t = toolMap.get(r.name);
  if (!t) {
    if (!pendingDeclared.has(r.name)) errors.push(at(r) + '  技能引用了 MCP 没有的工具 ' + r.name + '（没有在“还没有提供”的表里登记）');
    continue;
  }
  if (r.args === null || r.args.trim() === '') continue;
  const props = t.inputSchema?.properties ?? {};
  for (const part of splitTop(r.args)) {
    const kv = /^([A-Za-z_][\w]*)(?:\.[\w.<>]+)?\s*(?:=|:)\s*(.*)$/s.exec(part);
    const bare = /^([A-Za-z_]\w*)$/.exec(part);
    const key = kv?.[1] ?? bare?.[1];
    if (!key) continue; // 写的是示例值或说明文字，不检查
    if (!(key in props)) { errors.push(at(r) + '  ' + r.name + ' 没有参数 ' + key + '（可用：' + Object.keys(props).join('、') + '）'); continue; }
    const val = kv?.[2]?.trim();
    const sm = val && /^"([^"]*)"$/.exec(val);
    const en = enumOf(props[key]);
    if (sm && en && !en.includes(sm[1])) errors.push(at(r) + '  ' + r.name + '.' + key + ' 的值 "' + sm[1] + '" 不在枚举里（' + en.join(' / ') + '）');
  }
}
for (const name of pendingDeclared) if (toolMap.has(name)) warnings.push('“还没有提供”的表里登记了 ' + name + '，但 MCP 已经提供：从表里删掉并按正式工具写');

const usedNames = new Set(refs.map((r) => r.name));
const unusedTools = tools.map((t) => t.name).filter((n) => !usedNames.has(n));
const summary = {
  mcpTools: tools.length,
  skillFiles: files.length,
  references: refs.length,
  referencedTools: [...usedNames].filter((n) => toolMap.has(n)).length,
  pending: [...pendingDeclared].filter((n) => !toolMap.has(n)),
  notMentioned: unusedTools,
  errors, warnings,
};
if (asJson) console.log(JSON.stringify(summary, null, 2));
else {
  console.log('check-skills-tools：MCP ' + summary.mcpTools + ' 个工具；技能文件 ' + summary.skillFiles + ' 个，工具引用 ' + summary.references + ' 处，覆盖 ' + summary.referencedTools + ' 个工具');
  if (summary.pending.length) console.log('  待提供（在“还没有提供”表里登记）：' + summary.pending.join('、'));
  if (unusedTools.length) console.log('  技能里没有提到的工具：' + unusedTools.join('、'));
  for (const w of warnings) console.log('  ⚠ ' + w);
  for (const e of errors) console.log('  ✕ ' + e);
  console.log(errors.length ? '✕ ' + errors.length + ' 个错误' : '✓ 技能里的工具名和参数都和 MCP 一致');
}
process.exit(errors.length ? 1 : 0);
