# 山雀 · WorkBuddy 适配器

山雀通过标准 stdio MCP 向 Agent 提供工具。通用接入方式、配置片段和 Skills 安装见 [Agent 接入与创作流程](../../docs/08-Agent接入与创作流程.md)。

本目录仅保留 WorkBuddy 插件市场所需的清单、图标和运行配置。WorkBuddy 5.12.3 的本地市场插件可能无法同步连接器，可在引擎目录用以下命令配置自定义连接器，再在宿主中信任 shanque-aige 并重新加载。

```sh
node tools/mcp-install.mjs install --platform workbuddy --hub --no-protocol
node tools/mcp-install.mjs status --platform workbuddy
```

不要同时启用两份连接器。新建项目时传入会话工作空间的绝对路径作为 dir。Skills 的唯一源码位于引擎 skills/ 目录。
