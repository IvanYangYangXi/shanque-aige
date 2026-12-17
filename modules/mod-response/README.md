# @aige/mod-response · 0.1.0

API 1 · gameplay · combat.response。无依赖、持久状态或资源句柄。项目负责输入时机与伤害落点。包提供判定窗口配置和反应奖励，时间单位为秒。传入难度 0 / 1 / 2 调用 defenseWindow(d) 取得格挡持续、精准闪避与保护时间，cueWindow(instant,d) 取得闪光时机。未传难度时沿用原阈值，避免影响其他工程。

```ts
import { respond, advantage } from '@aige/mod-response';
const r = respond(3, 1, 2, false); // 首领已积 1，本次积 2，眩晕 2.3s 并清零
const damage = Math.round(20 * advantage(0, 0, 1)); // 31
```

kind 0/1 为普通、2 精英、3 首领。previous 是非负层数，weight 取 1 或 2。dodge 不增加层数。返回 count、stun、counter、immunity。属性分别为攻击、弱点、抗性索引，倍率为 1.55、0.69 或 1。数值是本版本预设。移除前删除对应脚本引用，无存档迁移。

`cueWindow(instant)` 给出快攻和常规攻击的反应时窗（秒）。`reactionReward(mode)` 返回基础能量、格挡权重和反击倍率：dodge 无积层，guard 单人，assist 双人共享两倍基础奖励。调用方负责判断受击者、跟踪攻击来源、上限截断、动作及分摊。
