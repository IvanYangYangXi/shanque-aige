---
name: aige-playability
description: 山雀 AIGE 可玩性诊断。当用户觉得游戏单调、不好玩、重复游玩动力不足，或想从 20 种游戏机制中挑选改进方向时使用。运行异常交给 aige-debug-loop。
---

# 从玩家遇到的问题出发

1. 在山雀项目中用 `project_status` 确定工程和阶段，按需看 design、玩法脚本、配表和试玩记录。只给了玩法描述时可以直接分析，说明哪些是推测。
2. 用一句话描述玩家反复做的动作、得到的反馈和下一步决策。指出一个有证据的薄弱点，例如“两条路耗时相同，但右路无奖励”。先检查输入失效、判定错误等缺陷，已有机制可调时优先调参。
3. 从下表挑选与问题直接相关的 1～3 项，用 `skill_read(name="aige-design-combo")` 这样的调用按名读取。若没有合适的，解释缺口。点名机制时直接使用该项。避免把同一问题的备选方案全部叠加。
4. 给出优先级、最小改动、涉及的场景或数据、难度变化、可能失效的情况和一次可复现的对照试玩。保持同一关卡、种子和起始状态，分别记录改前与改后行为。以玩家能否理解、做出取舍和掌握操作为判断依据。
5. 只要求诊断时停在方案。用户已要求实现时按项目工作流衔接 aige-scripting 和 aige-debug-loop，核对 `script_check`、`project_validate` 和实际试玩结果，明确未测项。

| 体验问题 | 可选技能 |
| --- | --- |
| 路线总有唯一解，或继续挑战没有代价 | 风险回报（aige-design-risk-reward）、见好就收（aige-design-bank-or-push） |
| 操作手感缺少层次 | 连击计量条（aige-design-combo）、完美时机（aige-design-timing） |
| 升级趋同，装备和资源没有取舍 | 三选一（aige-design-pick-three）、组合联动（aige-design-synergy）、硬克制（aige-design-counters）、一种资源两种用途（aige-design-dual-resource） |
| 伤害突然、战力平淡、局势过早锁定或拖延 | 危险预警（aige-design-telegraph）、战力爆发（aige-design-power-spike）、翻盘机制（aige-design-comeback）、空间收缩（aige-design-closing-space） |
| 失败原因难懂、重开慢或重复挑战缺少目标 | 差一点（aige-design-near-miss）、秒重试（aige-design-instant-retry）、意外奖励（aige-design-surprise）、与影子赛跑（aige-design-ghost） |
| 路线单调、压力持续或场景缺少互动 | 隐藏近路（aige-design-shortcut）、张弛节奏（aige-design-pacing）、道具解锁世界（aige-design-unlock-world）、系统碰撞（aige-design-systems） |

## 来源

机制选题与顺序参考 [Gogna 原帖](https://x.com/gognaa/status/2137959034422776174)、[LuisMDev 整理的清单](https://github.com/luisMDev/game-mechanics-skill) 和 [长风的笔记](https://xhslink.com/o/1uFKmBinRYF)。山雀版的操作指引、提示词和验收方法独立编写。
