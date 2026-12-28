// 运行时通用组件（docs/04 第 7.3、9 节）：相机跟随、高亮、音源、动画、角色控制器、场景传送、HUD 血条。
// 只放通用能力，禁止加入具体玩法概念（docs/02 第 3 节）。
import { defineComponent, t } from './schema';

export const CameraFollow = defineComponent('CameraFollow', {
  target: t.string('', { label: '跟随目标', description: '实体名或实体 ID；为空时不跟随' }),
  mode: t.enum(['topdown', 'thirdPerson'] as const, 'topdown', { label: '模式', description: 'topdown：2.5D 俯视跟随；thirdPerson：第三人称跟在目标身后' }),
  distance: t.number(16, { label: '距离', min: 0.5, description: '相机到注视点的距离（米）' }),
  pitch: t.number(55, { label: '俯仰角', min: -30, max: 89, description: '相机向下看的角度（度），俯视常用 45～65，第三人称常用 10～25' }),
  yaw: t.number(0, { label: '方位角', description: '绕 Y 轴（度）。俯视模式固定；第三人称模式为初始值，之后可以用鼠标或 camera.orbit 旋转' }),
  height: t.number(1.2, { label: '注视点高度', description: '注视点在目标原点上方的高度（米）' }),
  lookAhead: t.number(2, { label: '前移距离', min: 0, description: '俯视模式：注视点沿瞄准方向前移的距离（米）；瞄准方向由 camera.setAim 设置，没有设置时取目标的移动方向' }),
  smoothing: t.number(8, { label: '平滑', min: 0, description: '跟随的紧密程度，越大越紧；0 表示不平滑' }),
  mouseOrbit: t.bool(true, { label: '鼠标旋转', description: '第三人称：按住鼠标右键拖动旋转视角' }),
  collide: t.bool(true, { label: '防穿墙', description: '第三人称：目标和相机之间有碰撞体时把相机拉近' }),
  fadeOccluders: t.bool(true, { label: '遮挡物淡出', description: '挡在相机和目标之间的物体变成半透明' }),
  fadeOpacity: t.number(0.25, { label: '淡出透明度', min: 0, max: 1, step: 0.05 }),
}, { label: '相机跟随', category: '相机', description: '挂在带 Camera 的实体上，让相机跟随目标：俯视（2.5D）或第三人称。' }, true);

export const Highlight = defineComponent('Highlight', {
  enabled: t.bool(true, { label: '启用' }),
  color: t.color('#ffd166', { label: '描边颜色', description: '同一帧里所有高亮共用第一个可见高亮的颜色' }),
  thickness: t.number(1.5, { label: '粗细', min: 0.5, max: 6, step: 0.1 }),
  pulse: t.number(0, { label: '闪烁速度', min: 0, max: 10, description: '每秒闪烁次数，0 表示不闪' }),
}, { label: '高亮描边', category: '渲染', description: '运行时给实体加轮廓描边（例如可交互物体、选中目标）。被遮挡的部分用暗色显示。' }, true);

export const AudioSource = defineComponent('AudioSource', {
  clip: t.assetRef('audio', { label: '音频', description: '音频资产 GUID（wav / ogg / mp3）' }),
  bus: t.enum(['sfx', 'music', 'ui'] as const, 'sfx', { label: '总线', description: '音量按总线控制：Master 下分 Music、SFX、UI' }),
  volume: t.number(1, { label: '音量', min: 0, max: 4, step: 0.05 }),
  pitch: t.number(1, { label: '音调', min: 0.25, max: 4, step: 0.05 }),
  loop: t.bool(false, { label: '循环' }),
  autoplay: t.bool(true, { label: '自动播放', description: '运行开始时播放' }),
  spatial: t.bool(true, { label: '3D 音源', description: '按和听者（主相机）的距离衰减、按方位左右声道' }),
  refDistance: t.number(3, { label: '参考距离', min: 0.1, description: '这个距离内音量不衰减（米）' }),
  maxDistance: t.number(40, { label: '最大距离', min: 1, description: '超过这个距离不再继续衰减（米）' }),
}, { label: '音源', category: '音频', description: 'WebAudio 播放音频；3D 音源跟随实体位置。脚本里用 audio.play 播放一次性音效。' }, true);

export const MaterialTrack = defineComponent('MaterialTrack',{
  asset:t.assetRef('material',{label:'共享材质资产',description:'动画作用于场景中所有使用此资产的共享材质槽。实例槽独立播放。'}),
},{label:'材质资产动画',category:'动画',description:'在当前场景中驱动共享材质，不修改资产文件。'},true);

export const KeyframeMotion = defineComponent('KeyframeMotion', {
  clip: t.string('', { label: '关键帧数据' }),
}, { label: '关键帧动画', category: '动画', description: '开局自动播放相对位移、旋转和缩放，仅影响显示。' }, true);

export const Animator = defineComponent('Animator', {
  graph: t.string('', { label: '动画图', description: '脚本里用 defineAnimGraph 注册的动画图名称；为空时循环播放 clip' }),
  clip: t.string('', { label: '默认片段', description: '没有动画图时循环播放的动画片段名；为空时取模型的第一个片段' }),
  speed: t.number(1, { label: '速度', min: 0, max: 10, step: 0.05 }),
  rootMotion: t.bool(false, { label: '根运动', description: '把动画里根骨骼的水平位移应用到实体位置上' }),
}, { label: '动画', category: '动画', description: '驱动模型的动画：AnimationMixer + 动画图（状态机、参数、混合、动画事件），可选根运动。需要 Model 组件。' }, true);

export const CharacterController = defineComponent('CharacterController', {
  maxSlope: t.number(45, { label: '最大坡度', min: 0, max: 89, description: '能走上去的最大坡度（度）' }),
  stepHeight: t.number(0.3, { label: '台阶高度', min: 0, description: '能自动迈上去的台阶高度（米）' }),
  snapToGround: t.number(0.3, { label: '贴地距离', min: 0, description: '下坡和下台阶时自动贴地的距离（米）' }),
  gravity: t.number(20, { label: '重力', min: 0, description: '每秒竖直速度增加量（米/秒²），0 表示不受重力' }),
  skin: t.number(0.02, { label: '间隙', min: 0.001, description: '和其他碰撞体之间保留的间隙（米）' }),
}, { label: '角色控制器', category: '物理', description: '运动学角色控制器：脚本调用 physics.move 移动，会沿墙滑动、上台阶、贴地。需要配合 Collider（通常是 capsule）。' }, true);

export const SpawnPoint = defineComponent('SpawnPoint', {
  name: t.string('start', { label: '名称', description: '传送和切换场景时用这个名字指定出生点' }),
}, { label: '出生点', category: '场景', description: '场景切换或传送的目标位置（取实体的位置和朝向）。' }, true);

export const Portal = defineComponent('Portal', {
  targetScene: t.string('', { label: '目标场景', description: '例如 scenes/level2.scene.json；为空表示在当前场景内传送' }),
  spawn: t.string('start', { label: '出生点', description: '目标场景里 SpawnPoint 的名称' }),
  radius: t.number(1.5, { label: '触发半径', min: 0.1, description: '带 triggerTag 标签的实体进入这个水平半径时触发（米）' }),
  triggerTag: t.string('player', { label: '触发标签', description: '只有带这个标签的实体会触发' }),
}, { label: '传送点', category: '场景', description: '实体进入范围后切换场景或传送到出生点。' }, true);

export const HudBar = defineComponent('HudBar', {
  value: t.number(100, { label: '当前值' }),
  max: t.number(100, { label: '最大值', min: 0.0001 }),
  color: t.color('#e5484d', { label: '颜色' }),
  width: t.number(60, { label: '宽度', min: 10, description: '像素' }),
  offset: t.number(2.2, { label: '高度', description: '显示在实体原点上方多少米' }),
  label: t.string('', { label: '文字', description: '显示在条上的文字；为空时不显示' }),
  hideWhenFull: t.bool(false, { label: '满时隐藏' }),
}, { label: 'HUD 数值条', category: 'UI', description: '跟随实体的数值条（例如血条、进度条）。脚本改 value 即可更新。' }, true);
