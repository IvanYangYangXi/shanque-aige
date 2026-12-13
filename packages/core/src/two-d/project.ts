// 项目维度（project.json 的 dimension、pixelsPerUnit，docs/03 第 4.1 节）。
export type ProjectDimension = '2d' | '3d';
export const DEFAULT_PIXELS_PER_UNIT = 32;

/** 2D 内置组件（场景里出现任意一个，运行时就挂上 2D 渲染和物理） */
export const TWO_D_COMPONENTS = ['Sprite', 'SpriteAnimator', 'Tilemap', 'Camera2D', 'Parallax', 'RigidBody2D', 'Collider2D', 'CharacterController2D', 'Joint2D'] as const;

export function dimensionOf(p: { dimension?: unknown } | null | undefined): ProjectDimension {
  return p?.dimension === '2d' ? '2d' : '3d';
}
export function pixelsPerUnitOf(p: { pixelsPerUnit?: unknown } | null | undefined): number {
  const n = p?.pixelsPerUnit;
  return typeof n === 'number' && n > 0 && n <= 4096 ? n : DEFAULT_PIXELS_PER_UNIT;
}

/** 场景是否用到 2D 组件 */
export function sceneUses2D(doc: { entities: { components: Record<string, unknown> }[] }): boolean {
  return doc.entities.some((e) => TWO_D_COMPONENTS.some((c) => c in (e.components ?? {})));
}