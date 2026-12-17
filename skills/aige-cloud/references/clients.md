# 按当前 Agent 选择连接方式

以下为浏览器 OAuth 路径。已选择本机环境变量时，按 [山雀云](../SKILL.md) 的环境方式执行，无需再安装连接器。

地址由插件生成。手工配置时将 REF 换成 20 位小写字母数字的 Project Ref：

```text
https://mcp.supabase.com/mcp?project_ref=REF&features=database,functions,development,docs
```

仅检查时追加 &read_only=true。以下 URL 代表完整地址，NAME 代表 supabase-REF。命令中的 URL 用双引号包住，保留 & 参数。合并单个配置项，不覆盖已有 MCP 列表。产品版本不一致时先核对 [Supabase 官方客户端清单](https://supabase.com/docs/guides/getting-started/mcp)。设置中不可用的功能不要声称已安装。

| 当前平台 | 当前会话的发现、安装与授权 |
| --- | --- |
| Light AI | 在本会话已注册及延迟加载的工具里查 Supabase；检查当前版本的连接器/MCP 管理入口。支持远程 HTTP + OAuth 时新增 URL 并连接，不支持时明确说缺少此入口，使用山雀云临时授权，或提供其他宿主方案。不把 ChatGPT 或 Codex 的授权视作 Light AI 授权。 |
| WorkBuddy | 在连接器管理里找 Supabase，检查自定义连接器是否已信任、启用；支持远程 HTTP OAuth 时添加 URL 并完成授权。引擎自带 mcp-install.mjs 只安装山雀，不安装 Supabase。 |
| CodeBuddy | 先查当前 IDE 或 CLI 的 MCP 列表及帮助；在该客户端的 MCP 设置中添加远程 HTTP 地址并授权，不写 WorkBuddy 配置。 |
| Codex CLI | codex mcp list；缺少时 codex mcp add NAME --url "URL"，随后 codex mcp login NAME。 |
| Claude Code | claude mcp list；缺少时 claude mcp add --scope project --transport http NAME "URL"，进入 /mcp 启动授权。 |
| Cursor | 项目 .cursor/mcp.json 的 mcpServers 中新增 NAME 对应的 {"url":"URL"}，在 Cursor 的 MCP 设置启用并登录。 |
| VS Code / Copilot | 项目 .vscode/mcp.json 的 servers 中新增 NAME 对应的 {"type":"http","url":"URL"}，执行 MCP: List Servers 后启动并授权。 |
| Gemini CLI | gemini mcp list；gemini mcp add -t http NAME "URL"，在客户端 /mcp auth NAME。 |
| OpenCode | opencode mcp list；用 opencode mcp add 添加 remote 服务，然后 opencode mcp auth NAME。 |
| ChatGPT | 在 ChatGPT 应用目录查看 Supabase；预置应用可能不提供项目限定或部署能力。只使用实际可见工具，不能从另一客户端代为安装。 |
| 其他 | 先查询当前客户端的 MCP 列表和帮助，找 Streamable HTTP + OAuth 支持。若仅支持 stdio，不把 URL 当本地可执行文件。 |

OAuth 应由客户端发起，不能靠浏览器访问 MCP URL 完成。Supabase Agent Skills 仅补充知识，不会创建 MCP 连接。若已具备目标工具且验证成功，不必重复安装。
