import type { translator } from './i18n';

type Text = ReturnType<typeof translator>;

// Only call this on editor actions. Keep persisted labels, object names and IDs intact.
export function historyLabel(raw: string, tx: Text): string {
  if (tx.locale !== 'en') return raw;
  const match = /^(新建 Tilemap|Tilemap 换图块集|调整镜头|新建|删除|复制|重命名|修改|移除|移动|旋转|缩放|放置模型|天光使用|新建天光|放置精灵|打组|解组|显示|隐藏|新建文件夹|重命名文件夹|移动文件夹|删除文件夹|新建界面|添加|移动控件|缩放控件|删除控件|粘贴|创建副本|显示控件|隐藏控件|界面设置|清除|锚点|绑定|取消绑定) (.+)$/.exec(raw);
  if (match) {
    const [, verb, name] = match;
    let target = name!;
    if (verb === '删除' || verb === '复制') target = target.replace(/^(\d+) 个实体$/, '$1 entities');
    if (verb === '粘贴') target = target.replace(/^(\d+) 个控件$/, '$1 widgets');
    if (verb === '修改' || verb === '移除') target = target.replace(/^(.+) 的 (\S+)$/, '$1 · $2');
    if (verb === '删除文件夹') target = target.replace(/（保留里面的对象）$/, ' (keep objects)');
    if (verb === '新建文件夹') target = target.replace(' 并移入 ', ' and move in ');
    return tx.label(verb!) + ' ' + target;
  }
  return tx.label(raw)
    .replace(/^给 (.+) 添加 (\S+)$/, 'Add $2 to $1')
    .replace(/^给 (.+) 赋材质 (.+)$/, 'Apply $2 to $1')
    .replace(/^调整 (.+) 的父实体$/, 'Reparent $1')
    .replace(/^把 (.+) 挂到 (.+) 下$/, 'Move $1 under $2')
    .replace(/^把 (.+) 移到文件夹 (.+)$/, 'Move $1 to folder $2')
    .replace(/^把 (.+) 移到根$/, 'Move $1 to root');
}

// Match messages produced by Core, preserving file paths, counts and error details.
export function workflowDetail(c: { id: string; detail?: string; manual: boolean }, tx: Text) {
  const raw = c.detail ?? '';
  if (tx.locale === 'zh-CN') return raw;
  if (c.manual && raw.startsWith('需要询问用户后')) return 'Ask the user, then run workflow_update(action="confirm", check="' + c.id + '").';
  if (raw.startsWith('引擎还没有提供这项自动检查')) return 'Automatic check unavailable. Confirm with the user and run workflow_update(action="confirm", check="' + c.id + '").';
  return tx.label(raw)
    .replace(/^缺少 /, 'Missing ')
    .replace(/^(.+) 缺少章节：/, '$1 · Missing sections · ')
    .replace(/^检查出错：/, 'Check failed · ')
    .replace(/^最近一次运行有 (\d+) 条报错：/, 'Latest run · $1 errors · ')
    .replace(/^现在有 (\d+) 张表，至少需要 (\d+) 张（.*）$/, '$1 tables. Need at least $2 (tables/<name>.schema.json + .table.json).')
    .replace(/^project_validate 有 (\d+) 个错误，例如 /, 'project_validate · $1 errors · ')
    .replace(/^脚本有 (\d+) 个错误，例如 /, '$1 script errors · ')
    .replace(/^(\d+) 处悬空引用，例如 /, '$1 dangling references · ')
    .replace(/^(\d+) 个资产检查不通过：/, '$1 failed asset checks · ')
    .replace(/^模型实体 (\d+) \/ 可见实体 (\d+)（(\d+)%）$/, '$1 models / $2 visible entities ($3%)')
    .replace(/^启动场景 (.+) 里没有 Tilemap：用 tilemap_edit\(create=…\) 画关卡$/, 'No Tilemap in $1. Create one with tilemap_edit(create=…).')
    .replace(/^启动场景 (.+) 还没有烘焙导航网格：用 navmesh_bake$/, 'No navigation mesh in $1. Run navmesh_bake.')
    .replace(/^覆盖率低于 ([\d.]+)% 或已过期：/, 'Coverage below $1% or out of date · ')
    .replace(/^找不到出生点和出口：.*至少两个 (\S+) 标记点$/, 'Add SpawnPoint and Goal components or player and goal tags. For 3D, a prefab can also use at least two $1 markers.')
    .replace(/：有端点不在任何可行走区域；连通区域 /, ' · Endpoint outside walkable areas · Islands ')
    .replace(/：分别在区域 (\d+) 和 (\d+)，走不过去；连通区域 /, ' · No path between islands $1 and $2 · Islands ')
    .replace(/ 块，最大一块占 (\d+)%（按连通区域 XZ 包围盒判定）$/, ', largest $1% (XZ bounds)')
    .replace(/^最近一次构建失败：/, 'Last build failed · ')
    .replace(/^([\d.]+) MB 超过预算 ([\d.]+) MB（settings\/build.json 的 maxSizeMB）$/, '$1 MB exceeds $2 MB (maxSizeMB in settings/build.json)')
    .replace(/^Bot (.+) (\d+) 局，通关率 (\d+)%，平均 ([\d.]+) 秒（(.+)）/, 'Bot $1 · $2 runs · $3% cleared · mean $4 s ($5)')
    .replace(/：没有通关的局$/, ' · No clears')
    .replace(/：平均用时超过 ([\d.]+) 秒$/, ' · Mean time exceeds $1 s')
    .replace(/：按跳高 ([\d.]+) 格、跳远 ([\d.]+) 格到不了（最近还差 ([\d.]+) 格）；检查坑是不是太宽、台阶是不是太高$/, ' · Unreachable with jump height $1 and distance $2 tiles. Short by $3 tiles. Check gaps and step heights.')
    .replace(/^只有 (\d+) \/ (\d+) 个精灵有贴图（目标 ≥ (\d+)%）$/, '$1 / $2 sprites have textures (target ≥ $3%)');
}
