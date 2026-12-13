// 资产类型与 meta 格式（docs/06）。
export const META_FORMAT = 'aige.meta/1';

export type AssetType = 'model' | 'texture' | 'hdri' | 'material' | 'audio' | 'tileset';

const EXT: Record<string, AssetType> = {
  '.glb': 'model', '.gltf': 'model', '.fbx': 'model', '.obj': 'model',
  '.png': 'texture', '.jpg': 'texture', '.jpeg': 'texture', '.webp': 'texture',
  '.hdr': 'hdri', '.exr': 'hdri',
  '.wav': 'audio', '.ogg': 'audio', '.mp3': 'audio',
};

/** 按文件名判断资产类型；不认识的返回 null（例如 gltf 的 .bin） */
export function assetTypeOf(file: string): AssetType | null {
  const lower = file.toLowerCase();
  if (lower.endsWith('.material.json')) return 'material';
  if (lower.endsWith('.tileset.json')) return 'tileset';
  const dot = lower.lastIndexOf('.');
  return dot < 0 ? null : EXT[lower.slice(dot)] ?? null;
}

export const ASSET_TYPE_LABEL: Record<AssetType, string> = { model: '模型', texture: '贴图', hdri: '环境贴图', material: '材质', audio: '音频', tileset: '图块集' };

/** 资产按类型默认放在哪个目录 */
export const ASSET_TYPE_DIR: Record<AssetType, string> = { model: 'assets/models', texture: 'assets/textures', hdri: 'assets/hdri', material: 'materials', audio: 'assets/audio', tileset: 'assets/tilesets' };

export type PivotMode = 'bottom-center' | 'center' | 'origin' | 'bottom-corner';

export interface ModelImport {
  /** 导入缩放；FBX 常见单位是厘米，需要 0.01 */
  scale: number;
  /** bottom-center：轴心移到包围盒底面中心；center：包围盒中心；bottom-corner：包围盒底面最小角（tile 预设）；origin：保持原样 */
  pivot: PivotMode;
  /** 绕 Y 轴旋转（度），在缩放之后、轴心之前应用。character 预设默认 180：glTF 模型正面朝 +Z，引擎约定角色面朝 -Z */
  rotationY?: number;
  /**
   * 尺寸规范化（运行时按包围盒计算，叠加在 scale 之后）：
   * height：把高度缩放到这个值（米）；grid：把水平尺寸按这个网格取整（building）；fit：把水平最大边缩放到这个值（tile）
   */
  normalize?: { mode: 'height' | 'grid' | 'fit'; value: number } | null;
  /** 产物设置：LOD 比例（1 = 原始网格），例如 [1, 0.5, 0.2] */
  lod?: number[];
  /** 贴图：最大尺寸和压缩方式 */
  texture?: { maxSize?: number; compress?: 'ktx2-etc1s' | 'ktx2-uastc' | 'none'; normalMap?: boolean; /** 采样：linear（默认）或 nearest（像素风，2D 项目的贴图默认 nearest、不压缩） */ filter?: 'linear' | 'nearest' };
}

/** 规范检查的一项结果（docs/06 第 4 节） */
export interface ValidationItem {
  /** 检查项编号，例如 faces、textureSize、pot、bones、negativeScale、bounds、naming、materials */
  code: string;
  level: 'warn' | 'fail';
  message: string;
  /** 可以自动修复时的说明（例如“压缩贴图到 1024”“自动减面到 20k”） */
  fix?: string;
}

export interface AssetValidation {
  status: 'pass' | 'warn' | 'fail';
  /** 旧版本是字符串数组；新版本是结构化的检查项 */
  items?: (ValidationItem | string)[];
  /** 检查时测得的数据：面数、材质数、贴图尺寸、骨骼数、包围盒尺寸、时长等 */
  stats?: Record<string, unknown>;
  /** 按哪个预设的规则检查 */
  preset?: string;
  checkedAt: string;
}

/** glb 内的动画片段（拆分后统一命名） */
export interface AnimationClipInfo { name: string; original: string; duration: number; channels: number }

/** 音频元数据 */
export interface AudioInfo { duration: number; channels: number; sampleRate: number; codec: string }

export interface AssetMeta {
  format: typeof META_FORMAT;
  guid: string;
  type: AssetType;
  /** 导入预设（docs/06 第 3 节）：character / building / prop / tile / foliage / sprite / ui，或项目自定义 */
  preset?: string;
  import?: Partial<ModelImport>;
  /** 模型：材质槽 → 默认材质 GUID（资源级，所有实例生效） */
  materials?: Record<string, string>;
  tags: string[];
  source: { kind: 'imported' | 'generated' | 'created'; originalName?: string; tool?: string; prompt?: string; at: string; [k: string]: unknown };
  validation?: AssetValidation;
  animations?: AnimationClipInfo[];
  audio?: AudioInfo;
}

/** 处理后的产物（在 .aige/cache/assets/<guid>/ 下，不进 Git）。url 相对 Core 的 /cache/ 路径 */
export interface AssetArtifacts {
  /** 产物对应的源文件和导入设置的哈希；变了就要重新生成 */
  key: string;
  /** 优化后的 glb（meshopt 压缩）；LOD 按比例从高到低 */
  glb?: string;
  lods?: { ratio: number; url: string; triangles: number }[];
  /** KTX2 贴图：各尺寸（含 mip），运行时按档位上限取不超过上限的最大一张 */
  ktx2?: { size: number; url: string; mode: 'etc1s' | 'uastc' }[];
  /** 生成失败或跳过的原因（例如找不到编码器时保留原图） */
  notes?: string[];
  at: string;
}

export const DEFAULT_MODEL_IMPORT: ModelImport = { scale: 1, pivot: 'bottom-center' };

// ---------------- 性能档位与材质降级（docs/04 第 7.1、7.2 节） ----------------
export type QualityTier = 'T0' | 'T1' | 'T2' | 'T3';
export const QUALITY_TIERS: QualityTier[] = ['T0', 'T1', 'T2', 'T3'];

export interface TierMaterialRule {
  /** 这一档自动去掉的材质功能（材质特性名或贴图槽名） */
  drop: string[];
  /** 贴图上限 */
  textureMaxSize: number;
  /** 小物件（prop、foliage 预设的模型用到的贴图，或者打了“小物件”标签的贴图）的贴图上限 */
  smallTextureMaxSize: number;
}

/** 档位降级规则：clearcoat 等是保留名，项目或玩法模块注册同名材质特性后自动按档位去掉；parallax、detailNormal 同理 */
export const TIER_MATERIAL_RULES: Record<QualityTier, TierMaterialRule> = {
  T0: { drop: ['clearcoat', 'transmission', 'sheen', 'iridescence', 'parallax', 'detailNormal'], textureMaxSize: 1024, smallTextureMaxSize: 512 },
  T1: { drop: ['transmission', 'parallax', 'detailNormal'], textureMaxSize: 2048, smallTextureMaxSize: 1024 },
  T2: { drop: ['parallax'], textureMaxSize: 2048, smallTextureMaxSize: 2048 },
  T3: { drop: [], textureMaxSize: 4096, smallTextureMaxSize: 4096 },
};

/**
 * 某个材质在某个档位下的有效规则：引擎默认 + 材质自己的 tiers 覆盖（03 第 4.6 节）。
 * 材质 tiers 写法：{ "T1": { "textureMaxSize": 1024, "drop": ["rim"], "keep": ["sheen"] } }
 */
export function tierRuleFor(tier: QualityTier, overrides?: Record<string, unknown>): TierMaterialRule {
  const base = TIER_MATERIAL_RULES[tier] ?? TIER_MATERIAL_RULES.T2;
  const o = (overrides?.[tier] ?? {}) as { textureMaxSize?: number; smallTextureMaxSize?: number; drop?: string[]; keep?: string[] };
  const keep = new Set(Array.isArray(o.keep) ? o.keep : []);
  const drop = [...new Set([...base.drop, ...(Array.isArray(o.drop) ? o.drop : [])])].filter((x) => !keep.has(x));
  const max = typeof o.textureMaxSize === 'number' && o.textureMaxSize > 0 ? o.textureMaxSize : base.textureMaxSize;
  const small = typeof o.smallTextureMaxSize === 'number' && o.smallTextureMaxSize > 0 ? o.smallTextureMaxSize : Math.min(base.smallTextureMaxSize, max);
  return { drop, textureMaxSize: max, smallTextureMaxSize: small };
}

/** 从产物里挑选不超过上限的最大一张 KTX2；没有就返回 null（用原图） */
export function pickKtx2(art: AssetArtifacts | undefined, maxSize: number): { size: number; url: string; mode: 'etc1s' | 'uastc' } | null {
  const list = (art?.ktx2 ?? []).slice().sort((a, b) => b.size - a.size);
  return list.find((k) => k.size <= maxSize) ?? list[list.length - 1] ?? null;
}