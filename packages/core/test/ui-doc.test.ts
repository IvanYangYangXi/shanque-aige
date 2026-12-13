import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  anchorRect, applyUiEdit, checkBinding, emptyUiDoc, flowRects, formatTemplate, headlessServices, layoutScreen, listBindings, makeWidget, normalizeUiDoc,
  parseBinding, parseUiDoc, rectToLayout, resolveBinding, screenMetrics, UI_ANCHORS, UiEditError, type UiDoc,
} from '../src';

const hud = (): UiDoc => ({
  ...emptyUiDoc('hud'),
  vars: { gold: 0 },
  widgets: [
    makeWidget('ProgressBar', 'hp', { anchor: 'bottom-left', pos: [40, -40], size: [400, 30], bind: { value: 'entity:Player Health.current', max: 'entity:Player Health.max' }, label: '{value|ceil} / {max}' }),
    makeWidget('Text', 'gold', { anchor: 'top-right', pos: [-20, 20], size: [200, 40], text: '金币 {var:gold}' }),
    makeWidget('Panel', 'bar', { anchor: 'bottom', pos: [0, -10], size: [300, 60], layout: 'row', gap: 10, padding: [10, 10, 10, 10], children: [makeWidget('Button', 'a', { size: [80, 40] }), makeWidget('Button', 'b', { size: [80, 40] })] }),
  ],
});

describe('界面格式校验', () => {
  it('合法文件规范化后补默认字段', () => {
    const { doc, issues } = normalizeUiDoc(JSON.parse(JSON.stringify(hud())), 'hud');
    expect(issues).toEqual([]);
    expect(doc.ref).toEqual([1920, 1080]);
    expect(doc.widgets[0]!.direction).toBe('ltr');
    expect(parseUiDoc(JSON.stringify(doc), 'hud').widgets.length).toBe(3);
  });
  it('报告未知类型、重复 id、错误锚点、坏颜色、非容器子控件、错误绑定', () => {
    const { issues } = normalizeUiDoc({
      format: 'aige.ui/1', name: 'x', widgets: [
        { id: 'a', type: 'Nope' },
        { id: 'b', type: 'Text', anchor: 'middle', pos: [0, 0], size: [1, 1], style: { color: 'red' } },
        { id: 'b', type: 'Text', pos: [0, 0], size: [1, 1], children: [] },
        { id: 'c', type: 'ProgressBar', bind: { value: 'Player.Health' } },
        { id: 'd', type: 'Text', bind: { text: 'item:name' } },
      ],
    }, 'x');
    const reasons = issues.map((i) => i.path + ' ' + i.reason).join('\n');
    expect(reasons).toMatch(/widgets\[0\]\.type 未知控件类型/);
    expect(reasons).toMatch(/widgets\[1\]\.anchor/);
    expect(reasons).toMatch(/style\.color 颜色格式/);
    expect(reasons).toMatch(/id 重复/);
    expect(reasons).toMatch(/不能有子控件/);
    expect(reasons).toMatch(/bind\.value 格式/);
    expect(reasons).toMatch(/item: 和 index 只能用在 List/);
  });
  it('format 和文件名必须对', () => {
    expect(normalizeUiDoc({ format: 'x', name: 'a' }, 'b').issues.map((i) => i.path)).toEqual(['format', 'name']);
    expect(() => parseUiDoc('{', 'a')).toThrow(/JSON/);
  });
});

describe('布局计算', () => {
  it('9 点锚点和拉伸', () => {
    const r = (anchor: (typeof UI_ANCHORS)[number]) => anchorRect({ anchor, pos: [10, 20], size: [100, 50], margin: [5, 6, 7, 8] }, 1000, 500);
    expect(r('top-left')).toEqual({ x: 10, y: 20, w: 100, h: 50 });
    expect(r('center')).toEqual({ x: 460, y: 245, w: 100, h: 50 });
    expect(r('bottom-right')).toEqual({ x: 910, y: 470, w: 100, h: 50 });
    expect(r('stretch')).toEqual({ x: 5, y: 6, w: 988, h: 486 });
    expect(r('top-stretch')).toEqual({ x: 5, y: 20, w: 988, h: 50 });
    expect(r('right-stretch')).toEqual({ x: 910, y: 6, w: 100, h: 486 });
  });
  it('rectToLayout 是 anchorRect 的逆运算（所有锚点）', () => {
    for (const a of UI_ANCHORS) {
      const want = { x: 123, y: 45, w: 210, h: 66 };
      const lay = rectToLayout(a, want, 1000, 500);
      expect(anchorRect({ anchor: a, ...lay }, 1000, 500)).toEqual(want);
    }
  });
  it('横排、竖排、网格、主轴分布、交叉轴对齐', () => {
    const base = { gap: 10, padding: [5, 5, 5, 5] as [number, number, number, number], align: 'start' as const, justify: 'start' as const, columns: 2 };
    expect(flowRects({ ...base, layout: 'row' }, [[50, 20], [30, 40]], 200, 100)).toEqual([{ x: 5, y: 5, w: 50, h: 20 }, { x: 65, y: 5, w: 30, h: 40 }]);
    expect(flowRects({ ...base, layout: 'column', align: 'stretch' }, [[50, 20], [30, 40]], 200, 100)).toEqual([{ x: 5, y: 5, w: 190, h: 20 }, { x: 5, y: 35, w: 190, h: 40 }]);
    expect(flowRects({ ...base, layout: 'row', justify: 'center', align: 'center' }, [[50, 20]], 200, 100)).toEqual([{ x: 75, y: 40, w: 50, h: 20 }]);
    expect(flowRects({ ...base, layout: 'row', justify: 'space-between' }, [[50, 20], [50, 20]], 200, 100)[1]!.x).toBe(145);
    expect(flowRects({ ...base, layout: 'grid' }, [[40, 30], [40, 30], [40, 30]], 200, 100).map((r) => [r.x, r.y])).toEqual([[5, 5], [55, 5], [5, 45]]);
  });
  it('缩放模式和安全区', () => {
    const d = hud();
    expect(screenMetrics(d, 1920, 1080)).toMatchObject({ scale: 1, width: 1920, height: 1080 });
    const w43 = screenMetrics(d, 1440, 1080);
    expect(w43.width).toBe(1440);
    const w219 = screenMetrics(d, 2520, 1080);
    expect(w219.width).toBe(2520);
    const fit = screenMetrics({ ...d, scale: 'fit' }, 960, 1080);
    expect(fit.scale).toBe(0.5);
    const safe = screenMetrics({ ...d, safePadding: [10, 0, 10, 0] }, 2532, 1170, [141, 0, 141, 63]);
    expect(safe.offsetX).toBeCloseTo(141 + 10 * (1107 / 1080));
    expect(safe.height).toBeCloseTo(1080);
  });
  it('layoutScreen：锚点在不同宽高比下贴边，横排容器排子控件', () => {
    const d = hud();
    for (const [w, h] of [[1920, 1080], [1440, 1080], [2520, 1080]] as const) {
      const m = screenMetrics(d, w, h);
      const rects = layoutScreen(d, m.width, m.height);
      expect(rects.get('gold')!.x + rects.get('gold')!.w).toBeCloseTo(m.width - 20);
      expect(rects.get('hp')!.y + 30).toBeCloseTo(1080 - 40);
      expect(rects.get('bar')!.x).toBeCloseTo(m.width / 2 - 150);
      expect(rects.get('b')!.x - rects.get('a')!.x).toBe(90);
    }
  });
});

describe('数据绑定', () => {
  const ctx = { vars: { gold: 120, hero: { name: '阿瑞斯' } }, component: (kind: string, target: string, comp: string) => (kind === 'entity' && target === 'Player Two' && comp === 'Health' ? { current: 37.6, max: 100 } : kind === 'tag' && target === 'player' && comp === 'Health' ? { current: 5, max: 9 } : undefined) };
  it('解析各种表达式', () => {
    expect(parseBinding('entity:Player Two Health.current|int')).toEqual({ ref: { kind: 'entity', target: 'Player Two', component: 'Health', path: ['current'] }, format: 'int' });
    expect(parseBinding('var:hero.name')?.ref).toEqual({ kind: 'var', path: ['hero', 'name'] });
    expect(parseBinding('index')?.ref.kind).toBe('index');
    expect(checkBinding('Player Health')).toMatch(/格式/);
  });
  it('求值和格式化', () => {
    expect(resolveBinding('var:gold', ctx)).toBe(120);
    expect(resolveBinding('entity:Player Two Health.current', ctx)).toBe(37.6);
    expect(resolveBinding('tag:player Health.max', ctx)).toBe(9);
    expect(resolveBinding('entity:Nobody Health.max', ctx)).toBeUndefined();
    expect(formatTemplate('金币 {var:gold}，{var:hero.name}，生命 {entity:Player Two Health.current|ceil}/{entity:Player Two Health.max}，{var:missing}', ctx)).toBe('金币 120，阿瑞斯，生命 38/100，—');
    expect(formatTemplate('{value|int} / {max} {percent|percent}', ctx, { value: 7.6, max: 10, percent: 0.76 })).toBe('8 / 10 76%');
    expect(formatTemplate('{item:name} #{index}', { vars: {}, item: { name: '剑' }, index: 2 })).toBe('剑 #2');
  });
  it('listBindings 找出 bind 和文字里的绑定', () => {
    expect(listBindings(hud()).map((b) => b.id + '.' + b.prop)).toEqual(['hp.value', 'hp.max', 'gold.text']);
  });
  it('无头实现：ui.screen 的 set / get / show / hide 不报错', () => {
    const s = headlessServices().ui.screen('hud');
    expect(s.set('gold', 5).set({ wave: 2 }).get('gold')).toBe(5);
    expect(s.get('wave')).toBe(2);
    expect(s.show().isVisible()).toBe(true);
    expect(s.toggle().isVisible()).toBe(false);
    expect(() => s.set('bad', 1n)).toThrow(/JSON/);
  });
});

describe('ui_edit 批量编辑', () => {
  it('create（ref 引用父容器）、update、move、reparent、duplicate、delete、screen 一批完成', () => {
    const r = applyUiEdit(hud(), [
      { op: 'create', ref: 'p', type: 'Panel', id: 'menu', anchor: 'center', size: [400, 300] },
      { op: 'create', ref: 'q', type: 'Button', parent: 'p', text: '继续', id: 'resume' },
      { op: 'update', id: 'gold', set: { 'style.color': '#ffd166', 'bind.style.color': 'var:goldColor' } },
      { op: 'move', id: 'hp', by: [10, -5] },
      { op: 'reparent', id: 'gold', parent: 'p', index: 0 },
      { op: 'duplicate', id: 'resume', ref: 'r2' },
      { op: 'delete', id: 'bar' },
      { op: 'screen', set: { visible: false, 'vars.lives': 3 } },
    ]);
    expect(r.refs.p).toBe('menu');
    const menu = r.doc.widgets.find((w) => w.id === 'menu')!;
    expect(menu.children!.map((w) => w.id)).toEqual(['gold', 'resume', r.refs.r2]);
    expect(menu.children![0]!.style!.color).toBe('#ffd166');
    expect(r.doc.widgets.find((w) => w.id === 'hp')!.pos).toEqual([50, -45]);
    expect(r.doc.widgets.some((w) => w.id === 'bar')).toBe(false);
    expect(r.doc.visible).toBe(false);
    expect(r.doc.vars.lives).toBe(3);
    expect(r.changed.find((c) => c.id === 'a')?.change).toBe('deleted');
  });
  it('出错时整批不生效并给出路径', () => {
    const d = hud();
    try {
      applyUiEdit(d, [{ op: 'create', type: 'Text', id: 'ok' }, { op: 'update', id: 'gold', set: { anchor: 'nowhere' } }]);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(UiEditError);
      expect((e as UiEditError).details.some((x) => /anchor/.test(x.path))).toBe(true);
    }
    expect(d.widgets.some((w) => w.id === 'ok')).toBe(false);
    expect(() => applyUiEdit(d, [{ op: 'delete', id: 'nope' }])).toThrow(/控件不存在/);
    try { applyUiEdit(d, [{ op: 'reparent', id: 'bar', parent: 'gold' }]); expect.unreachable(); } catch (e) { expect((e as UiEditError).details[0]!.reason).toMatch(/不能有子控件/); }
    expect(() => applyUiEdit(d, [{ op: 'reparent', id: 'bar', parent: 'a' }])).toThrow(/界面修改无效/);
  });
  it('改 id 后 refs 跟着改，重复 id 被拒绝', () => {
    const r = applyUiEdit(hud(), [{ op: 'create', ref: 'x', type: 'Text' }, { op: 'update', id: 'x', set: { id: 'title' } }]);
    expect(r.refs.x).toBe('title');
    expect(() => applyUiEdit(hud(), [{ op: 'update', id: 'gold', set: { id: 'hp' } }])).toThrow(/界面修改无效/);
  });
});

describe('模板和示例里迁移过来的界面文件', () => {
  const root = path.resolve(__dirname, '../../..');
  const dirs = ['templates/roguelike-hades/ui', 'templates/tower-defense/ui', 'examples/third-person-demo/ui'];
  for (const d of dirs) {
    it(d + ' 全部通过校验', () => {
      const abs = path.join(root, d);
      expect(existsSync(abs)).toBe(true);
      const files = readdirSync(abs).filter((f) => f.endsWith('.ui.json'));
      expect(files.length).toBeGreaterThan(0);
      for (const f of files) {
        const { issues } = normalizeUiDoc(JSON.parse(readFileSync(path.join(abs, f), 'utf8')), f.replace(/\.ui\.json$/, ''));
        expect(issues, d + '/' + f).toEqual([]);
      }
    });
  }
});