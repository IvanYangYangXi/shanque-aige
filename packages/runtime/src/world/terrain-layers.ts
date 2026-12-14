import * as THREE from 'three/webgpu';
import { decodePng, type WorldSettings } from '@aige/core';
import type { AssetLibrary } from '../assets';
import { inflateBrowser } from './source';

interface Pixels { width: number; height: number; data: Uint8Array | Uint8ClampedArray }

// PNG 直接解码，避免浏览器预乘 alpha 时丢失高度为 0 的颜色或 AO 为 0 的法线。
async function pixels(assets: AssetLibrary, guid: string): Promise<Pixels> {
  const info = assets.resolver.get(guid);
  if (info?.type !== 'texture') throw new Error('找不到纹理 ' + guid);
  const response = await fetch(assets.resolver.url(info));
  if (!response.ok) throw new Error(info.path + ' HTTP ' + response.status);
  const blob = await response.blob();
  if (/\.png$/i.test(info.path)) {
    try {
      const p = await decodePng(new Uint8Array(await blob.arrayBuffer()), inflateBrowser);
      if (p.channels === 4 && p.bitDepth === 8) return { ...p, data: p.data as Uint8Array };
      const data = new Uint8Array(p.width * p.height * 4);
      const byte = (i: number) => p.data[i]! >> (p.bitDepth === 16 ? 8 : 0);
      for (let i = 0; i < p.width * p.height; i++) {
        const a = i * p.channels;
        for (let j = 0; j < 3; j++) data[4*i+j] = byte(a + (p.channels >= 3 ? j : 0));
        data[4*i+3] = p.channels % 2 ? 255 : byte(a + p.channels - 1);
      }
      return { width: p.width, height: p.height, data };
    } catch { /* 调色板等 PNG 用浏览器解码 */ }
  }
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  try {
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  } finally { bitmap.close(); }
}

function makeArray(data: Uint8Array, size: number, depth: number, srgb: boolean) {
  const tex = new THREE.DataArrayTexture(data, size, size, depth);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export async function layerTextures(s: WorldSettings, assets?: AssetLibrary, report?: (msg: string) => void) {
  const depth = s.layers.length;
  const size = s.layers.some(l => l.texture || l.packed) ? 512 : 1;
  const bytes = size * size * 4;
  const color = new Uint8Array(bytes * depth), surface = new Uint8Array(bytes * depth);
  async function fill(target: Uint8Array, layer: number, guid: string | null | undefined, fallback: number[]) {
    let image: Pixels | undefined;
    if (guid && assets) {
      try { image = await pixels(assets, guid); }
      catch (e) { report?.('地形图层 ' + (layer + 1) + ' 使用默认值：' + String(e)); }
    }
    const start = layer * bytes;
    if (!image) {
      target.set(fallback, start);
      for (let span = 4; span < bytes; span *= 2) target.copyWithin(start + span, start, start + span);
      return;
    }
    for (let y = 0; y < size; y++) {
      const row = Math.floor((size - y - 0.5) * image.height / size) * image.width;
      for (let x = 0; x < size; x++) {
        const src = (row + Math.floor((x + 0.5) * image.width / size)) * 4;
        const dst = start + (y * size + x) * 4;
        for (let k = 0; k < 4; k++) target[dst+k] = image.data[src+k]!;
      }
    }
  }
  // 顺序解码，避免同时保留 32 张原始大图。
  for (const [i, l] of s.layers.entries()) {
    const rgb = new THREE.Color(l.color).getHex();
    await fill(color, i, l.texture, [rgb >> 16, (rgb >> 8) & 255, rgb & 255, 128]);
    await fill(surface, i, l.packed, [128, 128, 235, 255]);
  }
  const albedo = makeArray(color, size, depth, true), packed = makeArray(surface, size, depth, false);
  return { albedo, packed, dispose() { albedo.dispose(); packed.dispose(); } };
}

export type TerrainArrays = Awaited<ReturnType<typeof layerTextures>>;
