import { promises as fs } from 'node:fs';
import path from 'node:path';
import { newId, parseProject, parseScene, serializeScene, toFileText } from '@aige/core';
import { resolveModules } from '@aige/scripting';
import { CoreError } from './errors';
import { initializeCloud } from './product/cloud';
import { atomicWrite } from './fsutil';

export interface CreateProjectOptions {
  templateDir: string;
  dest: string;
  name: string;
  displayName?: string;
  modules?: string[];
  engineHome?: string;
}

/** 从模板复制出一个新项目：重写项目名，并给场景和实体生成新的 ID。 */
export async function createProject(o: CreateProjectOptions): Promise<string> {
  if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(o.name)) {
    throw new CoreError('VALIDATION_FAILED', '项目名只能用小写字母、数字、- 和 _，并以字母或数字开头', [{ path: 'name', reason: '例如 my-game' }]);
  }
  const dest = path.resolve(o.dest);
  try {
    const items = await fs.readdir(dest);
    if (items.length) throw new CoreError('CONFLICT', '目标目录已存在且不为空：' + dest, [], ['换一个项目名，或用 project_open 打开已有项目']);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  try { await fs.access(path.join(o.templateDir, 'project.json')); } catch { throw new CoreError('NOT_FOUND', '模板不存在：' + o.templateDir); }
  // 先验证全部依赖，失败时不创建半成品目录。仅接受引擎随附的包名。
  const additions: Record<string, string> = {};
  if (o.modules?.length) {
    if (o.modules.some((key) => !/^@aige\/mod-[a-z][a-z0-9-]*$/.test(key))) {
      throw new CoreError('VALIDATION_FAILED', 'modules 只接受 @aige/mod- 开头的内置模块名');
    }
    const { modules, diagnostics } = await resolveModules(o.templateDir, o.engineHome, o.modules);
    if (diagnostics.length) throw new CoreError('VALIDATION_FAILED', '模块依赖检查失败', diagnostics.map((d) => ({ path: 'modules', reason: d.message })));
    for (const m of modules) if (!m.local) additions[m.name] = m.version;
  }
  await fs.cp(o.templateDir, dest, { recursive: true });
  // 模板里的 .gitignore 用 gitignore.txt 保存（打包工具会丢弃点文件）
  await fs.rename(path.join(dest, 'gitignore.txt'), path.join(dest, '.gitignore')).catch(() => {});
  // 空的 scripts/ 在模板里靠 .gitkeep 占位，安装包里会被丢掉：这里补上目录
  await fs.mkdir(path.join(dest, 'scripts'), { recursive: true });

  const pjPath = path.join(dest, 'project.json');
  const pj = parseProject(await fs.readFile(pjPath, 'utf8'));
  if (o.modules?.length) pj.modules = { ...additions, ...pj.modules };
  pj.name = o.name;
  pj.displayName = o.displayName ?? o.name;
  await atomicWrite(pjPath, toFileText(pj));

  await initializeCloud(dest);
  const scenesDir = path.join(dest, 'scenes');
  const walk = async (dir: string): Promise<string[]> => {
    const out: string[] = [];
    for (const it of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const abs = path.join(dir, it.name);
      if (it.isDirectory()) out.push(...(await walk(abs)));
      else if (it.name.endsWith('.scene.json')) out.push(abs);
    }
    return out;
  };
  for (const file of await walk(scenesDir)) {
    const doc = parseScene(await fs.readFile(file, 'utf8'));
    const map = new Map(doc.entities.map((e) => [e.id, newId('e')] as const));
    doc.id = newId('s');
    for (const e of doc.entities) { e.id = map.get(e.id)!; if (e.parent) e.parent = map.get(e.parent) ?? null; }
    await atomicWrite(file, serializeScene(doc));
  }
  return dest;
}
