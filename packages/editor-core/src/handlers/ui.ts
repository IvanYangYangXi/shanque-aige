// Core RPC：游戏界面（ui/*.ui.json，docs/07 第 13 节）。server.ts 里一行合并进方法表。
import {
  layoutScreen, listBindings, screenMetrics, UI_ANCHORS, UI_CLICK_EVENT, UI_COMMON_FIELDS, UI_STYLE_FIELDS, UI_TYPE_FIELDS, UI_WIDGET_TYPES, bindableKeys,
  type UiEditOp, type UiFieldDef,
} from '@aige/core';
import { CoreError } from '../errors';
import type { TxnSource } from '../history';
import type { ProjectService } from '../project';
import { uiDocs } from '../ui-docs';

type Handler = (params: Record<string, unknown>, client: { role: string }) => Promise<unknown>;
const src = (c: { role: string }, params: Record<string, unknown>): TxnSource => (c.role === 'mcp' || params.source === 'ai' ? 'ai' : 'user');
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const FENCE = '\x60\x60\x60';

const fieldRow = (f: UiFieldDef) => '| ' + f.key + ' | ' + f.label + ' | ' + f.kind + (f.options ? '：' + f.options.join(' / ') : '') + ' | ' + JSON.stringify(f.default) + ' | ' + (f.bindable ? '可绑定' : '') + (f.help ? ' ' + f.help : '') + ' |';

/** sdk_docs(topic="ui") 的内容：格式、控件属性表（从 Schema 生成）、绑定、事件、脚本 API */
export function describeUi(): string {
  const parts = [
    '# 游戏界面（ui/<名字>.ui.json，format "aige.ui/1"）',
    '一个文件一个界面（hud、pause、upgrade-choice……）。用 **ui_edit** 搭建和修改（校验后写入，一次调用一个可撤销事务），ui_query 查看结构和布局；不要手写大段 JSON。运行中改界面立即生效（保留游戏状态和界面变量）。',
    '',
    '## 界面设置（ui_edit 的 settings，或 op=screen 的 set）',
    '| 字段 | 说明 | 默认 |', '|---|---|---|',
    '| ref | 参考分辨率 [宽, 高]，控件的位置和尺寸都按它写 | [1920, 1080] |',
    '| scale | 缩放：height 按高（宽屏两边多出空间，推荐横屏游戏）/ width 按宽（竖屏）/ fit 完整显示 | height |',
    '| visible | 开始运行时是否显示（暂停菜单、三选一等设为 false，脚本 show()） | true |',
    '| layer | 叠放顺序，大的在上面 | 0 |',
    '| safePadding | 额外安全边距 [左, 上, 右, 下]（参考像素），在设备安全区（刘海）和编辑器运行工具栏之外再留 | [0,0,0,0] |',
    '| vars | 变量默认值 { gold: 0 }；脚本 ui.screen(名字).set(变量, 值) 修改；编辑器预览用默认值 | {} |',
    '',
    '## 布局',
    '- anchor（锚点）：' + UI_ANCHORS.join('、') + '。9 个点：pos 是控件同名点相对父容器同名点的偏移（x 向右、y 向下，参考像素），例如 top-right + pos [-20, 20] 表示离右上角各 20；size 是宽高。',
    '- 拉伸：stretch 两个方向都拉伸；top-stretch / middle-stretch / bottom-stretch 只横向拉伸；left-stretch / center-stretch / right-stretch 只竖向拉伸。拉伸方向上用 margin [左, 上, 右, 下] 表示离父容器各边的距离，pos / size 在这个方向上不用。',
    '- Panel.layout = row / column / grid 时子控件按顺序排（用各自的 size，忽略锚点），gap 间距、padding 内边距、align 交叉轴对齐（stretch 拉满）、justify 主轴分布、grid 用 columns。隐藏的子控件不占位。',
    '- List：子控件是每一项的模板，按 items（数组，通常 bind.items = "var:列表"）重复，每项尺寸 itemSize，排布同 Panel。',
    '',
    '## 控件类型和属性',
    '公共属性（所有控件）：',
    '| 属性 | 名称 | 类型 | 默认 | 说明 |', '|---|---|---|---|---|',
    ...UI_COMMON_FIELDS.map(fieldRow),
    '',
    'style（所有控件，只写需要的项）：',
    '| 属性 | 名称 | 类型 | 默认 | 说明 |', '|---|---|---|---|---|',
    ...UI_STYLE_FIELDS.map(fieldRow),
    '',
  ];
  for (const t of UI_WIDGET_TYPES) {
    parts.push('### ' + t + (t === 'Panel' || t === 'List' ? '（容器）' : '') + (['Button', 'ActionBar', 'Cards', 'Dialog'].includes(t) ? '（点击发 ' + UI_CLICK_EVENT + '）' : ''));
    parts.push('| 属性 | 名称 | 类型 | 默认 | 说明 |', '|---|---|---|---|---|', ...UI_TYPE_FIELDS[t].map(fieldRow));
    parts.push('可绑定：' + bindableKeys(t).join('、'), '');
  }
  parts.push(
    '## 数据绑定（bind: { 属性: 表达式 }，或文字里写 {表达式}）',
    '| 表达式 | 含义 |', '|---|---|',
    '| var:gold | 界面变量（脚本 ui.screen("hud").set("gold", 120)）；可以写路径 var:hero.name |',
    '| entity:Player Health.current | 名为 Player（或 id）的实体的组件字段，运行中每帧读取 |',
    '| tag:player Health.max | 第一个带 player 标签的实体的组件字段 |',
    '| item:name / index | List 模板里：当前项的字段 / 序号 |',
    '格式后缀：|int、|ceil、|floor、|fixed1（1 位小数）、|percent。文字插值：Text.text = "金币 {var:gold}"、ProgressBar.label = "{value|int} / {max}"（value、max、percent 是进度条自己的值）。',
    '例：血条 { "type": "ProgressBar", "bind": { "value": "entity:Player Health.current", "max": "entity:Player Health.max" }, "label": "{value|ceil} / {max}" }。',
    '',
    '## 事件（脚本里读）',
    'Button、ActionBar 的格子（含快捷键 key）、Cards 的卡片、Dialog 的按钮被点击时发 **' + UI_CLICK_EVENT + '**：{ screen, id, index?, item? }（index 是格子 / 卡片 / 按钮的序号；List 模板里的按钮带 index 和 item）。',
    FENCE + 'ts',
    "import { defineSystem, events, ui } from '@aige/sdk';",
    "defineSystem({ name: 'Game.Ui', phase: 'logic', update({ world }) {",
    "  for (const e of events.read<{ screen: string; id: string; index?: number }>('" + UI_CLICK_EVENT + "')) {",
    "    if (e.screen === 'hud' && e.id === 'pauseBtn') ui.screen('pause').show();",
    '  }',
    "  ui.screen('hud').set('gold', 120);",
    '} });',
    FENCE,
    '无头模拟（sim_run）里界面不显示，set / get / show / hide 照常可用，不会有点击事件。旧的代码式 API（ui.bar / ui.text / ui.actionBar / ui.cards / ui.dialog）继续可用。',
    '',
    '## ui_edit 操作',
    '| op | 字段 | 说明 |', '|---|---|---|',
    '| create | type、ref?、id?、parent?（id 或同批的 ref）、index?、其余属性直接写（anchor、pos、size、text、style、bind……） | 新建控件；id 不写自动生成 w_xxxxxx，建议给要在脚本里用的控件起好读的 id（例如 pauseBtn） |',
    '| update | id、set { 点路径: 值 }、unset [点路径] | 例：set { "anchor": "top-right", "pos": [-20, 20], "style.color": "#ffd166", "bind.value": "entity:Player Health.current" }；set { "id": "新id" } 改 id |',
    '| delete | id | 连同子控件 |',
    '| reparent | id、parent（null 为根）、index? | 换父容器 |',
    '| move | id、index?（同级顺序，0 在最底下）、pos?（新偏移）、by?（平移 [dx, dy]） | 调整层级或位置 |',
    '| duplicate | id、ref?、offset? | 复制（含子控件，新 id） |',
    '| screen | set { ref / scale / visible / layer / safePadding / vars.<变量> }、unset [vars.<变量>] | 改界面设置 |',
  );
  return parts.join('\n');
}

export function uiHandlers(host: { project: ProjectService }): Record<string, Handler> {
  const p = host.project;
  const S = uiDocs(p);
  return {
    'uiDoc.list': async () => { await S.ready; return { screens: S.list() }; },
    'uiDoc.all': async () => { await S.ready; return { docs: S.all() }; },
    'uiDoc.get': async (params) => {
      await S.ready;
      const e = S.get(String(params.screen ?? ''));
      const out: Record<string, unknown> = { name: e.name, path: e.path, doc: e.doc, error: e.error, issues: e.issues };
      if (e.doc) {
        const res = Array.isArray(params.resolution) && params.resolution.length === 2 ? (params.resolution as number[]).map(Number) : null;
        if (res || params.layout === true) {
          const [w, h] = res ?? e.doc.ref;
          const m = screenMetrics(e.doc, w!, h!);
          const rects = layoutScreen(e.doc, m.width, m.height);
          const r1 = (n: number) => Math.round(n * 10) / 10;
          out.layout = { resolution: [w, h], scale: Math.round(m.scale * 1000) / 1000, root: [r1(m.width), r1(m.height)], rects: Object.fromEntries([...rects].map(([id, r]) => [id, [r1(r.x), r1(r.y), r1(r.w), r1(r.h)]])) };
        }
        out.bindings = listBindings(e.doc);
        out.warnings = S.checkRefs(e.doc).warnings.map((w) => w.path + '：' + w.reason);
      }
      return out;
    },
    'uiDoc.edit': async (params, c) => S.edit({
      screen: String(params.screen ?? ''), ops: params.ops as UiEditOp[] | undefined, create: params.create === true,
      settings: params.settings as Record<string, unknown> | undefined, label: str(params.label), dryRun: params.dryRun === true || params.dry_run === true,
    }, src(c, params)),
    'uiDoc.delete': async (params, c) => {
      if (!str(params.screen)) throw new CoreError('VALIDATION_FAILED', '缺少 screen');
      return S.remove(String(params.screen), params.confirm === true, src(c, params));
    },
    'docs.ui': async () => ({ markdown: describeUi() }),
  };
}
