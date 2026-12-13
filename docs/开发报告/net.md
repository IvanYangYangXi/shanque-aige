# net 车道报告（多人联机，2026-12-13）

分支 `wp-net`，最后 commit `a8b5c13`，合并进 main 为 `a607333`。对应文档：[15-多人联机](../15-多人联机.md)、02、07 第 16 节。

## 完成项

- 新增包 `packages/net-server`（只 Node）：Lobby（房间码、人数上限、房主、30 秒重连、空房间回收）、Match（用无头运行时按固定步跑 World + 脚本）、Server（一个端口同时提供静态文件、WebSocket、SSE + POST 降级）。
- `packages/core/src/net/`：NetSettings / 上下文、快照编解码（增量 + 压缩 + 兴趣范围）、插值、预测与校正。
- SDK `net.ts` + `sdk/types`：`net.isServer/isClient/isOffline/authority`、`net.players`、joins/leaves、`input.of(playerId)`、实体归属、`net.send` / RPC、事件 `aige.net.join/leave/message`；`Replicated` 组件标记同步字段。单机时同一份脚本照常跑。
- 构建：`project_build(multiplayer=true)` / `aige build web --multiplayer` 输出 `build/web/server.mjs` + `package.json`（`node server.mjs`，端口读 PORT）；`aige serve --multiplayer`；编辑器「联机测试（2 客户端）」，`run_start(players)`、`run_input(client)`、`run_eval(client)`；`project_share(target="web-multiplayer")` 由 share 车道接上。
- 模板 / 示例：platformer-2d 2～4 人合作收集、blank-3d 默认联机角色、`examples/multiplayer-arena` 四人抢金币。

## 测试数字

- 分支内 `pnpm check`：42 个测试文件 263 项；合并后主线 298 项。
- `tools/e2e-net.mjs` 37 项（主线复测通过）：竞技场 4 人互相看到移动、金币计数一致、第 5 人被拒、掉线 30 秒内重连；2D 平台两页面金币一致（全队 4、场上剩 12）、预测位置差 0.024 米；blank-3d B 看到 A 前进 5.42 米；+300 ms（实测 RTT 305 ms）校正 34 次、瞬移 0 次、最大偏差 0.594 米；WebSocket 关闭后降级通道仍可玩。
- 分支内回归 e2e-scripts / e2e-sim / e2e-product / e2e-2d 全过。

## 合并冲突

`packages/core/src/{game,index,scene}.ts`、`packages/player/src/main.ts`、`packages/sdk/types/index.d.ts`、两个模板 project.json、`packages/runtime/src/two-d/physics2d.ts`、`templates/platformer-2d/scripts/game.ts`、`packages/editor-core/src/product/web-build.ts`：mobile / 2d2 与 net 各自追加内容，按两边保留；platformer 金币系统合并成「碰撞事件 + `net.authority` + 多玩家归属」；physics2d 保留 `groundN`（斜坡）并加上角色碰撞分组。

## 未完成 / 已知问题

- 车道在收尾阶段因全局 Token 额度耗尽中断，报告和 docs/15 由总控补写。
- 托管环境是否放行 WebSocket 未真实发布验证，已做 HTTP 降级。
- 预测是简单版平滑校正，没有完整回滚重放；高延迟快速变向有短时偏差。
- 快照兴趣范围只按距离，没有遮挡 / 优先级；没有反作弊，房间码即凭证。
- 类哈迪斯 / 塔防模板未联机化。
- `multiplayer-arena` 示例里的 `COLORS` 模块级数组曾触发脚本 lint 警告，合并后改为函数（`playerColor`）消除。
