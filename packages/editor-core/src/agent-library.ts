import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { JSON_SCHEMA, load } from 'js-yaml';
import { readPlugin } from '@aige/scripting';
import { CoreError } from './errors';

type Labels = {
  role: string; roleEn: string; category: string; categoryEn: string;
  title: string; titleEn: string; prompt: string; promptEn: string;
};
type Frontmatter = { name: string; description: string; metadata?: Record<string, string> };
export interface AgentEntry {
  info: Labels & { name: string; source: string; version: string; description: string };
  frontmatter: Frontmatter;
  files: Map<string, { text: string; digest: string; size: number; mimeType: string }>;
}
export interface AgentLibrary {
  version: string;
  entries: Map<string, AgentEntry>;
  warnings: string[];
}

const validName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const reference = /^references\/[a-zA-Z0-9_-]+\.(md|json|txt)$/;
const invalid = (message: string): never => { throw new CoreError('VALIDATION_FAILED', message); };

// No caller-provided paths. Refuse symlinks, junctions and non-regular files at every level.
function localFile(root: string, rel: string) {
  let file = root;
  for (const part of rel.split('/')) {
    if (!part || part === '.' || part === '..' || /[:\\]/.test(part)) invalid('非法资料路径');
    file = path.join(file, part);
    if (lstatSync(file).isSymbolicLink()) invalid('不可读取链接文件 ' + rel);
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 1024 * 1024) invalid('资料格式或长度异常 ' + rel);
  return readFileSync(file, 'utf8');
}

function entry(root: string, name: string, refs: string[], source: string, version: string, expected?: string): AgentEntry {
  if (!validName.test(name) || name.length > 64 || !Array.isArray(refs) || refs.length > 511 ||
      refs.some(r => typeof r !== 'string' || !reference.test(r)) || new Set(refs).size !== refs.length) invalid('无效的资料清单');
  const files: AgentEntry['files'] = new Map();
  const hash = createHash('sha256');
  let total = 0;
  for (const rel of ['SKILL.md', ...refs].sort()) {
    const text = localFile(root, 'skills/' + name + '/' + rel);
    const size = Buffer.byteLength(text);
    total += size;
    if (total > 16 * 1024 * 1024) invalid('资料过大');
    const digest = 'sha256:' + createHash('sha256').update(text).digest('hex');
    const mimeType = rel.endsWith('.md') ? 'text/markdown' : rel.endsWith('.json') ? 'application/json' : 'text/plain';
    files.set(rel, { text, size, digest, mimeType });
    // The engine manifest normalizes CRLF. MCP digests above cover exact response bytes.
    const normalized = text.replace(/\r\n/g, '\n');
    hash.update(rel + '\0' + Buffer.byteLength(normalized) + '\0' + normalized + '\0');
  }
  if (source === 'engine' && expected !== 'sha256:' + hash.digest('hex')) invalid('内容与清单不匹配');
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(files.get('SKILL.md')!.text);
  const frontmatter = load(header?.[1] ?? '', { schema: JSON_SCHEMA }) as Frontmatter;
  if (frontmatter?.name !== name || typeof frontmatter.description !== 'string' || !frontmatter.description.trim()) invalid('缺少名称或描述');
  const description = frontmatter.description;
  const info = { name, source, version, description, title: name, titleEn: name, prompt: description, promptEn: description,
    role: '通用', roleEn: 'General', category: '引擎', categoryEn: 'Engine' };
  return { info, frontmatter, files };
}

function label(item: AgentEntry, group: Labels, row: Labels) {
  for (const key of ['role', 'roleEn', 'category', 'categoryEn', 'title', 'titleEn', 'prompt', 'promptEn'] as const) {
    const value = key.startsWith('role') || key.startsWith('category') ? group[key] : row[key];
    if (typeof value !== 'string' || !value.trim()) invalid('缺少分类或提示词');
    item.info[key] = value;
  }
}

// New builds declare exact files. For older builds verify the complete directory hash before exposing references.
function legacyRefs(home: string, name: string) {
  const folder = path.join(home, 'skills', name, 'references');
  if (!existsSync(folder)) return [];
  if (lstatSync(folder).isSymbolicLink()) invalid('不支持链接目录');
  return readdirSync(folder).map(n => 'references/' + n);
}

function builtins(home: string, raw: string): AgentLibrary {
  const m = JSON.parse(raw);
  if (m.format !== 'aige.skills/1' || !Array.isArray(m.skills) || typeof m.version !== 'string') invalid('引擎缺少有效的技能清单');
  const lib: AgentLibrary = { version: m.version, entries: new Map(), warnings: [] };
  for (const name of m.skills) {
    if (typeof name !== 'string' || !validName.test(name) || lib.entries.has(name)) invalid('技能名称无效或重复');
    try {
      const refs = m.references ? m.references[name] ?? [] : legacyRefs(home, name);
      lib.entries.set(name, entry(home, name, refs, 'engine', m.version, m.hashes?.[name]));
    } catch { lib.warnings.push(name + ' 未通过完整性或格式校验'); }
  }
  const index = lib.entries.get('aige-guide')?.files.get('references/catalog.json');
  if (index) {
    for (const group of JSON.parse(index.text).groups) {
      for (const row of group.items) {
        const item = lib.entries.get(row.name);
        if (item) {
          label(item, group, row);
          // Keep the same ordering in MCP and the editor as in the role catalog.
          lib.entries.delete(row.name);
          lib.entries.set(row.name, item);
        }
      }
    }
  }
  return lib;
}

function addPlugins(lib: AgentLibrary, home: string, project: string) {
  const { modules = {} } = JSON.parse(readFileSync(path.join(project, 'project.json'), 'utf8'));
  const enabled = Array.isArray(modules) ? modules.map(id => [id, '*']) : Object.entries(modules);
  for (const [id, wanted] of enabled) {
    // Project-local plugins are not trusted sources of instructions.
    if (typeof id !== 'string' || !/^@aige\/mod-[a-z][a-z0-9-]*$/.test(id)) continue;
    const folder = id.slice(6);
    try {
      const pkg = JSON.parse(localFile(home, 'modules/' + folder + '/package.json'));
      if (!pkg.aige?.skills) continue;
      if (pkg.name !== id || !readPlugin(pkg.aige.plugin) || !/^\d+\.\d+\.\d+$/.test(pkg.version) ||
          ![pkg.version, '*', 'workspace:*'].includes(wanted) ||
          !Array.isArray(pkg.aige.skills)) invalid('无效插件声明');
      const pending = new Map<string, AgentEntry>();
      for (const row of pkg.aige.skills) {
        if (!row.name.startsWith(folder + '-') || lib.entries.has(row.name) || pending.has(row.name)) invalid('名称冲突');
        const item = entry(path.join(home, 'modules', folder), row.name, row.references ?? [], id, pkg.version);
        label(item, row, row);
        pending.set(row.name, item);
      }
      for (const [name, item] of pending) lib.entries.set(name, item);
    } catch { lib.warnings.push(id + ' 的扩展资料不可用'); }
  }
}

// Cache immutable verified built-ins only. Project membership is evaluated again on every request.
export function createAgentLibrary() {
  let cache: { home: string; raw: string; library: AgentLibrary } | undefined;
  return (engine: string, project?: string | null): AgentLibrary => {
    const home = realpathSync(engine);
    const raw = localFile(home, 'skills/skills.json');
    if (cache?.home !== home || cache.raw !== raw) cache = { home, raw, library: builtins(home, raw) };
    const { version, entries, warnings } = cache.library;
    const lib = { version, entries: new Map(entries), warnings: [...warnings] };
    if (project) addPlugins(lib, home, project);
    return lib;
  };
}
