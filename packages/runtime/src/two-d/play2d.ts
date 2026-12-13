// Play 时的 2D 渲染同步（render-sync 阶段）：精灵的帧 / 翻转 / 颜色、运行中改过的 Tilemap、相机缩放 / 震动 / 像素对齐、视差。
import * as THREE from 'three/webgpu';
import { defineSystem, type World } from '@aige/core';
import type { TwoDRuntime } from './attach';
import { camera2dData, pixelsPerUnit, spriteData, type View2D } from './view2d';

export function render2DSystem(view: { twoD: View2D; nodes: Map<string, { node: THREE.Object3D }> }, rt: TwoDRuntime) {
  const v = view.twoD;
  return defineSystem({
    name: 'aige.render2d',
    phase: 'render-sync',
    update: ({ world }: { world: World }) => {
      for (const [id, rec] of v.sprites) {
        const raw = world.entities.get(id)?.components.get('Sprite');
        if (raw) v.applySprite(rec, spriteData(raw));
      }
      for (const [id, m] of rt.store.maps) v.setTilemapGrid(id, m.grid);
      // 相机：缩放、震动、像素对齐（只改相机对象的本地偏移，不改实体数据）
      const cam = rt.camera;
      let camX = cam.pos[0], camY = cam.pos[1];
      if (cam.entity) {
        const oc = v.cameras.get(cam.entity);
        const raw = world.entities.get(cam.entity)?.components.get('Camera2D');
        if (oc && raw) {
          const d = camera2dData(raw);
          oc.userData.viewHeight = d.height / Math.max(0.05, cam.zoom);
          let ox = 0, oy = 0;
          if (world.time.elapsed < cam.shake.until) { const s = cam.shake.strength; ox = (Math.random() * 2 - 1) * s; oy = (Math.random() * 2 - 1) * s; }
          if (d.pixelSnap) { const ppu = pixelsPerUnit() * Math.max(0.05, cam.zoom); const sx = Math.round((camX + ox) * ppu) / ppu, sy = Math.round((camY + oy) * ppu) / ppu; ox = sx - camX; oy = sy - camY; }
          oc.position.x = ox; oc.position.y = oy;
          camX += ox; camY += oy;
        }
      }
      // 视差：显示位置 = 原位置 + 相机位置 × (1 − 系数)
      for (const r of world.entities.values()) {
        const p = r.components.get('Parallax') as { factor?: number[] } | undefined;
        if (!p) continue;
        const n = view.nodes.get(r.id)?.node;
        const tp = (r.components.get('Transform') as { pos?: number[] } | undefined)?.pos;
        if (!n || !tp) continue;
        const f = p.factor ?? [0.5, 0.5];
        n.position.x = (tp[0] ?? 0) + camX * (1 - (f[0] ?? 0.5));
        n.position.y = (tp[1] ?? 0) + camY * (1 - (f[1] ?? 0.5));
      }
    },
  });
}
