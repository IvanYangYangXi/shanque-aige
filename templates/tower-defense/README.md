# 塔防模板（tower-defense）

一张地图、4 种塔、6 种敌人（含 Boss）、10 波。敌人沿路径走向终点，漏过去扣生命；生命归零失败，打完 10 波胜利。

| 内容 | 位置 |
|---|---|
| 玩法模块 | project.json 的 modules：新增 mod-build（放置网格、建造、网格寻路）、mod-economy（金币）、mod-turret（索敌、开火）；复用 mod-combat、mod-status、mod-character、mod-ai、mod-encounter、mod-bot |
| 场景 | scenes/main：Map（BuildGrid，20×12 格，每格 2 米）、Game（钱包和波次状态）、Builder（建造光标）、Spawn、Base |
| 配表 | tables/：turrets、upgrades、enemies、waves、economy、status_effects |
| 脚本 | scripts/game.ts（开局、波次、漏怪、胜负、HUD）、scripts/bot.ts（塔防 Bot，sim_run 用 bot.name = "td"） |
| 操作 | 鼠标：指着格子移动光标，左键在空格上建造选中的塔（点下方建造栏或按 1～4 选择）、在塔上升级；键盘：WASD 移动建造光标；1～4 建造（箭塔 / 炮塔 / 冰塔 / 弩车）；U 升级；X 出售；N 或空格 提前开始下一波 |

改数值直接改 tables/（或用 table_write），运行中立即生效；加敌人就是在 enemies 表里加一行，再在 waves 里引用。

编辑器里：选中 Map 能看到网格（绿 = 可建造、土黄 = 路径、灰 = 障碍）和敌人路线；工具栏“扩展 ▾ → 刷格子”点格子改类型；选中塔显示射程。
