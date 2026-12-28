// 内置通用组件。禁止在这里加入任何具体玩法概念（见 docs/02 第 3 节）。
import { defineComponent, t } from './schema';

export const Transform = defineComponent('Transform', {
  pos: t.vec3([0, 0, 0], { label: '位置', description: '单位米，+Y 朝上' }),
  rot: t.vec3([0, 0, 0], { label: '旋转', description: '欧拉角，单位度，顺序 XYZ' }),
  scale: t.vec3([1, 1, 1], { label: '缩放' }),
}, { label: '变换', category: '基础', description: '相对父实体的位置、旋转和缩放。' }, true);

export const Primitive = defineComponent('Primitive', {
  shape: t.enum(['box', 'sphere', 'cylinder', 'capsule', 'cone', 'plane'] as const, 'box', { label: '形状' }),
  size: t.vec3([1, 1, 1], { label: '尺寸', description: '包围盒尺寸（米）：球取 x 为直径；圆柱/胶囊/圆锥取 x 为直径、y 为高度；平面取 x、z' }),
  color: t.color('#c8c8c8', { label: '颜色' }),
  roughness: t.number(0.8, { label: '粗糙度', min: 0, max: 1, step: 0.01 }),
  metallic: t.number(0, { label: '金属度', min: 0, max: 1, step: 0.01 }),
  castShadow: t.bool(true, { label: '投射阴影' }),
  material: t.assetRef('material', { label: '材质', description: '材质资产 GUID；设置后颜色、粗糙度、金属度以材质为准' }),
}, { label: '基础形体', category: '渲染', description: '白盒用的基础几何体（立方体、球、圆柱、胶囊、圆锥、平面）。' }, true);

export const Model = defineComponent('Model', {
  asset: t.assetRef('model', { label: '模型资产', description: '资产 GUID（a_ 开头），支持 glb / gltf / fbx / obj' }),
  material: t.assetRef('material', { label: '统一覆盖材质', description: '设置后模型所有材质槽都用这个材质（按槽覆盖优先）；null 表示不统一覆盖' }),
  slots: t.assetMap('material', { label: '按槽覆盖材质', description: '{ 材质槽名: 材质 GUID }，只影响这个实例；槽名用 asset_info 查看' }),
  castShadow: t.bool(true, { label: '投射阴影' }),
}, { label: '模型', category: '渲染', description: '引用一个模型资产。缩放和轴心按资产 meta 的 import 设置处理。' }, true);

export const Light = defineComponent('Light', {
  type: t.enum(['directional', 'point', 'spot', 'ambient', 'hemisphere'] as const, 'point', { label: '类型' }),
  color: t.color('#ffffff', { label: '颜色' }),
  intensity: t.number(1, { label: '强度', min: 0, step: 0.1 }),
  range: t.number(10, { label: '范围', min: 0, description: '点光源和聚光灯的衰减距离（米），0 表示不衰减' }),
  angle: t.number(45, { label: '张角', min: 1, max: 179, description: '聚光灯张角（度）' }),
  castShadow: t.bool(false, { label: '投射阴影' }),
}, { label: '灯光', category: '渲染', description: '平行光朝向由实体旋转决定（默认朝 -Y）。' }, true);

export const PostProcessVolume = defineComponent('PostProcessVolume', {
  enabled: t.bool(true, { label: '启用' }),
  unbound: t.bool(true, { label: '全局生效', description: '关闭后使用盒形范围，缩放变换可调整尺寸' }),
  priority: t.number(0, { label: '优先级', description: '数值越大越晚混合' }),
  weight: t.number(1, { label: '混合权重', min: 0, max: 1, step: 0.01 }),
  radius: t.number(2, { label: '外部过渡距离（米）', min: 0, step: 0.1 }),
  overlayOnly: t.bool(false, { label:'继承未调整的调色', description:'保留其他体积的调色，只覆盖偏离默认值的参数' }),
  overlayColor: t.color('#000000',{label:'叠加颜色'}),
  overlayOpacity: t.number(0,{label:'叠加强度',min:0,max:1,step:.01,description:'0 保留画面，1 完全覆盖。可在序列中打帧'}),
  exposure: t.number(0, { label: '曝光补偿（EV）', min: -8, max: 8, step: 0.1 }),
  saturation: t.number(1, { label: '饱和度', min: 0, max: 3, step: 0.01 }),
  contrast: t.number(1, { label: '对比度', min: 0, max: 3, step: 0.01 }),
  temperature: t.number(0, { label: '冷暖', min: -1, max: 1, step: 0.01 }),
  tint: t.number(0, { label: '绿 / 洋红', min: -1, max: 1, step: 0.01 }),
  gamma: t.number(1, { label: '伽马', min: 0.1, max: 4, step: 0.01 }),
  lift: t.number(0, { label: '黑位偏移', min: -1, max: 1, step: 0.01 }),
  gain: t.vec3([1,1,1], { label: 'RGB 增益' }),
  shadows: t.color('#ffffff', { label: '阴影染色' }),
  midtones: t.color('#ffffff', { label: '中间调染色' }),
  highlights: t.color('#ffffff', { label: '高光染色' }),
  tone: t.enum(['ACES','自定义','Reinhard','线性'] as const,'ACES',{label:'色调映射'}),
  slope: t.number(1.2, { label: '斜率', min: .2, max: 4, step: .01 }),
  toe: t.number(1, { label: '暗部趾段', min: .2, max: 3, step: .01 }),
  shoulder: t.number(1.5, { label: '高光肩段', min: .2, max: 4, step: .01 }),
  black: t.number(0, { label: '黑点', min: 0, max: .2, step: .001 }),
  white: t.number(4, { label: '白点', min: .25, max: 32, step: .05 }),
  material: t.assetRef('material', { label: '后处理材质', description: '请选择母材质为后处理的资产' }),
  materialWeight: t.number(1, { label: '材质权重', min: 0, max: 1, step: .01 }),
  vignette: t.number(0, { label: '暗角', min: 0, max: 1, step: 0.01 }),
}, { label: '后处理体积', category: '渲染', description: '按相机位置混合调色。局部盒默认边长 10 米。' }, true);

export const Camera = defineComponent('Camera', {
  sensorHeight: t.number(24, { label:'感光面高（mm）', min:1, max:100, step:.1, description:'固定垂直画幅，宽度随视口比例变化' }),
  fov: t.number(50, { label: '垂直 FOV（°）', min: .1, max: 175, description: '垂直视野（度）' }),
  near: t.number(0.1, { label: '近裁剪面', min: 0.01 }),
  far: t.number(500, { label: '远裁剪面', min: 1 }),
  main: t.bool(true, { label: '主相机', description: '运行时使用的相机' }),
}, { label: '相机', category: '渲染', description: '朝向实体的 -Z 方向。' }, true);

export const RigidBody = defineComponent('RigidBody', {
  type: t.enum(['fixed', 'dynamic', 'kinematic'] as const, 'dynamic', { label: '类型' }),
  mass: t.number(1, { label: '质量', min: 0, description: '千克' }),
  linearDamping: t.number(0, { label: '线性阻尼', min: 0 }),
  angularDamping: t.number(0.05, { label: '角阻尼', min: 0 }),
  gravityScale: t.number(1, { label: '重力倍率' }),
  lockRotation: t.bool(false, { label: '锁定旋转' }),
}, { label: '刚体', category: '物理', description: '参与物理模拟。需要配合 Collider 使用。' }, true);

export const Collider = defineComponent('Collider', {
  shape: t.enum(['auto', 'box', 'sphere', 'capsule', 'cylinder'] as const, 'auto', { label: '形状', description: 'auto 表示按 Primitive 的形状和尺寸生成' }),
  size: t.vec3([1, 1, 1], { label: '尺寸', description: 'shape 不是 auto 时使用，含义同 Primitive.size' }),
  offset: t.vec3([0, 0, 0], { label: '偏移' }),
  friction: t.number(0.5, { label: '摩擦', min: 0 }),
  restitution: t.number(0, { label: '弹性', min: 0, max: 1 }),
  sensor: t.bool(false, { label: '仅触发', description: '只检测重叠，不产生碰撞响应' }),
}, { label: '碰撞体', category: '物理', description: '碰撞形状，尺寸会乘以实体缩放。' }, true);
export const HeightFog = defineComponent('HeightFog', {
  color: t.color('#95b3d2', { label: '雾色' }),
  density: t.number(0.012, { label: '基准密度', min: 0, step: 0.001 }),
  falloff: t.number(0.06, { label: '高度衰减', min: 0, step: 0.005, description: '每上升一米的指数衰减系数，0 为均匀雾' }),
  start: t.number(8, { label: '起雾距离', min: 0 }),
  maxOpacity: t.number(0.94, { label: '最大不透明度', min: 0, max: 1, step: 0.01 }),
}, { label: '指数高度雾', category: '渲染', description: '以世界 Y 坐标为基准高度，沿视线积分。使用第一个可见的高度雾。' }, true);

export const LocalFog = defineComponent('LocalFog', {
  color: t.color('#c5daef', { label: '雾色' }),
  density: t.number(0.08, { label: '中心密度', min: 0, step: 0.005 }),
  radii: t.vec3([12, 2, 8], { label: '半径', description: '局部 X、Y、Z 三个方向的半径，单位米' }),
}, { label: '局部雾', category: '渲染', description: '随实体移动、旋转和缩放的椭球雾体，边缘渐隐。最多同时显示前四个可见雾体。' }, true);

export const WaterSurface = defineComponent('WaterSurface', {
  size: t.vec2([32, 32], { label: '宽度和长度' }),
  shallow: t.color('#519a82', { label: '浅滩色' }),
  deep: t.color('#103d50', { label: '深水色' }),
  absorption: t.number(0.85, { label: '吸收系数', min: 0, step: 0.05 }),
  rippleStrength: t.number(0.11, { label: '波纹强度', min: 0, step: 0.01 }),
  speed: t.number(0.35, { label: '流速', step: 0.01 }),
  reflection: t.number(0, { label: '平面倒影', description: '开启后额外绘制一次半分辨率倒影，0 为关闭', min: 0, max: 1, step: 0.01 }),
  glint: t.number(0, { label: '日光闪烁', min: 0, step: 0.1 }),
  sun: t.vec3([-0.4, 0.35, -1], { label: '太阳方向', description: '从水面指向太阳的世界方向，用于模拟碎光' }),
  sunColor: t.color('#ffdb87', { label: '碎光颜色' }),
  foam: t.number(0.35, { label: '岸线白沫', min: 0, max: 1, step: 0.01 }),
}, { label: '动态水面', category: '渲染', description: '水平水面。根据场景深度在浅滩与深水之间渐变，反射环境天光。' }, true);

/** 天光的 6 个方向：默认指向 6 个轴，方位角从北（-Z）顺时针量到东（+X），仰角向上为正 */
export const SKY_LOBES = [
  { key: 'up', label: '上', color: '#b8cdf0', dir: [0, 90] },
  { key: 'down', label: '下', color: '#4a4540', dir: [0, -90] },
  { key: 'east', label: '东', color: '#8f9bb0', dir: [90, 0] },
  { key: 'west', label: '西', color: '#8f9bb0', dir: [270, 0] },
  { key: 'south', label: '南', color: '#8f9bb0', dir: [180, 0] },
  { key: 'north', label: '北', color: '#8f9bb0', dir: [0, 0] },
] as const;

const lobeFields: Record<string, ReturnType<typeof t.color> | ReturnType<typeof t.number> | ReturnType<typeof t.vec2>> = {};
for (const l of SKY_LOBES) {
  lobeFields[l.key] = t.color(l.color, { label: l.label + ' 颜色' });
  lobeFields[l.key + 'Intensity'] = t.number(1, { label: l.label + ' 强度', min: 0, max: 20, step: 0.05 });
  lobeFields[l.key + 'Dir'] = t.vec2([l.dir[0], l.dir[1]], { label: l.label + ' 方向', description: '[方位角, 仰角]（度）。方位角从北（-Z）顺时针到东（+X）；仰角 90 朝上，-90 朝下' });
}

export const SkyLight = defineComponent('SkyLight', {
  mode: t.enum(['colors', 'texture'] as const, 'colors', { label: '来源', description: 'colors：6 个方向各自的颜色、强度和方向混合成环境光（最轻量）；texture：用 HDR / EXR / 全景图' }),
  ...lobeFields,
  sharpness: t.number(6, { label: '过渡锐度', min: 1, max: 64, step: 0.5, description: 'colors 模式下方向之间的过渡：越大每个方向的影响范围越集中，越小越柔和' }),
  texture: t.assetRef('hdri', { label: '环境贴图', description: 'mode=texture 时使用：hdr / exr，或等距柱状投影的 png / jpg' }),
  rotation: t.number(0, { label: '贴图旋转', description: 'mode=texture 时绕 Y 轴旋转（度）' }),
  intensity: t.number(1, { label: '总强度', min: 0, max: 10, step: 0.05 }),
  background: t.bool(false, { label: '作为背景', description: '把环境显示为天空背景；关闭时用场景背景色' }),
  backgroundBlur: t.number(0, { label: '背景模糊', min: 0, max: 1, step: 0.01 }),
}, { label: '天光', category: '渲染', description: '环境光照和反射（金属、光滑表面会反射它）。colors 模式下 6 个方向的颜色、强度、方向都可以单独调整，和天光实体的位置、旋转无关。一个场景只用第一个天光。' }, true);
