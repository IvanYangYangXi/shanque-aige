// 开发调试：通过真实 MCP（stdio）调用一个或多个工具。
// 用法：node tools/mcp-call.mjs --project <目录> '<工具名>' '<JSON 参数>' ['<工具名>' '<JSON 参数>' ...] [--save <png 路径>]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values, positionals } = parseArgs({ allowPositionals: true, options: { project: { type: 'string' }, save: { type: 'string' } } });
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(engine, 'packages/cli/bin/aige.mjs'), 'mcp', ...(values.project ? ['--project', path.resolve(values.project)] : [])], stderr: 'ignore' });
const client = new Client({ name: 'aige-mcp-call', version: '0.1.0' });
await client.connect(transport);
for (let i = 0; i < positionals.length; i += 2) {
  const r = await client.callTool({ name: positionals[i], arguments: JSON.parse(positionals[i + 1] ?? '{}') });
  for (const c of r.content) {
    if (c.type === 'text') console.log(c.text);
    else if (c.type === 'image' && values.save) { writeFileSync(values.save, Buffer.from(c.data, 'base64')); console.log('[图片已保存] ' + values.save); }
  }
}
await client.close();
