import { currentText, translate } from './i18n';
// 模型材质槽：整理自带贴图、转成可编辑的 AIGE 材质。
import { DoubleSide, type MeshStandardMaterial, type Texture } from 'three/webgpu';
import type { ModelSlot } from '@aige/runtime';
import { hasImage } from './texture-util';

export interface SlotTexture { label: string; slot: string; texture: Texture; missing: boolean }

const MAPS: [keyof MeshStandardMaterial, string][] = [
  ['map', '基础色'], ['normalMap', '法线'], ['roughnessMap', '粗糙度'], ['metalnessMap', '金属度'], ['aoMap', 'AO'], ['emissiveMap', '自发光'], ['alphaMap', '透明'],
];

/** 槽里用到的贴图（同一张贴图用在多个用途时合并成一项，例如 glTF 的粗糙度+金属度） */
export function slotTextures(m: MeshStandardMaterial): SlotTexture[] {
  const out: SlotTexture[] = [];
  for (const [k, key] of MAPS) {
    const label = currentText().label(key);
    const t = m[k] as Texture | null | undefined;
    if (!t) continue;
    const same = out.find((x) => x.texture === t);
    if (same) { same.label += '+' + label; continue; }
    out.push({ label, slot: String(k), texture: t, missing: !hasImage(t) });
  }
  return out;
}

export const hex = (c: { getHexString(): string } | undefined, def = '#ffffff') => (c ? '#' + c.getHexString() : def);

/** 一张需要导出的贴图：同一张贴图的同一个通道只导出一次 */
export interface TextureExport { texture: Texture; channel?: 'r' | 'g' | 'b' | 'a'; fileName: string }

export interface SlotPlan {
  slot: ModelSlot;
  material: Record<string, unknown>;
  /** 贴图槽 → 导出文件名 */
  textures: Record<string, string>;
  warnings: string[];
}

/**
 * 规划怎么把模型自带的材质转成 AIGE 材质：
 * - 基础色、法线、自发光贴图直接导出；
 * - 粗糙度、金属度、AO 是同一张贴图（glTF 打包 ORM）→ 作为 orm；
 * - glTF 的粗糙度/金属度打包贴图（G=粗糙度，B=金属度，没有 AO）→ 拆成两张单通道贴图；
 * - 其他格式的单独贴图取 R 通道。
 */
export function planSlots(slots: ModelSlot[], baseName: string, gltf: boolean, exports: Map<string, TextureExport>): SlotPlan[] {
  const want = (t: Texture, slotKey: string, kind: string, channel?: TextureExport['channel']) => {
    const id = t.uuid + ':' + (channel ?? '');
    let e = exports.get(id);
    if (!e) { e = { texture: t, channel, fileName: baseName + '_' + slotKey + '_' + kind + '.png' }; exports.set(id, e); }
    return e.fileName;
  };
  return slots.map((slot) => {
    const m = slot.material;
    const tex: Record<string, string> = {};
    const warnings: string[] = [];
    const ok = (t: Texture | null | undefined, what: string): t is Texture => {
      if (!t) return false;
      if (!hasImage(t)) { warnings.push(what + translate('贴图缺失（') + (t.name || translate('未命名')) + '）'); return false; }
      return true;
    };
    if (ok(m.map, translate('基础色'))) tex.baseColor = want(m.map, slot.key, 'basecolor');
    if (ok(m.normalMap, translate('法线'))) tex.normal = want(m.normalMap, slot.key, 'normal');
    if (ok(m.emissiveMap, translate('自发光'))) tex.emissive = want(m.emissiveMap, slot.key, 'emissive');
    const r = m.roughnessMap, mt = m.metalnessMap, ao = m.aoMap;
    if (r && r === mt && r === ao && ok(r, 'ORM')) tex.orm = want(r, slot.key, 'orm');
    else {
      if (r && r === mt) {
        if (ok(r, translate('粗糙度/金属度'))) { tex.roughness = want(r, slot.key, 'roughness', 'g'); tex.metallic = want(r, slot.key, 'metallic', 'b'); }
      } else {
        if (ok(r, translate('粗糙度'))) tex.roughness = want(r, slot.key, 'roughness', gltf ? 'g' : 'r');
        if (ok(mt, translate('金属度'))) tex.metallic = want(mt, slot.key, 'metallic', gltf ? 'b' : 'r');
      }
      if (ok(ao, 'AO')) tex.ao = want(ao, slot.key, 'ao', 'r');
    }
    if (m.alphaMap) warnings.push(translate('透明贴图（alphaMap）暂不支持，已忽略'));
    const alpha = m.alphaTest > 0 ? { mode: 'mask', cutoff: Math.min(1, m.alphaTest) } : m.transparent ? { mode: 'blend' } : { mode: 'opaque' };
    const material: Record<string, unknown> = {
      shading: 'pbr',
      params: {
        baseColor: hex(m.color), metallic: clamp01(m.metalness ?? 0), roughness: clamp01(m.roughness ?? 0.8),
        emissive: hex(m.emissive, '#000000'), emissiveStrength: Math.max(0, m.emissiveIntensity ?? 1), opacity: clamp01(m.opacity ?? 1),
        normalScale: Math.min(4, Math.abs(m.normalScale?.x ?? 1)), aoStrength: clamp01(m.aoMapIntensity ?? 1),
      },
      alpha,
      doubleSided: m.side === DoubleSide,
    };
    const rep = m.map?.repeat;
    if (rep && (rep.x !== 1 || rep.y !== 1)) material.mapping = { tiling: [rep.x, rep.y] };
    return { slot, material, textures: tex, warnings };
  });
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
