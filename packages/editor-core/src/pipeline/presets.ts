// 导入预设与检查规则（docs/06 第 3、4 节）。默认值在这里，项目用 assets/presets.json、assets/rules.json 覆盖。
import path from 'node:path';
import type { AssetType, ModelImport } from '@aige/core';

export interface PresetDef {
  label: string;
  /** 适用的资产类型 */
  types: AssetType[];
  /** 入库目标目录（相对项目根目录） */
  dir: string;
  /** 模型导入设置（写进 meta.import） */
  import?: Partial<ModelImport>;
}

export interface RuleDef {
  /** 面数（三角形）上限，超出为 fail */
  maxFaces?: number;
  /** 骨骼数上限，超出为 fail */
  maxBones?: number;
  /** 材质数上限，超出为 warn */
  maxMaterials?: number;
  /** 贴图边长上限，超出为 warn（KTX2 产物会自动缩到上限，可以自动修复） */
  maxTextureSize?: number;
  /** 贴图必须是 2 的幂（sprite），不满足为 fail；其他预设不满足为 warn */
  requirePot?: boolean;
  /** 需要 LOD（foliage）：产物里会自动生成，导入设置里关掉 LOD 时为 warn */
  requireLod?: boolean;
}

export interface RulesFile {
  /** 文件名前缀 → 预设，例如 { "ch_": "character" } */
  prefixes: Record<string, string>;
  /** 每个预设的检查规则；default 用于没有预设的资产 */
  rules: Record<string, RuleDef>;
  /** 命名规范：正则（不满足为 warn） */
  naming: { pattern: string; message: string };
  /** 包围盒异常：最大边超过 maxSize 米或小于 minSize 米时为 warn（单位可能用错） */
  bounds: { maxSize: number; minSize: number };
}

export const DEFAULT_PRESETS: Record<string, PresetDef> = {
  character: { label: '角色', types: ['model'], dir: 'assets/characters', import: { pivot: 'bottom-center', rotationY: 180, normalize: { mode: 'height', value: 1.8 }, lod: [1, 0.5, 0.25], texture: { maxSize: 2048 } } },
  building: { label: '建筑', types: ['model'], dir: 'assets/buildings', import: { pivot: 'bottom-center', normalize: { mode: 'grid', value: 1 }, lod: [1, 0.5], texture: { maxSize: 2048 } } },
  prop: { label: '道具', types: ['model'], dir: 'assets/props', import: { pivot: 'bottom-center', lod: [1, 0.5], texture: { maxSize: 1024 } } },
  tile: { label: '地块', types: ['model'], dir: 'assets/tiles', import: { pivot: 'bottom-corner', normalize: { mode: 'fit', value: 1 }, lod: [1], texture: { maxSize: 1024 } } },
  foliage: { label: '植被', types: ['model'], dir: 'assets/foliage', import: { pivot: 'bottom-center', lod: [1, 0.5, 0.25], texture: { maxSize: 1024 } } },
  sprite: { label: '精灵图', types: ['texture'], dir: 'assets/sprites', import: { texture: { maxSize: 2048, compress: 'ktx2-etc1s' } } },
  pixel: { label: '像素风贴图', types: ['texture'], dir: 'assets/sprites', import: { texture: { maxSize: 2048, compress: 'none', filter: 'nearest' } } },
  ui: { label: '界面图', types: ['texture'], dir: 'assets/ui', import: { texture: { maxSize: 2048, compress: 'ktx2-etc1s' } } },
};

export const DEFAULT_RULES: RulesFile = {
  prefixes: { 'ch_': 'character', 'char_': 'character', 'chr_': 'character', 'bld_': 'building', 'building_': 'building', 'prop_': 'prop', 'tile_': 'tile', 'fol_': 'foliage', 'tree_': 'foliage', 'grass_': 'foliage', 'spr_': 'sprite', 'sprite_': 'sprite', 'px_': 'pixel', 'pixel_': 'pixel', 'ui_': 'ui' },
  rules: {
    default: { maxFaces: 100000, maxBones: 150, maxMaterials: 16, maxTextureSize: 4096 },
    character: { maxFaces: 20000, maxBones: 75, maxMaterials: 8, maxTextureSize: 2048 },
    building: { maxFaces: 50000, maxMaterials: 16, maxTextureSize: 2048 },
    prop: { maxFaces: 5000, maxMaterials: 4, maxTextureSize: 1024 },
    tile: { maxFaces: 2000, maxMaterials: 4, maxTextureSize: 1024 },
    foliage: { maxFaces: 1500, maxMaterials: 4, maxTextureSize: 1024, requireLod: true },
    sprite: { maxTextureSize: 2048, requirePot: true },
    ui: { maxTextureSize: 2048 },
  },
  naming: { pattern: '^[A-Za-z0-9_\\-\\.\\u4e00-\\u9fa5]+$', message: '文件名只用字母、数字、中文、_、-（不要有空格和特殊符号）' },
  bounds: { maxSize: 200, minSize: 0.01 },
};

export interface PresetConfig { presets: Record<string, PresetDef>; rules: RulesFile; problems: string[] }

/** 合并项目覆盖：presets.json 按预设名浅合并（import 深一层），rules.json 按字段合并 */
export function mergeConfig(presetsJson: unknown, rulesJson: unknown): PresetConfig {
  const problems: string[] = [];
  const presets: Record<string, PresetDef> = JSON.parse(JSON.stringify(DEFAULT_PRESETS));
  if (presetsJson && typeof presetsJson === 'object') {
    for (const [k, v] of Object.entries(presetsJson as Record<string, Partial<PresetDef>>)) {
      if (k.startsWith('$')) continue;
      if (!v || typeof v !== 'object') { problems.push('presets.json：' + k + ' 必须是对象'); continue; }
      const cur = presets[k];
      presets[k] = { label: v.label ?? cur?.label ?? k, types: v.types ?? cur?.types ?? ['model'], dir: v.dir ?? cur?.dir ?? 'assets/' + k, import: { ...(cur?.import ?? {}), ...(v.import ?? {}) } };
    }
  }
  const rules: RulesFile = JSON.parse(JSON.stringify(DEFAULT_RULES));
  if (rulesJson && typeof rulesJson === 'object') {
    const r = rulesJson as Partial<RulesFile>;
    if (r.prefixes) Object.assign(rules.prefixes, r.prefixes);
    if (r.rules) for (const [k, v] of Object.entries(r.rules)) rules.rules[k] = { ...(rules.rules[k] ?? {}), ...v };
    if (r.naming) rules.naming = { ...rules.naming, ...r.naming };
    if (r.bounds) rules.bounds = { ...rules.bounds, ...r.bounds };
  }
  try { new RegExp(rules.naming.pattern, 'u'); } catch { problems.push('rules.json：naming.pattern 不是合法正则，已改用默认'); rules.naming = DEFAULT_RULES.naming; }
  return { presets, rules, problems };
}

/**
 * 推断预设：1) _inbox/<预设名>/ 子目录；2) 文件名前缀（rules.json 的 prefixes）；3) 内容：带骨骼的模型 → character。
 * 都不命中返回 null（按类型放进 assets/models 等默认目录，用 default 规则检查）。
 */
export function inferPreset(cfg: PresetConfig, rel: string, type: AssetType, hints: { inboxFolder?: string; skinned?: boolean } = {}): { preset: string | null; reason: string } {
  const ok = (p: string) => !!cfg.presets[p] && cfg.presets[p]!.types.includes(type);
  if (hints.inboxFolder && ok(hints.inboxFolder)) return { preset: hints.inboxFolder, reason: '_inbox/' + hints.inboxFolder + '/ 目录' };
  const name = path.posix.basename(rel).toLowerCase();
  const prefixes = Object.entries(cfg.rules.prefixes).sort((a, b) => b[0].length - a[0].length);
  for (const [pre, p] of prefixes) if (name.startsWith(pre.toLowerCase()) && ok(p)) return { preset: p, reason: '文件名前缀 ' + pre };
  if (type === 'model' && hints.skinned && ok('character')) return { preset: 'character', reason: '模型带骨骼' };
  return { preset: null, reason: '没有匹配的规则' };
}