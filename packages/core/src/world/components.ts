// 大场景用的通用组件：样条、区域体（docs/05 第 6 节）。只放通用概念，玩法含义由模块和脚本决定。
import { defineComponent, t } from '../schema';

export const Spline = defineComponent('Spline', {
  points: t.vec3List([[0, 0, 0], [4, 0, 0], [8, 0, 4]], { label: '控制点', description: '本地坐标（米），自动切线或自定义贝塞尔切线；在视口里选中后可以拖动每个点', max: 256 }),
  roll: t.numberList([],{label:'逐点倾角（度）',max:256}),
  incoming: t.vec3List([], { label: '入切线', max: 256 }),
  outgoing: t.vec3List([], { label: '出切线', max: 256 }),
  closed: t.bool(false, { label: '闭合' }),
  tension: t.number(0.5, { label: '张力', min: 0, max: 1, step: 0.05, description: '0 折线，0.5 平滑' }),
  road: t.bool(false, { label: '显示路面', description: '沿样条生成可见路面，不生成物理碰撞' }),
  material: t.assetRef('material', { label: '路面材质' }),
  edgeMaterial: t.assetRef('material', { label: '路缘材质', description: 'ID 1，留空时继承主体材质。' }),
  worldUV: t.bool(true,{label:'世界坐标铺贴',description:'按世界 XZ 每 4 米重复，适用于无方向的路面纹理'}),
  startJunction: t.entityRef({label:'起点路口'}),
  endJunction: t.entityRef({label:'终点路口'}),
  startPort: t.number(0,{min:0,max:7,label:'起点入口'}),
  endPort: t.number(0,{min:0,max:7,label:'终点入口'}),
  startWidth: t.number(0, { label: '起点宽度', min: 0, description: '0 使用道路宽度' }),
  endWidth: t.number(0, { label: '终点宽度', min: 0, description: '0 使用道路宽度' }),
  width: t.number(2, { label: '宽度', min: 0, description: '道路、路径的宽度（米），用于路面显示和玩法读取' }),
  color: t.color('#ffcc33', { label: '显示颜色' }),
}, { label: '样条', category: '场景', description: '道路、路径、边界等曲线。运行时可以用 SDK 读取点并沿曲线取样（例如沿路径刷出物体）。' }, true);

// 每个入口为局部 [X, 宽度, Z]，所有入口共享路口平面。
export const RoadJunction = defineComponent('RoadJunction', {
  shape: t.enum(['auto','tee','fork','cross'] as const,'auto',{label:'路口造型'}),
  ports: t.vec3List([[6,4,0], [0,4,6], [-6,4,0], [0,4,-6]], { label: '路口入口', max: 8 }),
  radius: t.number(2, { label: '圆角半径', min: 0, step: 0.25 }),
  color: t.color('#987958', { label: '路面颜色' }),
  material: t.assetRef('material', { label: '路面材质' }),
  edgeMaterial: t.assetRef('material', { label: '路缘材质', description: 'ID 1，留空时继承主体材质。' }),
  worldUV: t.bool(true,{label:'世界坐标铺贴',description:'按世界 XZ 每 4 米重复，适用于无方向的路面纹理'}),
}, { label: '道路交叉口', category: '场景', description: '按入口方向和宽度生成圆角路面' }, true);

export const RegionVolume = defineComponent('RegionVolume', {
  shape: t.enum(['box', 'polygon'] as const, 'box', { label: '形状', description: 'box：以实体为中心的盒子；polygon：按 points 的 XZ 围成的多边形柱' }),
  size: t.vec3([4, 3, 4], { label: '尺寸', description: 'box 的长宽高（米）；polygon 只用 y 作为高度' }),
  points: t.vec3List([[-2, 0, -2], [2, 0, -2], [2, 0, 2], [-2, 0, 2]], { label: '多边形顶点', description: 'polygon 时使用，本地坐标，只看 x、z', max: 128 }),
  kind: t.enum(['location', 'spawn', 'trigger', 'custom'] as const, 'location', { label: '用途', description: 'location 地点标识；spawn 刷出区；trigger 触发区；custom 自定义' }),
  label: t.string('', { label: '标签', description: '地点名或自定义标签，进入/离开事件里会带上' }),
  filterTag: t.string('', { label: '检测标签', description: '只检测带这个标签的实体；空表示检测所有动态和运动学刚体' }),
  color: t.color('#33c3ff', { label: '显示颜色' }),
}, { label: '区域', category: '场景', description: '盒形或多边形柱体积。运行时检测实体进入和离开（回调接口：SDK 的 regions.onEnter / onExit）。' }, true);
