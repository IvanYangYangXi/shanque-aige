// 2D 内置组件（docs/04 第 15 节）：精灵、帧动画、Tilemap、2D 相机、视差、2D 刚体 / 碰撞体 / 角色控制器。
// 2D 项目在 XY 平面：+X 向右、+Y 向上，Z 只用于排序；单位米（pixelsPerUnit 决定 1 米多少像素）。
import { defineComponent, t } from '../schema';

export const SORTING_LAYERS = ['background', 'back', 'default', 'front', 'foreground'] as const;
export type SortingLayer = (typeof SORTING_LAYERS)[number];

export const Sprite = defineComponent('Sprite', {
  texture: t.assetRef('texture', { label: '贴图', description: '贴图资产 GUID（png，像素风建议导入时用 nearest 过滤）' }),
  grid: t.vec2([1, 1], { label: '切片', description: '把贴图按 [列, 行] 均分成帧（精灵图集）；[1, 1] 表示整张图' }),
  frame: t.number(0, { label: '帧', min: 0, step: 1, description: '当前帧序号（从左到右、从上到下，0 开始）；SpriteAnimator 会改它' }),
  size: t.vec2([0, 0], { label: '尺寸', description: '世界尺寸（米）；[0, 0] 表示按像素尺寸 / pixelsPerUnit 自动计算' }),
  pivot: t.vec2([0.5, 0.5], { label: '轴心', description: '0～1，[0.5, 0] 是底边中点（角色常用）' }),
  color: t.color('#ffffff', { label: '颜色', description: '和贴图相乘' }),
  opacity: t.number(1, { label: '不透明度', min: 0, max: 1, step: 0.05, description: '小于 1 时按半透明排序绘制（不写深度）' }),
  flipX: t.bool(false, { label: '水平翻转' }),
  flipY: t.bool(false, { label: '竖直翻转' }),
  sortingLayer: t.enum(SORTING_LAYERS, 'default', { label: '排序层', description: 'background < back < default < front < foreground；同层按 order，再按 Z' }),
  order: t.number(0, { label: '层内顺序', min: -1000, max: 1000, step: 1 }),
}, { label: '精灵', category: '2D', description: '2D 精灵：在实体的 XY 平面上画一张贴图（或图集里的一帧），像素对齐、按排序层叠放。' }, true);

export const SpriteAnimator = defineComponent('SpriteAnimator', {
  clips: t.spriteClips([], { label: '片段', description: '[{ name, frames: [帧序号...], fps, loop, events: [{ frame: 片段内第几帧, name }] }]' }),
  clip: t.string('', { label: '默认片段', description: '开始运行时播放的片段名；为空时取第一个' }),
  playing: t.bool(true, { label: '自动播放' }),
  speed: t.number(1, { label: '速度', min: 0, max: 10, step: 0.05 }),
}, { label: '帧动画', category: '2D', description: '按帧切换 Sprite.frame：片段 = 帧列表 + fps + 是否循环 + 帧事件。脚本用 sprites.play(实体, 片段) 切换；帧事件发 aige.sprite.event，非循环片段播完发 aige.sprite.end。' }, true);

export const Tilemap = defineComponent('Tilemap', {
  tileset: t.assetRef('tileset', { label: '图块集', description: '图块集资产（*.tileset.json）GUID' }),
  cellSize: t.vec2([1, 1], { label: '格子尺寸', description: '每格的世界尺寸（米）；默认 1 米 = 一个图块' }),
  layers: t.tileLayers([{ name: 'ground', z: 0, collide: true, visible: true, tint: '#ffffff', rows: {} }], { label: '图层', description: '[{ name, z, collide, visible, tint, rows: { "y0": "-2: 1 1 1 . 1" } }]' }),
}, { label: 'Tilemap', category: '2D', description: '图块地图：多个图层，稀疏存储（每行一个字符串，便于 diff）。格子 (x, y) 覆盖实体本地 [x·宽, (x+1)·宽) × [y·高, (y+1)·高)。参与碰撞的图层按 tileset 的每格碰撞类型自动生成合并后的碰撞体（solid / oneway）。用 tilemap_edit 或编辑器的 Tilemap 工具修改。' }, true);

export const Camera2D = defineComponent('Camera2D', {
  height: t.number(12, { label: '视野高度', min: 0.5, description: '屏幕竖直方向能看到多少米（正交相机）；宽度按屏幕比例' }),
  zoom: t.number(1, { label: '缩放', min: 0.05, max: 20, step: 0.05 }),
  follow: t.string('', { label: '跟随目标', description: '实体名或 ID；为空时不跟随（用实体自己的位置）' }),
  offset: t.vec2([0, 0], { label: '偏移', description: '注视点相对目标的偏移（米）' }),
  smoothing: t.number(8, { label: '平滑', min: 0, description: '越大跟得越紧；0 表示不平滑' }),
  deadZone: t.vec2([0, 0], { label: '死区', description: '目标在这个范围（宽, 高，米）内移动时相机不动' }),
  bounded: t.bool(false, { label: '限制范围' }),
  min: t.vec2([-50, -50], { label: '范围左下' }),
  max: t.vec2([50, 50], { label: '范围右上' }),
  pixelSnap: t.bool(true, { label: '像素对齐', description: '相机位置对齐到 1/pixelsPerUnit，像素风不抖动' }),
  main: t.bool(true, { label: '主相机' }),
}, { label: '2D 相机', category: '2D', description: '正交相机，看向 -Z。可跟随目标（平滑、死区）、限制在范围内、像素对齐。' }, true);

export const Parallax = defineComponent('Parallax', {
  factor: t.vec2([0.5, 0.5], { label: '视差系数', description: '相机移动时实体跟着移动的比例被抵消多少：1 = 正常（随世界），0 = 固定在屏幕上，0.5 = 远景' }),
}, { label: '视差', category: '2D', description: '远景 / 近景层：显示位置 = 原位置 + 相机位置 × (1 − 系数)。只影响画面，不影响逻辑和碰撞。' }, true);

export const RigidBody2D = defineComponent('RigidBody2D', {
  type: t.enum(['fixed', 'dynamic', 'kinematic'] as const, 'dynamic', { label: '类型' }),
  mass: t.number(1, { label: '质量', min: 0 }),
  linearDamping: t.number(0, { label: '线性阻尼', min: 0 }),
  gravityScale: t.number(1, { label: '重力倍率' }),
  lockRotation: t.bool(true, { label: '锁定旋转' }),
  ccd: t.bool(false, { label: '连续碰撞检测', description: '高速小物体防穿透' }),
}, { label: '2D 刚体', category: '2D 物理', description: 'Rapier 2D 刚体。需要配合 Collider2D。' }, true);

export const Collider2D = defineComponent('Collider2D', {
  shape: t.enum(['box', 'circle', 'capsule', 'polygon'] as const, 'box', { label: '形状' }),
  size: t.vec2([1, 1], { label: '尺寸', description: '盒：[宽, 高]；圆：取宽为直径；胶囊（竖直）：[直径, 总高]（米），乘实体缩放' }),
  offset: t.vec2([0, 0], { label: '偏移' }),
  points: t.vec2List([], { label: '多边形顶点', description: 'shape=polygon：凸多边形顶点 [[x, y], ...]（本地坐标，米）' }),
  friction: t.number(0.2, { label: '摩擦', min: 0 }),
  restitution: t.number(0, { label: '弹性', min: 0, max: 1 }),
  sensor: t.bool(false, { label: '仅触发', description: '只检测重叠，不产生碰撞' }),
  oneWay: t.bool(false, { label: '单向平台', description: '只从上方碰撞（角色控制器从下面可以跳上来，按住下 + 跳可以落下）' }),
}, { label: '2D 碰撞体', category: '2D 物理', description: '2D 碰撞形状。只有 Collider2D 没有 RigidBody2D 时是固定碰撞体。' }, true);

export const CharacterController2D = defineComponent('CharacterController2D', {
  gravity: t.number(30, { label: '重力', min: 0, description: '竖直速度每秒减少量（米/秒²）' }),
  maxFallSpeed: t.number(20, { label: '最大下落速度', min: 0 }),
  maxSlope: t.number(46, { label: '最大坡度', min: 0, max: 89 }),
  snapToGround: t.number(0.2, { label: '贴地距离', min: 0 }),
  skin: t.number(0.02, { label: '间隙', min: 0.001 }),
}, { label: '2D 角色控制器', category: '2D 物理', description: '运动学角色控制器：脚本调用 physics2d.move 横向移动，引擎处理重力、地面检测、斜坡、单向平台（physics2d.jump 起跳，physics2d.dropThrough 从单向平台落下）。需要 Collider2D（通常 box 或 capsule）。' }, true);
export const JOINT2D_TYPES = ['fixed', 'revolute', 'spring', 'prismatic', 'rope'] as const;
export type Joint2DType = (typeof JOINT2D_TYPES)[number];

export const Joint2D = defineComponent('Joint2D', {
  type: t.enum(JOINT2D_TYPES, 'revolute', { label: '类型', description: 'fixed 固定（焊死）；revolute 转轴（摆锤、门）；spring 弹簧 / 距离（stiffness 越大越接近固定距离）；prismatic 滑轨（只能沿 axis 移动，stiffness > 0 时回弹到原位 = 弹簧平台）；rope 绳索（最大距离）' }),
  target: t.string('', { label: '连接对象', description: '另一个实体的名称或 ID（需要 RigidBody2D 或 Collider2D）；为空时连到世界上的固定点（本实体锚点开始运行时的世界位置）' }),
  anchor: t.vec2([0, 0], { label: '锚点', description: '本实体上的连接点（本地坐标，米）' }),
  targetAnchor: t.vec2([0, 0], { label: '目标锚点', description: '连接对象上的连接点（它的本地坐标，米）；没有连接对象时不用' }),
  axis: t.vec2([0, 1], { label: '滑轨方向', description: 'prismatic：本实体本地坐标里的移动方向' }),
  limitsEnabled: t.bool(false, { label: '限制范围' }),
  limits: t.vec2([0, 0], { label: '范围', description: 'revolute：最小 / 最大角度（度）；prismatic：沿 axis 的最小 / 最大位移（米）' }),
  length: t.number(0, { label: '长度', min: 0, description: 'spring 的静止长度、rope 的最大长度（米）；0 表示取开始运行时两个锚点的距离' }),
  stiffness: t.number(0, { label: '刚度', min: 0, description: 'spring 的弹簧刚度；revolute / prismatic 大于 0 时回弹到初始角度 / 位置' }),
  damping: t.number(0, { label: '阻尼', min: 0 }),
  motorSpeed: t.number(0, { label: '马达速度', description: 'revolute（度/秒）/ prismatic（米/秒）：非 0 时持续驱动' }),
  collideConnected: t.bool(false, { label: '相连物体互相碰撞' }),
}, { label: '2D 关节', category: '2D 物理', description: '把本实体的 2D 刚体和另一个刚体（或世界上的固定点）连起来：固定、转轴、弹簧、滑轨、绳索。本实体通常是 dynamic 刚体。' }, true);
