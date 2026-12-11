// 资产类型与 meta 格式（docs/06）。
export const META_FORMAT = 'aige.meta/1';

export type AssetType = 'model' | 'texture' | 'hdri' | 'material' | 'audio';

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
  const dot = lower.lastIndexOf('.');
  return dot < 0 ? null : EXT[lower.slice(dot)] ?? null;
}

export const ASSET_TYPE_LABEL: Record<AssetType, string> = { model: '模型', texture: '贴图', hdri: '环境贴图', material: '材质', audio: '音频' };

/** 资产按类型默认放在哪个目录 */
export const ASSET_TYPE_DIR: Record<AssetType, string> = { model: 'assets/models', texture: 'assets/textures', hdri: 'assets/hdri', material: 'materials', audio: 'assets/audio' };

export interface ModelImport {
  /** 导入缩放；FBX 常见单位是厘米，需要 0.01 */
  scale: number;
  /** bottom-center：轴心移到包围盒底面中心；center：包围盒中心；origin：保持原样 */
  pivot: 'bottom-center' | 'center' | 'origin';
}

export interface AssetMeta {
  format: typeof META_FORMAT;
  guid: string;
  type: AssetType;
  import?: Partial<ModelImport>;
  /** 模型：材质槽 → 默认材质 GUID（资源级，所有实例生效） */
  materials?: Record<string, string>;
  tags: string[];
  source: { kind: 'imported' | 'generated' | 'created'; originalName?: string; tool?: string; prompt?: string; at: string };
  validation?: { status: 'pass' | 'warn' | 'fail'; items?: string[]; checkedAt: string };
}

export const DEFAULT_MODEL_IMPORT: ModelImport = { scale: 1, pivot: 'bottom-center' };