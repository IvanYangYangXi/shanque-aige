# 2D 平台跳跃

由山雀-AI游戏编辑器（AIGE）的 `platformer-2d` 模板创建：一个可以玩通的 2D 平台跳跃关卡（白盒像素风）。角色跑跳、单向木板平台、16 枚金币、巡逻的史莱姆（踩头消灭）、尖刺、终点旗和 HUD。

- 项目是 2D 的（project.json `"dimension": "2d"`、`pixelsPerUnit: 16`）：XY 平面，+Y 向上；编辑器打开时视口是正交 2D 视图
- 场景：`scenes/main.scene.json`（关卡是 Level 实体的 Tilemap，用 MCP 的 `tilemap_edit` 或编辑器的 Tilemap 笔刷修改）
- 图块集：`assets/tilesets/tiles.tileset.json`（每格的碰撞：solid / oneway / none，标签 ground / platform / hazard / deco）
- 精灵图：`assets/sprites/*.png`；资产都由引擎仓库的 `templates/platformer-2d.gen.mjs` 程序生成
- 玩法脚本：`scripts/game.ts`（2D API 见 MCP 的 `sdk_docs(topic="2d")`），Bot：`scripts/bot.ts`（`sim_run(bot={ name: "runner" })`）
- 手感参数：`tables/tuning`（跑速、加速度、起跳速度、土狼时间、跳跃缓冲……，改表即时生效）
- HUD：`ui/hud.ui.json`（金币、用时、失误、结算面板）
- 操作：← → / A D 移动，空格跳跃（按住跳得更高），↓ + 空格从木板落下，R 回到起点
