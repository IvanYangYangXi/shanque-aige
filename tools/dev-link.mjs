// 开发期把 aige 命令行注册到 PATH（正式版由 M4 的安装器负责）。
// 在 ~/.local/bin（或 --bin 指定的目录）写入 aige.cmd 和 aige 两个启动脚本，指向本仓库的 packages/cli/bin/aige.mjs。
import { mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { bin: { type: 'string' } } });
const bin = path.resolve(values.bin ?? path.join(os.homedir(), '.local', 'bin'));
const entry = path.join(engine, 'packages', 'cli', 'bin', 'aige.mjs');
mkdirSync(bin, { recursive: true });
writeFileSync(path.join(bin, 'aige.cmd'), '@echo off\r\nrem AIGE 开发期启动脚本（tools/dev-link.mjs 生成）\r\nnode "' + entry + '" %*\r\n');
const sh = path.join(bin, 'aige');
writeFileSync(sh, '#!/bin/sh\n# AIGE 开发期启动脚本（tools/dev-link.mjs 生成）\nexec node "' + entry.split(path.sep).join('/') + '" "$@"\n');
try { chmodSync(sh, 0o755); } catch { /* Windows 上无所谓 */ }
console.log('已写入 ' + path.join(bin, 'aige.cmd') + ' 和 ' + sh + ' → ' + entry);
