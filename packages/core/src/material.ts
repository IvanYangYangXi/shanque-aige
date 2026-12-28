// 材质格式（aige.material/1）与校验。参考 Blender 的 Principled BSDF：一组固定参数，每个参数可以接一张贴图，
// 除道路方向层外，贴图共用一个 UV 映射（Mapping 节点）。不做自由节点图：着色器结构由“开了哪些贴图槽和特性”决定，
// 改数值只更新 uniform，不会重新编译着色器（性能优先）。
// 游戏常用效果（菲涅尔描边等）以“特性”注册：核心里只放参数 Schema（校验、面板、文档），着色器实现由 runtime 按同名注册。
import { normalizeComponent, defaultsOf, type ComponentDef, type Field, type FieldDef, type Issue, t } from './schema';
import { deepClone } from './json';
import { TIER_MATERIAL_RULES } from './asset';

export const MATERIAL_FORMAT = 'aige.material/1';

export type Shading = 'pbr' | 'unlit';
export type AlphaMode = 'opaque' | 'mask' | 'dither' | 'blend';

/** 贴图槽：颜色类贴图按 sRGB 读取，其余按线性读取。orm 与 roughness/metallic/ao 互斥。 */
export const TEXTURE_SLOTS = {
  roadOverlay: { label: '道路方向层', srgb: true, description: '第二套 UV 沿路前进，RGB 为叠加色，Alpha 控制覆盖率' },
  roadMask: { label: '路缘遮罩', srgb: false, description: '真半透模式下使用底纹 UV，Alpha 越低，路缘越透明' },
  baseColor: { label: '基础色', srgb: true, description: 'RGB 乘以基础色；A 通道乘以不透明度' },
  normal: { label: '法线', srgb: false, description: '切线空间法线贴图（OpenGL 约定，Y+）' },
  orm: { label: 'ORM', srgb: false, description: '打包贴图：R=AO、G=粗糙度、B=金属度。和下面三张单独贴图二选一' },
  roughness: { label: '粗糙度', srgb: false, description: '取 R 通道' },
  metallic: { label: '金属度', srgb: false, description: '取 R 通道' },
  ao: { label: 'AO', srgb: false, description: '环境光遮蔽，取 R 通道' },
  emissive: { label: '自发光', srgb: true, description: 'RGB 乘以自发光颜色和强度' },
} as const;
export type TextureSlot = keyof typeof TEXTURE_SLOTS;

// A parent defines the surface-specific layer. Lighting and gameplay switches are shared.
export const MATERIAL_PARENTS = {
  post: { label:'后处理', feature:'postProcess', slots:[] },
  standard: { label:'标准表面', feature:null, slots:[] },
  road: { label:'道路', feature:'roadSurface', slots:['roadOverlay','roadMask'] },
} as const satisfies Record<string,{label:string;feature:string|null;slots:readonly TextureSlot[]}>;
export type MaterialParent = keyof typeof MATERIAL_PARENTS;
export function parentForSlot(slot: TextureSlot) {
  return Object.values(MATERIAL_PARENTS).find(p=>p.slots.some(k=>k===slot));
}
export function isParentFeature(name:string) {
  return Object.values(MATERIAL_PARENTS).some(p=>p.feature===name);
}

export interface MaterialDoc {
  parent: MaterialParent;
  format: typeof MATERIAL_FORMAT;
  shading: Shading;
  params: { baseColor: string; metallic: number; roughness: number; emissive: string; emissiveStrength: number; opacity: number; normalScale: number; aoStrength: number };
  textures: Partial<Record<TextureSlot, string | null>>;
  mapping: { tiling: [number, number]; offset: [number, number]; rotation: number };
  alpha: { mode: AlphaMode; cutoff: number };
  doubleSided: boolean;
  features: Record<string, Record<string, unknown>>;
  tiers?: Record<string, unknown>;
}

const PARAMS: ComponentDef = {
  name: 'MaterialParams', label: '基础参数', category: '材质', description: '', builtin: true,
  order: ['baseColor', 'metallic', 'roughness', 'emissive', 'emissiveStrength', 'opacity', 'normalScale', 'aoStrength'],
  fields: {
    baseColor: t.color('#ffffff', { label: '基础色' }).def,
    metallic: t.number(0, { label: '金属度', min: 0, max: 1, step: 0.01 }).def,
    roughness: t.number(0.5, { label: '粗糙度', min: 0, max: 1, step: 0.01 }).def,
    emissive: t.color('#000000', { label: '自发光' }).def,
    emissiveStrength: t.number(1, { label: '自发光强度', min: 0, step: 0.1 }).def,
    opacity: t.number(1, { label: '不透明度', min: 0, max: 1, step: 0.01, description: '透明模式为 mask、dither、blend 时生效' }).def,
    normalScale: t.number(1, { label: '法线强度', min: 0, max: 4, step: 0.05 }).def,
    aoStrength: t.number(1, { label: 'AO 强度', min: 0, max: 1, step: 0.05 }).def,
  },
};
export const MATERIAL_PARAMS_DEF = PARAMS;

// ---------------- 特性注册 ----------------
export interface MaterialFeatureDef {
  name: string;
  label: string;
  description: string;
  /** 参数 Schema；第一个字段固定是 enabled */
  def: ComponentDef;
  /** 低于这个档位时自动关闭（T0 最低）；不写表示所有档位都保留 */
  minTier?: 'T0' | 'T1' | 'T2' | 'T3';
}

const features = new Map<string, MaterialFeatureDef>();

export function defineMaterialFeature(
  name: string,
  fields: Record<string, Field<unknown>>,
  meta: { label: string; description: string; minTier?: MaterialFeatureDef['minTier'] },
): MaterialFeatureDef {
  if (!/^[a-z][A-Za-z0-9]*$/.test(name)) throw new Error('材质特性名必须是小驼峰：' + name);
  const all: Record<string, Field<unknown>> = { enabled: t.bool(false, { label: '启用' }), ...fields };
  const defs: Record<string, FieldDef> = {};
  for (const [k, f] of Object.entries(all)) defs[k] = f.def;
  const def: ComponentDef = { name, label: meta.label, category: '材质特性', description: meta.description, fields: defs, order: Object.keys(all), builtin: true };
  const f: MaterialFeatureDef = { name, label: meta.label, description: meta.description, def, minTier: meta.minTier };
  features.set(name, f);
  return f;
}

export function getMaterialFeature(name: string): MaterialFeatureDef | undefined {
  return features.get(name);
}

export function listMaterialFeatures(): MaterialFeatureDef[] {
  return [...features.values()];
}

defineMaterialFeature('postProcess', {
  stage: t.enum(['映射后','映射前'] as const, '映射后', { label:'执行位置' }),
  effect: t.enum(['双色调','色阶分层','正片叠底','反相'] as const,'双色调',{label:'效果'}),
  low: t.color('#162641',{label:'暗部颜色'}),
  high: t.color('#ffe0a8',{label:'亮部 / 叠色'}),
  levels: t.number(6,{label:'色阶数',min:2,max:64,step:1}),
  intensity: t.number(.65,{label:'混合强度',min:0,max:1,step:.01}),
  lines: t.number(0,{label:'扫描线',min:0,max:1,step:.01}),
  grain: t.number(0,{label:'颗粒',min:0,max:.3,step:.001}),
}, {label:'后处理材质',description:'输入为场景画面。将此材质指定到后处理体积后，在视口中预览。'});

/** 内置：菲涅尔描边（含闪烁）。常用于受击、可交互提示、锁定目标等。 */
defineMaterialFeature('rim', {
  color: t.color('#4cc9ff', { label: '描边颜色' }),
  intensity: t.number(1.5, { label: '强度', min: 0, max: 20, step: 0.1 }),
  power: t.number(3, { label: '宽度指数', min: 0.1, max: 16, step: 0.1, description: '越大描边越窄' }),
  flash: t.bool(false, { label: '闪烁' }),
  flashSpeed: t.number(2, { label: '闪烁频率', min: 0, max: 20, step: 0.1, description: '每秒闪烁次数' }),
  flashMin: t.number(0.1, { label: '闪烁最暗', min: 0, max: 1, step: 0.01, description: '闪烁到最暗时的强度比例' }),
}, { label: '菲涅尔描边', description: '按视线和法线的夹角在物体边缘叠加自发光颜色，可选闪烁。不需要额外的渲染通道。' });

defineMaterialFeature('outline', {
  phase: t.enum(['before','after'] as const,'after',{label:'Pass 阶段',description:'before 在主体之前，after 在主体之后'}),
  order: t.number(100,{label:'Pass 顺序',min:0,max:999,step:1,description:'同阶段按数值从小到大绘制'}),
  slot: t.number(-1,{label:'材质 ID',min:-1,max:255,step:1,description:'-1 全部可用分区，单材质网格为 0。编号从 0 开始。'}),
  color: t.color('#191627',{label:'描边颜色'}),
  width: t.number(0.025,{label:'外扩宽度（局部米）',min:0,max:2,step:0.005}),
}, { label:'法线外扩描边', description:'附加背面 Pass。沿顶点法线外扩，适合平滑法线的封闭模型。跳过半透明分区。' });

defineMaterialFeature('roadSurface', {
  tint: t.color('#ffffff', {label:'方向层颜色'}),
  strength: t.number(0.65,{label:'方向层强度',min:0,max:1,step:0.01}),
  repeat: t.number(4,{label:'纵向周期（米）',min:0.05,max:500,step:0.1}),
  offset: t.number(0,{label:'纵向偏移（米）',step:0.1}),
  fade: t.number(1,{label:'路口淡出（米）',min:0,max:50,step:0.1}),
  edgeWidth: t.number(0.25,{label:'路缘宽度（米）',min:0,max:5,step:0.05}),
  edgeOpacity: t.number(0,{label:'外缘不透明度',min:0,max:1,step:0.01}),
  maskStrength: t.number(1,{label:'遮罩强度',min:0,max:1,step:0.01}),
}, {label:'道路方向层与路缘',description:'底纹连续铺贴，方向层沿道路延伸。真半透模式下路缘向外渐隐，宽度为 0 时关闭。'});

// ---------------- 默认值与校验 ----------------
export function defaultMaterial(): MaterialDoc {
  return {
    parent: 'standard',
    format: MATERIAL_FORMAT,
    shading: 'pbr',
    params: defaultsOf(PARAMS) as MaterialDoc['params'],
    textures: {},
    mapping: { tiling: [1, 1], offset: [0, 0], rotation: 0 },
    alpha: { mode: 'opaque', cutoff: 0.5 },
    doubleSided: false,
    features: {},
  };
}

const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const vec2 = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(isNum);

/** 规范化材质：补默认值、校验类型、拒绝未知字段。issues 为空才算合法。 */
export function normalizeMaterial(raw: unknown): { doc: MaterialDoc; issues: Issue[] } {
  const issues: Issue[] = [];
  const d = defaultMaterial();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { doc: d, issues: [{ path: '', reason: '材质必须是对象' }] };
  const r = raw as Record<string, unknown>;
  const known = new Set(['format', 'parent', 'shading', 'params', 'textures', 'mapping', 'alpha', 'doubleSided', 'features', 'tiers']);
  for (const k of Object.keys(r)) if (!known.has(k)) issues.push({ path: k, reason: '未知字段；可用：' + [...known].join('、') });
  if (r.format !== undefined && r.format !== MATERIAL_FORMAT) issues.push({ path: 'format', reason: '必须是 ' + MATERIAL_FORMAT });
  if (r.shading !== undefined) {
    if (r.shading === 'pbr' || r.shading === 'unlit') d.shading = r.shading;
    else issues.push({ path: 'shading', reason: '必须是 pbr 或 unlit' });
  }
  if (r.params !== undefined) {
    const p = normalizeComponent(PARAMS, r.params, 'params');
    issues.push(...p.issues);
    d.params = p.value as MaterialDoc['params'];
  }
  if (r.textures !== undefined) {
    if (!r.textures || typeof r.textures !== 'object' || Array.isArray(r.textures)) issues.push({ path: 'textures', reason: '必须是对象：{ 贴图槽: 资产 GUID }' });
    else for (const [k, v] of Object.entries(r.textures)) {
      if (!(k in TEXTURE_SLOTS)) { issues.push({ path: 'textures.' + k, reason: '未知贴图槽；可用：' + Object.keys(TEXTURE_SLOTS).join('、') }); continue; }
      if (v === null || v === undefined || v === '') continue;
      if (typeof v !== 'string' || !/^a_[0-9A-HJKMNP-TV-Z]{26}$/.test(v)) { issues.push({ path: 'textures.' + k, reason: '必须是贴图资产的 GUID（a_ 开头）或 null' }); continue; }
      d.textures[k as TextureSlot] = v;
    }
    if (d.textures.orm && (d.textures.roughness || d.textures.metallic || d.textures.ao)) {
      issues.push({ path: 'textures.orm', reason: 'orm 打包贴图和 roughness/metallic/ao 单独贴图只能二选一' });
    }
  }
  if (r.mapping !== undefined) {
    const m = r.mapping as Record<string, unknown>;
    if (!m || typeof m !== 'object') issues.push({ path: 'mapping', reason: '必须是对象' });
    else {
      if (m.tiling !== undefined) { if (vec2(m.tiling)) d.mapping.tiling = [m.tiling[0], m.tiling[1]]; else issues.push({ path: 'mapping.tiling', reason: '必须是 [x, y]' }); }
      if (m.offset !== undefined) { if (vec2(m.offset)) d.mapping.offset = [m.offset[0], m.offset[1]]; else issues.push({ path: 'mapping.offset', reason: '必须是 [x, y]' }); }
      if (m.rotation !== undefined) { if (isNum(m.rotation)) d.mapping.rotation = m.rotation as number; else issues.push({ path: 'mapping.rotation', reason: '必须是数字（度）' }); }
      for (const k of Object.keys(m)) if (!['tiling', 'offset', 'rotation'].includes(k)) issues.push({ path: 'mapping.' + k, reason: '未知字段；可用：tiling、offset、rotation' });
    }
  }
  if (r.alpha !== undefined) {
    const a = r.alpha as Record<string, unknown>;
    if (!a || typeof a !== 'object') issues.push({ path: 'alpha', reason: '必须是对象' });
    else {
      if (a.mode !== undefined) {
        if (['opaque', 'mask', 'dither', 'blend'].includes(a.mode as string)) d.alpha.mode = a.mode as AlphaMode;
        else issues.push({ path: 'alpha.mode', reason: '必须是 opaque / mask / dither / blend' });
      }
      if (a.cutoff !== undefined) { if (isNum(a.cutoff) && (a.cutoff as number) >= 0 && (a.cutoff as number) <= 1) d.alpha.cutoff = a.cutoff as number; else issues.push({ path: 'alpha.cutoff', reason: '必须在 0～1 之间' }); }
    }
  }
  if (r.doubleSided !== undefined) { if (typeof r.doubleSided === 'boolean') d.doubleSided = r.doubleSided; else issues.push({ path: 'doubleSided', reason: '必须是 true 或 false' }); }
  if (r.features !== undefined) {
    if (!r.features || typeof r.features !== 'object' || Array.isArray(r.features)) issues.push({ path: 'features', reason: '必须是对象：{ 特性名: 参数 }' });
    else for (const [k, v] of Object.entries(r.features)) {
      const f = features.get(k);
      if (!f) { issues.push({ path: 'features.' + k, reason: '未知材质特性；可用：' + [...features.keys()].join('、') }); continue; }
      const n = normalizeComponent(f.def, v, 'features.' + k);
      issues.push(...n.issues);
      d.features[k] = n.value;
    }
  }
  if (r.parent === undefined) {
    if (d.features.roadSurface?.enabled) d.parent='road';
  } else if(typeof r.parent==='string' && Object.hasOwn(MATERIAL_PARENTS,r.parent)) {
    d.parent=r.parent as MaterialParent;
  } else issues.push({path:'parent',reason:'未知母材质，可用 '+Object.keys(MATERIAL_PARENTS).join('、')});
  // Keep inactive settings for a round trip. Only the selected parent's layer can run.
  for (const spec of Object.values(MATERIAL_PARENTS)) {
    const key=spec.feature;
    if (!key) continue;
    const active=spec===MATERIAL_PARENTS[d.parent];
    if (active || d.features[key]) {
      const params=d.features[key] ?? defaultsOf(features.get(key)!.def);
      d.features[key]={...params,enabled:active};
    }
  }
  if (r.tiers !== undefined) d.tiers = deepClone(r.tiers as Record<string, unknown>);
  return { doc: d, issues };
}

/** 材质里引用到的贴图 GUID */
export function materialTextureRefs(doc: MaterialDoc): string[] {
  return Object.values(doc.textures).filter((x): x is string => typeof x === 'string');
}

/** 给 agent 读的材质文档 */
export function describeMaterials(): string {
  const lines = [
    '# 材质（materials/*.material.json，格式 ' + MATERIAL_FORMAT + '）',
    '',
    '参考 Blender 的 Principled BSDF：一组固定参数，每个参数可以接一张贴图，所有贴图共用一个 UV 映射。改数值不会重新编译着色器；开关贴图槽、特性、透明模式会。',
    '',
    '| 字段 | 说明 |', '|---|---|',
    '| parent | '+Object.entries(MATERIAL_PARENTS).map(([id,p])=>id+'（'+p.label+'）').join('、')+'。母材质决定专用参数，通用特性可独立开关。 |',
    '| shading | pbr（默认，金属度/粗糙度工作流，受灯光和天光反射影响）或 unlit（不受光照） |',
    '| params | ' + PARAMS.order.map((k) => k + '=' + JSON.stringify(PARAMS.fields[k]!.default)).join('，') + ' |',
    '| textures | { 贴图槽: 贴图资产 GUID }，贴图槽：' + Object.entries(TEXTURE_SLOTS).map(([k, v]) => k + '（' + v.label + '）').join('、') + '；orm 和 roughness/metallic/ao 二选一 |',
    '| mapping | { tiling: [1, 1], offset: [0, 0], rotation: 0（度）}，所有贴图共用 |',
    '| alpha | { mode, cutoff }：opaque 不透明；mask 按 cutoff 裁剪；dither 抖动半透（不排序、写深度，适合遮挡淡出和渐隐）；blend 真半透（排序、不写深度，开销大） |',
    '| doubleSided | 双面 |',
    '| features | 材质特性 { 名称: 参数 }，见下 |',
    '| tiers | 按性能档位覆盖自动降级（少用）：{ "T1": { "textureMaxSize": 1024, "smallTextureMaxSize": 512, "drop": ["rim"], "keep": ["sheen"] } }；drop 额外去掉特性或贴图槽，keep 保留默认会去掉的。默认规则：' + (Object.entries(TIER_MATERIAL_RULES) as [string, { drop: string[]; textureMaxSize: number; smallTextureMaxSize: number }][]).map(([k, r]) => k + ' 去掉 ' + (r.drop.join('、') || '无') + '，贴图上限 ' + r.textureMaxSize + '（小物件 ' + r.smallTextureMaxSize + '）').join('；') + ' |',
    '',
    '## 材质特性',
  ];
  for (const f of features.values()) {
    lines.push('', '### ' + f.name + '（' + f.label + '）', f.description, '', '| 参数 | 默认值 | 说明 |', '|---|---|---|');
    for (const k of f.def.order) { const fd = f.def.fields[k]!; lines.push('| ' + k + ' | ' + JSON.stringify(fd.default) + ' | ' + [fd.label, fd.description].filter(Boolean).join('：') + ' |'); }
  }
  const example = { format: MATERIAL_FORMAT, shading: 'pbr', params: { baseColor: '#c0c4cc', metallic: 1, roughness: 0.25 }, features: { rim: { enabled: true, color: '#ff4040', flash: true } }, alpha: { mode: 'dither' } };
  lines.push('', '## 示例', '', '\u0060\u0060\u0060json', JSON.stringify(example, null, 2), '\u0060\u0060\u0060');
  return lines.join('\n');
}
