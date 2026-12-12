# 山雀-AI游戏编辑器 WorkBuddy 插件（v0.3.0）

> **现阶段请不要靠这个插件接入 MCP。** WorkBuddy 5.12.3 实测：本地插件能安装和启用，但 stdio 连接器不会进入对话（日志：`skipped plugin mcpServers … because strictMcpConfig is enabled`）。插件里的“山雀编辑器”连接器点“连接”会报“连接器 aige 尚未同步到本机”（本地插件不在市场目录里）。现阶段不要安装本插件；请在引擎目录执行 `node tools/mcp-install.mjs install`，再在连接器管理页的自定义连接器里对 shanque-aige 点“信任”，详见引擎文档 docs/08 第 1.1 节。

让 WorkBuddy 通过 MCP 驱动本机的山雀编辑器（AIGE）：新建项目、摆放和编辑 3D 场景、撤销 AI 的操作、在编辑器视口里运行并截图。

## 前提

- 本机已安装 AIGE，并且命令行 `aige` 可用（终端里执行 `aige version` 能输出版本号）。
  - 开发期：在 engine 目录执行 `pnpm install && pnpm build && node tools/dev-link.mjs`，会在 `~/.local/bin` 写入 `aige` 启动脚本（这个目录不在 PATH 里时用 `--bin` 指到已在 PATH 的目录）。
  - 正式版：由 M4 的安装器注册。
- Node.js ≥ 22。

## 组件

| 组件 | 说明 |
|---|---|
| 连接器 `aige`（stdio：`aige mcp`） | 本地进程，不需要授权。工具（19 个）：project_create / project_open / project_status / project_resolve_conflict / scene_query / scene_edit / editor_undo / editor_view / run_start / run_stop / run_observe / asset_search / asset_import / asset_info / asset_update_meta / asset_manage / material_create / material_edit / sdk_docs |

Skills（aige-guide 等）暂时仍由 `engine/tools/skills/aige-skills.mjs install` 单独安装，打包进插件放到 M2（见 docs/13）。

## 默认项目目录

`~/AIGE/projects`。可以用环境变量 `AIGE_PROJECTS_ROOT` 修改，或在 project_create 里传 `dir`。