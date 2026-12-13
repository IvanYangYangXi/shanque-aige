# 塔防项目

塔防的核心闭环：改 turrets / enemies / waves / economy 表（`table_write`）→ `run_start` → `run_input`（`{ "do": "press", "action": "place", "pointer": [x, 0, z] }` 点地面建造，或 move 光标 + build1～4，nextWave 提前开波）→ `run_eval`（`get('Game','Wallet').gold`、`get('Base','Health').current`、`get('Game','TdGame')`）→ `sim_run`（bot.name = "td"）看胜率和 td.final_wave 分布。加敌人 = enemies 加一行再在 waves 某一波的 groups 里引用；加塔 = turrets 加一行 + Builder.slots 加 id。

默认只启用 tables 专项检查。用实际波次与经济目标验收，例如选取固定种子记录最终波次、剩余生命和金币。仅在确实用到导航网格时增加 navigation。
