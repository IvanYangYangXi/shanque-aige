// 大场景用的通用组件：样条、区域体（docs/05 第 6 节）。只放通用概念，玩法含义由模块和脚本决定。
import { defineComponent, t } from '../schema';

export const Spline = defineComponent('Spline', {
  points: t.vec3List([[0, 0, 0], [4, 0, 0], [8, 0, 4]], { label: '控制点', description: '本地坐标（米），按顺序连成 Catmull-Rom 曲线；在视口里选中后可以拖动每个点', max: 256 }),
  closed: t.bool(false, { label: '闭合' }),
  tension: t.number(0.5, { label: '张力', min: 0, max: 1, step: 0.05, description: '0 折线，0.5 平滑' }),
  road: t.bool(false, { label: '显示路面', description: '沿样条生成可见路面，不生成物理碰撞' }),
  width: t.number(2, { label: '宽度', min: 0, description: '道路、路径的宽度（米），用于路面显示和玩法读取' }),
  color: t.color('#ffcc33', { label: '显示颜色' }),
}, { label: '样条', category: '场景', description: '道路、路径、边界等曲线。运行时可以用 SDK 读取点并沿曲线取样（例如沿路径刷出物体）。' }, true);

export const RegionVolume = defineComponent('RegionVolume', {
  shape: t.enum(['box', 'polygon'] as const, 'box', { label: '形状', description: 'box：以实体为中心的盒子；polygon：按 points 的 XZ 围成的多边形柱' }),
  size: t.vec3([4, 3, 4], { label: '尺寸', description: 'box 的长宽高（米）；polygon 只用 y 作为高度' }),
  points: t.vec3List([[-2, 0, -2], [2, 0, -2], [2, 0, 2], [-2, 0, 2]], { label: '多边形顶点', description: 'polygon 时使用，本地坐标，只看 x、z', max: 128 }),
  kind: t.enum(['location', 'spawn', 'trigger', 'custom'] as const, 'location', { label: '用途', description: 'location 地点标识；spawn 刷出区；trigger 触发区；custom 自定义' }),
  label: t.string('', { label: '标签', description: '地点名或自定义标签，进入/离开事件里会带上' }),
  filterTag: t.string('', { label: '检测标签', description: '只检测带这个标签的实体；空表示检测所有动态和运动学刚体' }),
  color: t.color('#33c3ff', { label: '显示颜色' }),
}, { label: '区域', category: '场景', description: '盒形或多边形柱体积。运行时检测实体进入和离开（回调接口：SDK 的 regions.onEnter / onExit）。' }, true);
