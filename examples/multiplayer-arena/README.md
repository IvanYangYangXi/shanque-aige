# 联机竞技场（示例）

山雀（AIGE）联机示例（docs/15）：俯视角 3D 小竞技场，2～4 人各控制一个胶囊角色，抢场上的金币，冲刺（空格）可以把别人撞开。

- 同一份脚本单机和联机都能跑：编辑器里“运行”是单机（一个本地玩家）；`aige build web --multiplayer`（或 project.json 的 multiplayer.enabled）输出 `build/web/server.mjs`，`node server.mjs` 后多个浏览器打开同一个邀请链接（`?join=对局码`）一起玩。
- 服务器权威：金币生成、拾取、计分、碰撞推开都只在服务器（`net.authority`）上算；客户端只预测自己的移动（`net.controls`）。
- 脚本：`scripts/arena.ts`。不依赖网络下载，没有外部资产。
