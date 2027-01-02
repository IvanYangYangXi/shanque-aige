#!/usr/bin/env node
// 山雀-AI游戏编辑器（AIGE）Skills 源码管理：校验、版本号、安装到 agent 平台、会话启动时的版本检查。
// 无第三方依赖，Node >= 18。用法见 docs/13-Skills源码与版本校验.md。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(import.meta.url);
const ENGINE_DIR = path.resolve(path.dirname(SCRIPT), '../..');
const SRC_DIR = path.join(ENGINE_DIR, 'skills');
const MANIFEST = path.join(SRC_DIR, 'skills.json');
const MARKER = '.aige-install.json';
const PRODUCT_ID = 'shanque-aige';
const TEXT_EXT = new Set(['.md', '.json', '.txt', '.mjs', '.js', '.ts', '.yaml', '.yml', '.py', '.sh']);
const HOME = os.homedir();

// 平台适配表：只有 hook=true 的平台支持“新对话自动校验”
const PLATFORMS = {
  lightai: { label:'Light AI', skillsDir:path.join(HOME,'.lightai','engine','skills'), hook:false },
  claude: { label:'Claude Code', skillsDir:path.join(HOME,'.claude','skills'), hook:false },
  cursor: { label:'Cursor', skillsDir:path.join(HOME,'.cursor','skills'), hook:false },
  codex: { label:'Codex', skillsDir:path.join(HOME,'.agents','skills'), hook:false },
  workbuddy: { label: 'WorkBuddy', skillsDir: path.join(HOME, '.workbuddy', 'skills'), settings: path.join(HOME, '.workbuddy', 'settings.json'), hook: true },
  codebuddy: { label: 'CodeBuddy Code', skillsDir: path.join(HOME, '.codebuddy', 'skills'), settings: path.join(HOME, '.codebuddy', 'settings.json'), hook: true },
};

// ---------- 工具函数 ----------
const die = (msg, code = 2) => { process.stderr.write('[aige-skills] ' + msg + '\n'); process.exit(code); };
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
const writeJson = (f, o) => { const tmp = f + '.tmp-' + process.pid; fs.writeFileSync(tmp, JSON.stringify(o, null, 2) + '\n'); fs.renameSync(tmp, f); };
function listFiles(dir, base = dir) {
  const out = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.name === MARKER || d.name.startsWith('.tmp-')) continue;
    const p = path.join(dir, d.name);
    if (d.isDirectory()) out.push(...listFiles(p, base)); else if (d.isFile()) out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out.sort();
}
function hashDir(dir) {
  const h = crypto.createHash('sha256');
  for (const rel of listFiles(dir)) {
    let buf = fs.readFileSync(path.join(dir, rel));
    if (TEXT_EXT.has(path.extname(rel).toLowerCase())) buf = Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
    h.update(rel + '\0' + buf.length + '\0'); h.update(buf); h.update('\0');
  }
  return 'sha256:' + h.digest('hex');
}
function loadCatalog(names) {
  const catalog = readJson(path.join(SRC_DIR, 'aige-guide/references/catalog.json'));
  const remaining = new Set(names);
  if (remaining.size !== names.length) die('技能清单有重复名称');
  const check = (obj, keys) => {
    for (const key of keys) {
      if (typeof obj[key] !== 'string' || !obj[key].trim()) die('分类索引缺少字段 ' + key + '：' + JSON.stringify(obj));
    }
  };
  check(catalog, ['title', 'titleEn']);
  for (const group of catalog.groups) {
    check(group, ['role', 'roleEn', 'category', 'categoryEn']);
    if (!group.items.length) die('空分类：' + group.category);
    for (const item of group.items) {
      check(item, ['name', 'title', 'titleEn', 'prompt', 'promptEn']);
      if (!remaining.delete(item.name)) die('分类索引出现未知或重复技能：' + item.name);
    }
  }
  if (remaining.size) die('技能未分类：' + [...remaining].join('、'));
  return catalog;
}
function loadSource() {
  if (!fs.existsSync(MANIFEST)) die('找不到 Skills 清单：' + MANIFEST);
  const m = readJson(MANIFEST);
  const catalog = loadCatalog(m.skills);
  const skills = {};
  for (const name of m.skills) {
    const dir = path.join(SRC_DIR, name);
    if (!fs.existsSync(path.join(dir, 'SKILL.md'))) die('清单里的技能缺少 SKILL.md：' + name);
    const refs = listFiles(dir).filter(file => file !== 'SKILL.md');
    if (refs.some(file => !/^references\/[a-zA-Z0-9_-]+\.(md|json|txt)$/.test(file))) die('不支持的 MCP 参考文件：' + name);
    skills[name] = { dir, hash: hashDir(dir), refs };
  }
  const total = 'sha256:' + crypto.createHash('sha256').update(Object.keys(skills).sort().map(n => n + ':' + skills[n].hash).join('\n')).digest('hex');
  const references = Object.fromEntries(Object.entries(skills).filter(([, s]) => s.refs.length).map(([name, s]) => [name, s.refs]));
  return { manifest: m, skills, total, catalog, references };
}
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const d of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, d.name), t = path.join(dst, d.name);
    if (d.isDirectory()) copyDir(s, t); else if (d.isFile()) fs.copyFileSync(s, t);
  }
}
function args() {
  const a = process.argv.slice(2), o = { _: [] };
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith('--')) { const k = a[i].slice(2); const v = a[i + 1] && !a[i + 1].startsWith('--') ? a[++i] : true; o[k] = v; } else o._.push(a[i]);
  }
  return o;
}
function platformOf(o) {
  if (!o.platform || o.platform === 'generic') {
    if (typeof o['skills-dir'] !== 'string') die('请指定 --skills-dir <宿主技能目录> 或 --platform workbuddy|codebuddy');
    const skillsDir = path.resolve(o['skills-dir']);
    if (skillsDir === SRC_DIR || skillsDir.startsWith(SRC_DIR + path.sep)) die('不能安装到技能源码内');
    return {id:'generic',label:'Agent',skillsDir,hook:false};
  }
  const p = PLATFORMS[o.platform]; if (!p) die('未知或缺少 --platform，可选：' + Object.keys(PLATFORMS).join(', '));
  return Object.assign({ id: o.platform }, p, o['skills-dir'] ? { skillsDir: path.resolve(o['skills-dir']) } : {}, o.settings ? { settings: path.resolve(o.settings) } : {});
}
const hookCommand = p => 'node "' + SCRIPT.split(path.sep).join('/') + '" check --platform ' + p.id + ' --hook --offline-copy';

// ---------- 校验 ----------
function inspect(p) {
  const src = loadSource();
  const rows = [];
  for (const [name, s] of Object.entries(src.skills)) {
    const dir = path.join(p.skillsDir, name), mk = path.join(dir, MARKER);
    if (!fs.existsSync(dir)) { rows.push({ name, state: 'missing', detail: '未安装' }); continue; }
    if (!fs.existsSync(mk)) { rows.push({ name, state: 'foreign', detail: '同名目录不是由山雀安装的，不会覆盖' }); continue; }
    const m = readJson(mk);
    const local = hashDir(dir);
    if (local !== m.hash) rows.push({ name, state: 'modified', detail: '已安装副本被改动过（版本 ' + m.version + '）' });
    else if (m.hash !== s.hash || m.version !== src.manifest.version) rows.push({ name, state: 'outdated', detail: '已安装 ' + m.version + '，引擎 ' + src.manifest.version });
    else rows.push({ name, state: 'ok', detail: m.version });
  }
  if (fs.existsSync(p.skillsDir)) for (const d of fs.readdirSync(p.skillsDir, { withFileTypes: true })) {
    if (!d.isDirectory() || src.skills[d.name]) continue;
    const mk = path.join(p.skillsDir, d.name, MARKER);
    if (fs.existsSync(mk)) { try { if (readJson(mk).product === PRODUCT_ID) rows.push({ name: d.name, state: 'orphan', detail: '引擎已移除该技能，应卸载' }); } catch {} }
  }
  return { src, rows };
}

function cmdCheck(o) {
  // Existing SessionStart hooks should stay quiet after moving to MCP.
  if (o.hook && !o['offline-copy']) return;
  const p = platformOf(o);
  let res;
  try { res = inspect(p); }
  catch (e) {
    if (!o.hook) throw e;
    return emitHook('山雀 Skills 版本校验失败：' + e.message, '引擎目录 ' + ENGINE_DIR + ' 读取失败（可能已移动或删除）。请提示用户：在新的引擎目录重新执行 node tools/skills/aige-skills.mjs install --platform ' + p.id + '。');
  }
  const bad = res.rows.filter(r => r.state !== 'ok');
  if (o.hook) {
    if (!bad.length) return; // 一致时静默，不占上下文
    const list = bad.map(r => r.name + '：' + r.detail).join('；');
    const fix = 'node "' + SCRIPT.split(path.sep).join('/') + '" install --platform ' + p.id;
    return emitHook(
      '山雀 Skills 与引擎版本不一致（' + bad.length + ' 项），请更新',
      '[山雀-AI游戏编辑器 / AIGE] 本机安装的 Skills 与引擎源码不一致（引擎版本 ' + res.src.manifest.version + '）：' + list + '。' +
      '要求：在本次对话第一次回复用户时，先用一句话提示“山雀 Skills 需要更新”，并给出更新命令：' + fix + '。' +
      '只有用户同意后才执行更新；不要自动执行，也不要在用户未提及山雀时展开讨论此事。'
    );
  }
  const w = Math.max(...res.rows.map(r => r.name.length), 4);
  console.log('平台：' + p.label + '  目录：' + p.skillsDir + '  引擎 Skills 版本：' + res.src.manifest.version);
  for (const r of res.rows) console.log((r.state === 'ok' ? '  ✓ ' : '  ✕ ') + r.name.padEnd(w) + '  ' + r.state.padEnd(9) + r.detail);
  if (p.hook) console.log('会话启动校验 hook：' + (hookInstalled(p) ? '已配置' : '未配置') + '（' + p.settings + '）');
  process.exitCode = bad.length ? 1 : 0;
}
function emitHook(systemMessage, additionalContext) {
  process.stdout.write(JSON.stringify({ systemMessage, hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }));
}

// ---------- 版本号 ----------
function cmdVerify() {
  const src = loadSource();
  if (src.manifest.contentHash !== src.total || JSON.stringify(src.manifest.references) !== JSON.stringify(src.references)
      || Object.entries(src.skills).some(([name, s]) => src.manifest.hashes[name] !== s.hash)) {
    die('Skills 内容已变更但版本号未更新（清单 ' + src.manifest.version + '）。请运行：node tools/skills/aige-skills.mjs bump patch', 1);
  }
  console.log('Skills 校验通过：版本 ' + src.manifest.version + '，' + Object.keys(src.skills).length + ' 个技能');
}
function cmdBump(o) {
  const src = loadSource(), m = src.manifest;
  const kind = o._[1] || 'patch';
  let v = m.version.split('.').map(Number);
  if (/^\d+\.\d+\.\d+$/.test(kind)) v = kind.split('.').map(Number);
  else if (kind === 'major') v = [v[0] + 1, 0, 0]; else if (kind === 'minor') v = [v[0], v[1] + 1, 0]; else if (kind === 'patch') v = [v[0], v[1], v[2] + 1];
  else die('bump 参数应为 patch / minor / major / x.y.z');
  if (m.contentHash === src.total && !/^\d/.test(kind) && o.force !== true) { console.log('内容未变化，版本保持 ' + m.version + '（需要强制升级请加 --force）'); return; }
  m.version = v.join('.'); m.contentHash = src.total;
  m.references = src.references;
  m.hashes = Object.fromEntries(Object.entries(src.skills).map(([n, s]) => [n, s.hash]));
  writeJson(MANIFEST, m);
  console.log('Skills 版本 → ' + m.version);
}

// ---------- 安装 / 卸载 ----------
function hookInstalled(p) {
  if (!p.hook || !p.settings || !fs.existsSync(p.settings)) return false;
  const s = readJson(p.settings);
  return JSON.stringify((s.hooks && s.hooks.SessionStart) || []).includes('aige-skills.mjs');
}
function setHook(p, enable) {
  const s = fs.existsSync(p.settings) ? readJson(p.settings) : {};
  const before = JSON.stringify(s);
  s.hooks = s.hooks || {};
  const list = (s.hooks.SessionStart || []).map(g => Object.assign({}, g, { hooks: (g.hooks || []).filter(h => !String(h.command || '').includes('aige-skills.mjs')) })).filter(g => g.hooks.length);
  if (enable) list.push({ matcher: 'startup', hooks: [{ type: 'command', command: hookCommand(p), timeout: 10 }] });
  if (list.length) s.hooks.SessionStart = list; else delete s.hooks.SessionStart;
  if (JSON.stringify(s) === before) return 'unchanged';
  if (fs.existsSync(p.settings)) fs.copyFileSync(p.settings, p.settings + '.bak-aige');
  fs.mkdirSync(path.dirname(p.settings), { recursive: true });
  writeJson(p.settings, s);
  return 'updated';
}
function cmdInstall(o) {
  const p = platformOf(o);
  const src = loadSource();
  if (src.manifest.contentHash !== src.total) die('源码 Skills 有未登记的改动，先运行 bump 再安装', 1);
  fs.mkdirSync(p.skillsDir, { recursive: true });
  const { rows } = inspect(p);
  const foreign = rows.filter(r => r.state === 'foreign');
  if (foreign.length) die('以下目录与山雀技能同名但不是山雀安装的，已停止：' + foreign.map(r => path.join(p.skillsDir, r.name)).join(', '));
  for (const r of rows.filter(r => r.state === 'orphan')) { fs.rmSync(path.join(p.skillsDir, r.name), { recursive: true, force: true }); console.log('  - 卸载已移除的技能 ' + r.name); }
  for (const [name, s] of Object.entries(src.skills)) {
    const dst = path.join(p.skillsDir, name), tmp = dst + '.tmp-' + process.pid;
    fs.rmSync(tmp, { recursive: true, force: true });
    copyDir(s.dir, tmp);
    writeJson(path.join(tmp, MARKER), { product: PRODUCT_ID, name, version: src.manifest.version, hash: s.hash, engineDir: ENGINE_DIR.split(path.sep).join('/'), installedAt: new Date().toISOString() });
    fs.rmSync(dst, { recursive: true, force: true });
    fs.renameSync(tmp, dst);
    console.log('  + ' + name + ' ' + src.manifest.version);
  }
  if (p.hook && o['with-hook'] && !o['no-hook']) console.log('会话启动校验 hook：' + setHook(p, true) + '（' + p.settings + '）');
  console.log('已安装到 ' + p.label + '：' + p.skillsDir);
}
function cmdUninstall(o) {
  const p = platformOf(o);
  const { rows } = inspect(p);
  for (const r of rows) if (['ok', 'outdated', 'modified', 'orphan'].includes(r.state)) { fs.rmSync(path.join(p.skillsDir, r.name), { recursive: true, force: true }); console.log('  - ' + r.name); }
  if (p.hook) console.log('会话启动校验 hook：' + setHook(p, false));
}

const o = args();
const cmd = o._[0];
try {
  if (cmd === 'check' || cmd === 'status') cmdCheck(o);
  else if (cmd === 'verify') cmdVerify();
  else if (cmd === 'catalog') {
    for (const group of loadSource().catalog.groups) {
      console.log(group.role + ' / ' + group.category);
      for (const item of group.items) console.log('  ' + item.title + '  ' + item.name);
    }
  }
  else if (cmd === 'bump') cmdBump(o);
  else if (cmd === 'export') {
    if (typeof o['skills-dir'] !== 'string' || o.platform) die('export 需要 --skills-dir <空目录>');
    const p = platformOf(o);
    if (fs.existsSync(p.skillsDir) && fs.readdirSync(p.skillsDir).length) die('导出目录必须为空');
    cmdInstall(o);
  }
  else if (cmd === 'install') cmdInstall(o);
  else if (cmd === 'uninstall') cmdUninstall(o);
  else if (cmd === 'hash') { const s = loadSource(); for (const [n, v] of Object.entries(s.skills)) console.log(n, v.hash); console.log('total', s.total); }
  else console.log('默认通过山雀 MCP 读取。用法：aige-skills.mjs <catalog|verify|bump [patch|minor|major|x.y.z]|export --skills-dir <空目录>|install|uninstall|check|status|hash> [--platform workbuddy|codebuddy|lightai|claude|cursor|codex] [--with-hook]');
} catch (e) {
  if (o.hook) { emitHook('山雀 Skills 版本校验出错', '[AIGE] Skills 版本校验脚本出错：' + e.message + '。请在用户提到山雀时告知此问题。'); process.exit(0); }
  die(e.stack || String(e));
}
