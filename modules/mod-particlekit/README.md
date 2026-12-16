# ParticleKit · 粒子工坊

山雀 API 1 展现插件，版本 0.1.0，能力 `fx.particles`、`fx.stack`。无必选模块、第三方依赖或全局可变注册表。使用 CPU 固定步进，运行时不访问 DOM。编辑器使用相同的模拟结果做透视投影和加色精灵预览。

在模块管理器启用 `@aige/mod-particlekit`，打开底部「粒子工坊」。不要求已有场景。系统、发射器和粒子各按阶段排列，不需要连线。

1. 选择「飞火余烬」，点左侧「上升火星」。用「独显」检查单层；它只过滤预览，粒子池计数仍是全部发射器的总和。拖动旋转，右键拖动升降，滚轮缩放。
2. 在「粒子更新」右侧点 ＋ 增加恒力；展开输入 Y = −4，再把「积分位移」移到力之后。用暂停、单帧、时间轴查看效果。关闭「精灵渲染」会隐藏该层，关闭发射器则停止整层模拟。
3. 「复制」可叠加一层，修改精灵起止颜色和寿命。时间轴按完整周期扩展；单次效果计入最后一批粒子的最长寿命。改名不重置模拟。长循环修改模拟参数时只回算至少 24 秒的完整前序周期加当前相位。模块只能在同一阶段移动。箭头为灰色时已在边界。撤销和重做涵盖编辑、切换预设与导入，最多保留 64 步。
4. 导出 `*.fx.json` 后再切换面板。草稿仅保留在当前面板，重载或关闭会释放预览；不自动改工程、场景或玩家存档。导入上限 500 KiB。错误文件不替换现有草稿。移除插件前先取消工程脚本引用；已导出的文件自行保留。无旧档迁移。

## 游戏端

```ts
import { createFX, parseFX, presetFX } from '@aige/mod-particlekit';

const system = presetFX('impact'); // 或 parseFX(JSON.parse(text))
const sim = createFX(system, 256);
sim.step(1 / 60);
for (const p of sim.particles) {
  // 交给宿主实例批次：p.x / p.y / p.z，p.vx / p.vy / p.vz，
  // p.size、p.alpha、p.color、p.shape。p.emitter 是从 0 开始的发射器下标。
}
```

局部坐标以米计，Y 向上，速度为米/秒，size 是直径，color 为 #rrggbb，alpha 为 0–1。预览的 glow 是辉光，spark 是速度流线，star 是星芒，ring 在水平面。场景附着、材质与透明混合由宿主实现。宿主若使用其他精灵材质，最终外观会有差异。

- 每个实例有自己的种子、余量和预分配对象池；宿主上限只能下调系统预算。先回收过期槽位，再按发射器顺序分配；超出预算的请求直接记入 `sim.dropped`，不会排队。可调低系统「发射密度」避免前面的层占满池。粒子对象会被复用，跨帧留档需复制。
- `sim.step(dt)` 接受非负有限秒数，单次最多推进 0.25 秒，时间累积到 1/60 秒才会步进；长时间离线采样需分多次推进。周期四舍五入到帧。 `sim.time` 为总模拟秒数。非循环系统停止发射且粒子全部消亡时 `sim.done` 为 true；`sim.reset()` 从种子重播。持久化配置，不保存模拟器；把实例放宿主世界的 runtimeData，在卸载或世界切换时释放引用及渲染资源。
- 数据格式 `aige.fx/1`，预算 1–4096，种子为无符号 32 位整数，周期 0.05–60 秒，1–8 个发射器。每个堆栈不超过 32 项，模块为 `{id,enabled,params}`，参数都是数值；RGB 颜色写为 24 位整数，样式依次为 0–3。模块由注册表确定阶段。未知版本、未注册 ID、未知参数、越界值和乱序阶段会被拒绝。缺少的单个参数使用定义默认值。载入失败请保留之前系统或使用内置预设。

## 模块生命周期与代码扩展

系统生成只在创建及重置时执行；系统更新每步先运行。发射器生成在每个周期的首步运行；发射器更新每步从该层的生成原点开始，累加本步需求。粒子生成在取出池槽时执行；既有粒子先老化、更新，活跃粒子再应用渲染模块。每个阶段从上到下依次执行。没有显式「积分位移」就不会自动把速度加到位置；在精灵之前修改 alpha 会被后续精灵覆盖。

下例给某一发射器加横风，不产生跨世界状态：

```ts
import { createFXRegistry, createFX, fxModule, parseFX, presetFX, type FXDefinition } from '@aige/mod-particlekit';

const wind: FXDefinition = {
  id: 'local.wind', label: '横风', hint: '逐步改变 X 速度', stage: 'particleUpdate',
  fields: { force: { label: '加速度', initial: 1, min: -10, max: 10, step: .1 } },
  compile: v => ctx => { ctx.particle.vx += v.force * ctx.dt; },
};
const catalog = createFXRegistry([wind]);
const doc = presetFX('embers');
const stack = doc.emitters[0].stack;
stack.splice(stack.findIndex(m => m.id === 'solve'), 0, fxModule(wind.id, { force: 2 }, catalog));
const sim = createFX(parseFX(doc, catalog), 512, catalog);
sim.step(.1);
```

扩展代码是参与构建的本地 TypeScript，JSON 仅引用模块 ID。所有消费端需注册相同的定义。定制此插件时将定义放在包内共享源码中，编辑器、命令和运行时使用相同的注册表；`mountParticleKit(host, catalog)` 会按字段元数据生成控件。内置 `sample.pulse` 是一个完整可操作的注册示例，见 [pulseModule](src/index.ts)。

`compile` 只在编译堆栈时执行，可预计算常量。回调只访问当前阶段有效的数据，系统阶段使用 system、发射器阶段可以访问 emitter，粒子阶段再访问 particle。用 `ctx.random()` 取确定性随机数；不要保留上下文引用、在闭包累计可变计数、直接改粒子的 emitter 归属或使用外部时钟。需要改变寿命时保持 life 为有限正数。注册表按实例传入，运行时不执行文件携带的代码。

编辑器只读命令：`particlekit.inspect({preset:'aurora'})` 返回系统样例和模块目录；也可提供 `{system}` 执行校验。`particlekit.sample({system,seconds:0.2})` 采样 0–10 秒，返回数量、预算、丢弃量与前 16 颗粒子。预设键为 aurora、impact、embers、rain。

在引擎根目录运行 `pnpm exec vitest run modules/mod-particlekit/test/particle.test.ts`。测试涵盖分帧一致性、重置、回收、阶段顺序、生命周期、注册表隔离、边界与编辑器命令。
