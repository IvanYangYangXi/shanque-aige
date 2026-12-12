# 类哈迪斯肉鸽模板（roguelike-hades）

俯视角动作肉鸽：Hub 整备 → 地牢房间链（或从野外区域的入口进入）→ 战斗清房 → 三选一奖励 → Boss → 带着局外成长回到 Hub。

| 内容 | 位置 |
|---|---|
| 玩法模块 | project.json 的 modules（引擎自带的 @aige/mod-*，源码在引擎的 modules/ 目录） |
| 场景 | scenes/hub（Hub）、scenes/dungeon（8 个房间实例）、scenes/wilds（256m 野外，2 个地牢入口） |
| 房间预制体 | prefabs/rooms/*.prefab.json（战斗 5、奖励 1、商店 1、Boss 1） |
| 配表 | tables/：characters、abilities、status_effects、enemies、encounters、rooms、biomes、rewards、meta_upgrades |
| 操作 | WASD 移动；左键 / J 攻击；右键 / K 特殊；Q 施法；Space 冲刺；E 交互；1 / 2 / 3 选奖励 |

改数值直接改 tables/（或用 table_write），运行中立即生效；加敌人、技能就是在表里加一行。
