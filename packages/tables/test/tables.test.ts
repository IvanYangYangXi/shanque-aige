import { describe, expect, it } from 'vitest';
import { evalCurve, parseTable, parseTableSchema, serializeTable, summarizeSchema, TableStore, tableStore, validateTables, findRowReferrers } from '@aige/tables';

const monsters = {
  format: 'aige.table-schema/1', title: '怪物',
  properties: {
    name: { type: 'string', title: '名字' },
    id: { type: 'string' },
    hp: { type: 'number', minimum: 1 },
    level: { type: 'integer', minimum: 1, maximum: 99, default: 1 },
    kind: { type: 'string', enum: ['melee', 'ranged'] },
    model: { type: 'assetRef', assetType: 'model', nullable: true },
    drop: { type: 'rowRef', table: 'items', nullable: true },
    tint: { type: 'color' },
    offset: { type: 'vec3' },
    growth: { type: 'curve' },
    tags: { type: 'array', items: { type: 'string' } },
    loot: { type: 'array', items: { type: 'object', properties: { item: { type: 'rowRef', table: 'items' }, chance: { type: 'number', minimum: 0, maximum: 1 } }, required: ['item'] } },
  },
  required: ['name', 'hp', 'kind'],
};
const items = { properties: { id: { type: 'string' }, price: { type: 'integer', minimum: 0 } }, required: ['price'] };

describe('配表 Schema', () => {
  it('解析：id 排到第一列、string+enum 视为 enum、摘要带引用表', () => {
    const { schema, issues } = parseTableSchema(JSON.stringify(monsters));
    expect(issues).toEqual([]);
    expect(schema!.order[0]).toBe('id');
    expect(schema!.properties.kind!.type).toBe('enum');
    const s = summarizeSchema(schema!);
    expect(s.refs).toEqual(['items']);
    expect(s.columns.find((c) => c.name === 'drop')!.type).toBe('rowRef→items');
  });
  it('报告结构错误：缺 id、未知类型、rowRef 缺 table', () => {
    const r = parseTableSchema({ properties: { hp: { type: 'float' }, ref: { type: 'rowRef' } } });
    expect(r.schema).toBeNull();
    const reasons = r.issues.map((i) => i.path);
    expect(reasons).toContain('properties.id');
    expect(reasons).toContain('properties.hp.type');
    expect(reasons).toContain('properties.ref.table');
  });
});

describe('配表校验', () => {
  const set = (mRows: unknown[], iRows: unknown[] = [{ id: 'potion', price: 5 }]) => ({
    schemas: new Map([['monsters', parseTableSchema(monsters).schema], ['items', parseTableSchema(items).schema]]),
    rows: new Map([['monsters', mRows], ['items', iRows]]),
  });
  const good = { id: 'slime', name: '史莱姆', hp: 10, kind: 'melee', drop: 'potion', tint: '#33ff66', offset: [0, 1, 0], growth: [[0, 1], [10, 3]], tags: ['a'], loot: [{ item: 'potion', chance: 0.5 }] };
  it('合法数据 0 问题', () => {
    expect(validateTables(set([good]))).toEqual([]);
  });
  it('类型、范围、必填、未知字段、重复 id、曲线', () => {
    const bad = [
      { ...good, hp: 0, kind: 'boss', extra: 1, growth: [[1, 0], [0, 1]] },
      { id: 'slime', hp: 'x' },
    ];
    const issues = validateTables(set(bad));
    const txt = issues.map((i) => i.path + ' ' + i.reason).join('\n');
    expect(txt).toContain('monsters[slime].hp 必须 ≥ 1');
    expect(txt).toContain('monsters[slime].kind 必须是以下之一');
    expect(txt).toContain('monsters[slime].extra 未知字段');
    expect(txt).toContain('t 必须严格递增');
    expect(txt).toContain('id 重复');
    expect(txt).toContain('monsters[slime].name 缺少必填字段');
  });
  it('rowRef 悬空引用（含嵌套数组里的引用）和 assetRef', () => {
    const issues = validateTables(set([{ ...good, drop: 'sword', loot: [{ item: 'shield' }], model: 'a_missing' }]), { assetType: () => null });
    const txt = issues.map((i) => i.path + ' ' + i.reason).join('\n');
    expect(txt).toContain('monsters[slime].drop 悬空引用：items 表里没有 id 为 sword 的行');
    expect(txt).toContain('monsters[slime].loot[0].item 悬空引用');
    expect(txt).toContain('资产不存在：a_missing');
    expect(findRowReferrers(set([good]), 'items', 'potion').map((r) => r.path)).toEqual(['monsters[slime].drop', 'monsters[slime].loot[0].item']);
  });
});

describe('配表写盘', () => {
  it('按 id 排序、一行一条、键按 Schema 顺序、数值保留 4 位小数', () => {
    const schema = parseTableSchema(monsters).schema;
    const text = serializeTable(schema, [{ kind: 'melee', hp: 1.234567, name: 'B', id: 'b' }, { name: 'A', id: 'a', hp: 2, kind: 'ranged', zz: 1 }]);
    expect(text).toBe('[\n{"id":"a","name":"A","hp":2,"kind":"ranged","zz":1},\n{"id":"b","name":"B","hp":1.2346,"kind":"melee"}\n]\n');
    expect(parseTable(text).map((r) => r.id)).toEqual(['a', 'b']);
    expect(serializeTable(schema, [])).toBe('[]\n');
    expect(() => parseTable('{}')).toThrow(/必须是数组/);
  });
});

describe('运行时配表数据', () => {
  it('只读、按 id 取、热替换通知、全局唯一', () => {
    const s = new TableStore();
    const seen: string[][] = [];
    s.onChange((t) => seen.push(t));
    s.set('items', [{ id: 'potion', price: 5 }]);
    const row = s.get<{ id: string; price: number }>('items', 'potion')!;
    expect(row.price).toBe(5);
    expect(() => { (row as { price: number }).price = 9; }).toThrow();
    s.replace({ items: [{ id: 'potion', price: 7 }] });
    expect(s.get<{ id: string; price: number }>('items', 'potion')!.price).toBe(7);
    expect(seen).toEqual([['items'], ['items']]);
    expect(tableStore()).toBe(tableStore());
  });
  it('曲线线性插值', () => {
    const c = [[0, 0], [10, 100], [20, 100]];
    expect(evalCurve(c, -1)).toBe(0);
    expect(evalCurve(c, 5)).toBe(50);
    expect(evalCurve(c, 30)).toBe(100);
  });
});
