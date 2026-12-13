# 开发报告：launcher 车道（不用终端就能启动后台）

分支 `wp-launcher`（从 main 303c42f 分出）。用户反馈“编辑器页面增加一个启动后台的按钮，终端启动太麻烦了”。编辑器页面本身由 Core 提供，Core 停了以后重新打开编辑器地址就是“无法连接”，所以按钮不能只放在编辑器里：做了一个独立于 Core 的常驻**启动器**（127.0.0.1:7210），由 MCP 进程 / 桌面版 / `aige launcher` 托管，编辑器断线遮罩和启动器页面都通过它启动后台。

## 完成项

| # | 内容 | 文档 |
|---|---|---|
| 1 | 启动器服务：页面（最近项目、运行状态和上次退出原因、启动并打开编辑器、停止后台、按路径打开项目文件夹，暗色紧凑）；API `/api/ping`、`/api/projects`、`/api/status`、`/api/start`、`/api/stop`、`/api/restart`；只接受含 project.json 的绝对路径；同一项目的操作串行 | 02 第 2.1 节 |
| 2 | 安全：只监听 127.0.0.1；校验 Host（防 DNS 重绑定）；带 Origin 的请求只接受 `http://127.0.0.1|localhost[:端口]`，CORS 只对它们开放；`/api/*` 要带 `~/.aige/launcher.json` 里的 token（编辑器页面经 Core 的 hello 拿到） | 02 第 2.1 节 |
| 3 | 托管：每个 `aige mcp` 启动时独占监听端口，第一个成功的托管，其他每 5 秒重试，托管者退出后接手；`aige launcher [--port] [--open] [--standby]`；桌面版主进程拉起 `aige launcher --standby --parent-pid` | 02 第 2.1 节 |
| 4 | 编辑器断线遮罩“后台已停止”：显示原因（空闲退出 / 被停止 / 收到结束信号 / 意外退出），“启动后台”→ 启动器 `/api/start` → 立即重连；启动器也连不上时改为说明（对话里说“打开山雀项目 xxx”、aige:// 链接、命令行）+ 重试；“打开启动器”链接 | 05 第 12 节 |
| 5 | 工具栏连接状态可点开“后台状态”（pid、端口、已运行、空闲退出设置、页面数、启动器是否在运行），帮助菜单加“后台状态… / 重启后台” | 05 第 12 节 |
| 6 | Core：退出前广播 `core.exit`（原因）并写 `.aige/last-exit.json`；`core.shutdown` 可带 reason；新 RPC `core.info`；hello 返回 `core`、`launcher` | 02、05 |
| 7 | idle-exit：确认有编辑器页面连着时不退出（页面是 WS 客户端，单测覆盖）；空闲退出秒数可配（launcher.json 的 idleExitSec / `AIGE_IDLE_EXIT_SEC`，默认 900）；MCP 守护对“用户主动停止”的 Core 不再自动拉起 | 02 第 2.1 节 |
| 8 | aige:// 链接：`aige protocol install|uninstall|status`（HKCU\Software\Classes\aige，命令 `node aige.mjs open --url "%1"`）；`aige open --url aige://open?project=…` 启动后台并用默认浏览器打开编辑器；`aige open --browser`；mcp-install.mjs install 默认注册（打印说明，`--no-protocol` 跳过），uninstall 删除指向本引擎的注册；桌面版安装器注册 `AIGE.exe "%1"`（`/NOPROTOCOL` 跳过）、卸载删除，桌面版主进程处理 aige:// 参数 | 08 第 1.2 节 |
| 9 | 最近项目：project_create / project_open / aige open / 启动器启动时登记，和桌面版起始页共用 `~/.aige/recent-projects.json`（任务说明写的是 recent.json，为了不出现两份列表改用桌面版已有的文件） | 02 第 2.1 节 |
| 10 | MCP：project_create / project_open 返回 `launcherUrl` 并在 hints 里提示；project_status 返回 `launcherUrl`，没有编辑器页面时 hints 给启动器地址 | 07 第 2.2 节 |
| 11 | 文档：02（进程模型图加启动器、2.1 节）、05 第 12 节、07 第 2.2 节、08 第 1.2 节、README 快速开始、验收清单 2.16；Skills 0.10.0（aige-guide 第 0 节第 5 条：编辑器打不开时先给用户启动器地址，不让用户开终端） | — |

没有新增 MCP 工具（仍是 40 个）；project_create / project_open / project_status 的返回多了 `launcherUrl`。

## 测试结果

| 测试 | 结果 |
|---|---|
| `pnpm check` | 通过：类型检查、分层检查、vitest **38 个文件 242 项全部通过**（其中本车道新增 3 个文件 10 项：launcher.test.ts 6 项、launcher-cli.test.ts 2 项、launcher-core.test.ts 2 项；桌面版 engine.test.ts 加 aigeLinkProject 1 项）、Skills 0.10.0 校验、技能工具引用检查 |
| `node tools/e2e-launcher.mjs`（真实 MCP stdio + Playwright/Edge，临时 AIGE_USER_DIR、端口 7299） | **全部通过（56 项）**：MCP 托管启动器 → project_create 登记最近项目、launcherUrl、project_status 提示 → 编辑器连接 → 启动器停止后台，页面遮罩“后台已停止 / 被停止”，守护 7 秒内没有拉起 → 点“启动后台”重连、端口不变、scene_edit 和 editor_view 正常 → 结束 Core 进程后守护拉起、页面自动重连 → 帮助菜单后台状态（pid、启动器运行中）、重启后台 → 启动器页面列表“运行中”、停止、启动并打开编辑器（跳转并连上，旧页面也重连）→ 两个 MCP 只有一个托管、托管者退出后另一个接手 → 没有守护时结束 Core，遮罩“意外退出”，点“启动后台”经接手的启动器重连 → `--idle-exit 3`：页面连着 5 秒不退出，关页面后退出、原因 idle → 非本机 Origin 403（不拉起 Core）、非本机预检 403、本机预检 204、伪造 Host 403、无 token 401、非项目目录 404 → `aige open --url aige://…` 拉起 Core、非项目目录链接被拒绝 → 测试拉起的 Core 全部结束、启动器随 MCP 退出关闭 |
| e2e-m1 setup / play（回归） | 全部通过（play 7 项，页面 0 报错） |
| e2e-product（回归） | 通过 39 项，全部通过 |
| e2e-projectdir（回归） | 全部通过 |

## 未完成 / 没有实测

| 项 | 原因 | 缺什么 |
|---|---|---|
| 注册表实测（`aige protocol install` 后 `start aige://open?...` 拉起 Core，再卸载恢复） | 本机沙箱把 reg.exe 列入程序黑名单（spawn EPERM），不能运行也不能绕过；e2e 检测到后跳过这一段并打印原因。协议处理命令本身（`aige open --url aige://…`）已实测。测试前查过 `HKCU\Software\Classes\aige` 不存在，本车道没有改动注册表 | 在能运行 reg.exe 的终端里执行 `node tools/e2e-launcher.mjs`（第 13 段会注册 → start 链接 → 卸载并核对和测试前一致）；总控执行 `node tools/mcp-install.mjs install` 时如果 reg.exe 同样被禁止，会打印“注册 aige:// 失败”并继续，不影响连接器和启动器 |
| 桌面版托管启动器、安装器注册 aige:// | 没有重新打安装包实测（代码和单测已加：`aigeLinkProject`） | `node packages/desktop/scripts/pack.mjs` 后跑 e2e-product-desktop，并检查 7210 端口由桌面版托管 |
| WorkBuddy 预览面板里点“启动后台” | 只用 Edge 实测；预览面板是 Electron，按设计走 HTTP fetch，没有依赖自定义协议 | 用户验收时在预览面板里试（验收清单 2.16） |

## 已知问题

- 引擎升级后，旧版本的 `aige mcp`（没有启动器）不托管 7210；新版连接器重启（新开对话）后才有启动器。旧 Core 进程也不会发 `core.exit`，页面按“意外退出”显示。
- 端口 7210 被别的程序占用时启动器起不来（MCP 只打一次日志）：改 `~/.aige/launcher.json` 的 port；编辑器页面会从 Core 拿到新端口。
- 启动器页面“启动并打开编辑器”在同一个标签页跳转（避免弹窗拦截）；想保留启动器页面就从编辑器的“打开启动器”链接再开一个。
- 单测里 Core 的 hello 会调用 `loadLauncherConfig()`，没设 AIGE_USER_DIR 时会在 `~/.aige/` 生成 launcher.json（只有端口、token、空闲退出秒数）；本车道测试后已删除测试生成的文件。

## 共享文件改动（合并注意）

| 文件 | 改动 |
|---|---|
| packages/editor-core/src/server.ts | import 两行；`startedAt`、`exitReason` 字段；`start` 清 last-exit；`stop(reason)` 广播 core.exit、写 last-exit；armIdle 传 'idle'；`core.shutdown` 带 reason；buildMethods 合并 `launcherHandlers`（一行） |
| packages/editor-core/src/index.ts | 导出 launcher-config |
| packages/mcp/src/server.ts | import；托管启动器（几行）；project_create / open 加 launcherUrl 和登记最近项目；project_status 加 launcherUrl 和 hint；守护跳过 stopped |
| packages/mcp/src/core-client.ts | ensureCoreSession；空闲秒数默认读 launcher.json |
| packages/mcp/src/index.ts | 导出 launcher |
| packages/cli/src/main.ts | 帮助文字；open 支持 --url / --browser、登记最近项目；launcher、protocol 命令；core 收到信号时 stop('shutdown') |
| packages/editor-ui/src/App.tsx | 去掉 OfflineBanner，换成 BackendOverlay + BackendStatus；连接状态可点 |
| packages/editor-ui/src/main.tsx | hello 结果交给 backendConnected；core.exit 事件 |
| packages/editor-ui/src/rpc.ts | reconnectNow |
| packages/editor-ui/src/onboarding.tsx | 帮助菜单两项 |
| packages/editor-ui/src/editor.css | 末尾追加遮罩样式（旧的 .offline 样式保留未用） |
| packages/desktop/src/main.ts、engine.ts、build/installer.nsh | 托管启动器、aige:// 参数、安装器注册 |
| tools/mcp-install.mjs | 注册 aige://（--no-protocol） |
| skills/aige-guide/SKILL.md、skills/skills.json | 0.10.0 |
| docs/02、05、07、08、README.md、docs/验收清单.md | 见上 |

新文件：packages/editor-core/src/launcher-config.ts、handlers/launcher.ts，packages/mcp/src/launcher.ts、launcher-page.ts，packages/cli/src/launcher-cli.ts，packages/editor-ui/src/backend.tsx，tools/e2e-launcher.mjs，测试 4 个。

## 给用户的验收步骤

1. 总控合并、`pnpm build`、`node tools/mcp-install.mjs install`（默认注册 aige://），结束旧 Core，新开 WorkBuddy 对话（新版连接器才托管启动器）。
2. 对话里打开一个项目，浏览器打开 `http://127.0.0.1:7210/`：列表里有这个项目，显示“运行中 · pid”。
3. 在启动器里点“停止后台”：编辑器页面立即出现“后台已停止 / 被停止”遮罩；点“启动后台”，几秒内重新连上。
4. 关掉编辑器标签，在启动器里点“启动并打开编辑器”：跳到编辑器并连上。
5. 编辑器“帮助 → 后台状态…”看 pid 和启动器状态；“重启后台”后页面自动重连。
6. 自测：`node tools/e2e-launcher.mjs` 输出“全部通过（56 项）”（能运行 reg.exe 的环境会多出 aige:// 注册的 5 项）。
