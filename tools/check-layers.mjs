// 分层检查（docs/02 第 3 节）：
// 1. 引擎核心和编辑器代码里禁止出现具体玩法概念（关键词黑名单）；
// 2. 包之间只能按允许的方向依赖；
// 3. 禁止跨包引用 src/internal；
// 4. core 不能依赖 DOM / three / Rapier（必须能在 Node 里跑）。
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALLOW = {
  core: [],
  'shanque-cloud': [],
  tables: ['core'],
  sdk: ['core', 'tables', 'shanque-cloud'],
  scripting: ['core', 'sdk'],
  runtime: ['core', 'sdk'],
  // 无头模拟（只在 Node 里运行；只能用 runtime 的逻辑部分 @aige/runtime/logic，docs/04 第 11 节）
  sim: ['core', 'runtime', 'sdk', 'tables'],
  // 资产格式解析与转换（只在 Node 里运行，可以用 three 的加载器读 FBX/OBJ；docs/06）
  'asset-convert': ['core'],
  'editor-core': ['shanque-cloud', 'core', 'asset-convert', 'scripting', 'sdk', 'tables', 'sim'],
  // 编辑器扩展 API（docs/05 第 8 节）：只有类型和注册表，玩法模块的 editor/ 依赖它
  'editor-sdk': [],
  // editor-ui、player 只能用 sim 里的纯逻辑部分（@aige/sim/drive 等：perf_profile 在页面里用 Bot 驱动）
  'editor-ui': ['shanque-cloud', 'core', 'runtime', 'tables', 'sim', 'sdk', 'editor-sdk'],
  mcp: ['editor-core'],
  cli: ['core', 'editor-core', 'mcp', 'net-server'],
  player: ['core', 'runtime', 'tables', 'sim'],
  desktop: [],
  // 联机服务器（只在 Node 里运行；和 sim 一样只能用 runtime 的逻辑部分 @aige/runtime/logic，docs/15）
  'net-server': ['core', 'runtime', 'sdk', 'tables'],
};
const NODE_ONLY_FORBIDDEN = { 'net-server': [/^three/, /^react/, /^@aige\/runtime$/], 'editor-ui': [/^@aige\/sim$/], player: [/^@aige\/sim$/], sim: [/^three/, /^react/, /^@aige\/runtime$/], tables: [/^three/, /^@dimforge\//, /^react/], core: [/^three/, /^@dimforge\//, /^react/], 'editor-core': [/^three/, /^@dimforge\//, /^react/], scripting: [/^three/, /^@dimforge\//, /^react/], sdk: [/^three/, /^@dimforge\//, /^react/], 'asset-convert': [/^three\/webgpu/, /^three\/tsl/, /^@dimforge\//, /^react/] };
const GAMEPLAY_WORDS = new Set(['tower', 'towers', 'wave', 'waves', 'room', 'rooms', 'boon', 'boons', 'enemy', 'enemies', 'loot', 'skill', 'skills']);
const GAMEPLAY_ZH = /塔防|波次|房间|技能|敌人/;
/** 把一行代码拆成单词（同时拆开驼峰），返回第一个命中的玩法词 */
const gameplayWord = (code) => GAMEPLAY_ZH.exec(code)?.[0] ?? code.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z]+/).find((w) => GAMEPLAY_WORDS.has(w.toLowerCase()));

const errors = [];
const walk = (dir) => readdirSync(dir).flatMap((n) => { const p = path.join(dir, n); return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : []; });
for (const pkg of Object.keys(ALLOW)) {
  const src = path.join(root, 'packages', pkg, 'src');
  for (const file of walk(src)) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    const text = readFileSync(file, 'utf8');
    text.split(/\r?\n/).forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '');
      // MCP Skills names refer to Agent instructions. Keep the gameplay checks for all other words.
      const agentLibrary = /^packages\/(editor-core|mcp|editor-ui)\/src\/(tools\/)?agent-(library|catalog)\.tsx?$/.test(rel);
      const w = gameplayWord(agentLibrary ? code.replace(/\bskills?(?:_(?:list|search|read))?\b|技能/gi, '')
        : rel === 'packages/mcp/src/server.ts' ? code.replace(/\bskill_(list|search|read)\b/g, '') : code);
      if (w) errors.push(rel + ':' + (i + 1) + ' 出现玩法关键词“' + w + '”');
    });
    for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)) {
      const spec = m[1];
      const dep = /^@aige\/([^/]+)/.exec(spec)?.[1];
      if (dep && dep !== pkg && !ALLOW[pkg].includes(dep)) errors.push(rel + ' 不允许依赖 @aige/' + dep + '（' + pkg + ' 只能依赖：' + (ALLOW[pkg].join('、') || '无') + '）');
      if (/\/internal(\/|$)/.test(spec) && (dep || spec.startsWith('..'))) errors.push(rel + ' 引用了其他包的 internal：' + spec);
      for (const re of NODE_ONLY_FORBIDDEN[pkg] ?? []) if (re.test(spec)) errors.push(rel + ' 不能依赖 ' + spec + '（' + pkg + ' 必须能在 Node 里运行）');
    }
  }
}
if (errors.length) { console.error('分层检查失败：\n' + errors.map((e) => '  - ' + e).join('\n')); process.exit(1); }
console.log('分层检查通过（' + Object.keys(ALLOW).length + ' 个包）');
