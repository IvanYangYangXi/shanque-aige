// 把 plugin-workbuddy/aige 同步到 WorkBuddy 本地插件市场目录（随后用 plugin-creator 的脚本校验并注册）。
import { cpSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(engine, 'plugin-workbuddy', 'aige');
const configDir = process.env.WORKBUDDY_CONFIG_DIR ?? path.join(os.homedir(), '.workbuddy');
const dest = path.join(configDir, 'plugins', 'marketplaces', 'workbuddy-plugins-local', 'aige');
if (existsSync(dest)) rmSync(dest, { recursive: true, force: true });
cpSync(src, dest, { recursive: true });
console.log(dest);
