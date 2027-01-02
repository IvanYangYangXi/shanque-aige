# 08 Agent 接入与创作流程

## 让用户看到游戏的制作过程

**制作游戏时，Agent 应主动打开山雀编辑器。** 用户可以边看边提出调整，也可以在完成后直接接手试玩。

- **开始时**，核对工程路径和目标场景。新建或接手工程后，尽早在用户可见的预览区或浏览器打开 `project_create` / `project_open` 返回的 `url`。复用同一工程的已有页面，保护未保存的修改。
- **制作中**，让视口展示正在搭建的场景。完成首个可玩环节时，用 `run_start(mode="viewport")` 演示。用户切到别处工作时不要反复抢焦点或新开标签。
- **交付前**，用 `project_status` 核对工程、`activeScene.path` 和 `editorPages[].visible`，检查视口里的实际成果。此前只做了无头测试时，此时也要打开编辑器。保留窗口并说明从哪里开始试玩。Hub、后台进程、截图或发布链接都无法替代用户可操作的工程页面。

尊重用户明确提出的无头运行或不打开窗口的要求。宿主无法显示页面时，提供可用的本机打开方式，说明哪些画面尚未验证。

## 1. 通用接入

山雀通过本机 stdio MCP 服务提供引擎工具与技能，无需另外安装 SKILL.md。对话、模型、授权、预览和部署由宿主选择。仅支持远程 HTTP 的平台仍需要本地桥接。

### 1.1 配置与验证

在引擎目录先用 Node.js 24+、pnpm 12 执行 `pnpm install --frozen-lockfile`、`pnpm build`。配置名建议用 `shanque-aige`。将下面命令生成的**片段**合并进宿主配置，保留其余服务。命令默认只打印。

| 宿主配置 | 命令 |
|---|---|
| 通用 JSON（mcpServers，例如 Cursor） | `node tools/mcp-install.mjs print --hub` |
| TOML（mcp_servers） | `node tools/mcp-install.mjs print --hub --format toml` |
| VS Code（servers） | `node tools/mcp-install.mjs print --hub --format vscode` |
| OpenCode（mcp） | `node tools/mcp-install.mjs print --hub --format opencode` |
| 图形化表单 | 选择 stdio，命令填输出中的 command，按顺序逐项添加 args 和 env。已全局安装时也可执行 `aige mcp`。 |

- `--hub` 共享引擎根目录启动器的登记表和 7274 端口（可用 SHANQUE_HUB_PORT 覆盖）。不带该参数使用默认用户目录和 7210。多引擎工程要使用同一份登记表。
- 使用 mcpServers 的标准 JSON 可以用 `node tools/mcp-install.mjs install --hub --config "<文件路径>"` 合并，原文件备份为同目录的 `.bak-aige` 后缀文件。把 install 换成 status 可启动真实进程并列出工具；换成 uninstall 仅移除此引擎的条目。不要用它写 JSONC、其他 JSON 结构或 TOML。
- 内置适配器可将 `--config ...` 换成 `--platform cursor` 或 `--platform workbuddy`。后者在 Windows 默认注册 aige://（可加 --no-protocol），使用自定义连接器入口授权。历史插件目录见 [专用适配说明](../plugin-workbuddy/aige/README.md)。
- 在宿主内按提示授权、刷新工具或重开会话，确认有 `project_status`。没有内置预览时用浏览器打开 `project_open` 返回的本机 URL。新建工程传当前会话工作空间的绝对路径作为 dir；没有工作空间时先询问。
- 刷新后检查 `skill_list`、`skill_search` 和 `skill_read`。连接器仍指向旧构建时，更新连接器指向并重新启动。开发者可运行 `node tools/mcp-call.mjs skill_list '{}'` 自测。
- 描述目标或从「帮助 → AI 技能库」复制提示词。没选工程时可做通用策划。具体项目先用 `project_status` 或 `project_open` 确定目标，再按 `agentLibrary.recommended` 读取。客户端未采用服务端提示时可直接要求它调用 `skill_search`。
- 已有宿主副本不会自动删除。遇到同名条目时以当前工程的山雀 MCP 为准。仅离线或特殊宿主需要[兼容导出](13-Skills源码与版本校验.md)。

### 1.2 不用终端启动后台：启动器和 aige:// 链接（2026-12-13，launcher 车道）

装好连接器以后，用户**不需要再打开终端**：

| 场景 | 怎么做 |
|---|---|
| 编辑器页面显示“后台已停止” | 点遮罩里的“启动后台”，页面自动重连 |
| 编辑器地址打不开（“无法连接”，例如第二天打开预览面板里的旧标签） | 打开启动器 `http://127.0.0.1:7210/`（project_open 返回的 `launcherUrl`），在最近项目里点“启动并打开编辑器” |
| 想关掉后台 | 启动器里点“停止后台”（或编辑器“帮助 → 重启后台”重启） |
| 启动器也打不开 | 启动器由 Agent 里的山雀连接器托管：在 Agent 对话里说“打开山雀项目 xxx”即可；或点 `aige://open?project=<目录>` 链接（安装时注册）；桌面版运行时也托管启动器 |

- 启动器只监听本机，只接受本机页面调用（校验 Host、Origin 和 token），设计见 02 第 2.1 节；编辑器侧见 05 第 12 节。
- aige:// 链接：WorkBuddy 适配器在 Windows 默认执行 `aige protocol install`，只写当前用户的 `HKCU\Software\Classes\aige`（不需要管理员），命令是 `"<node>" "<引擎>/packages/cli/dist/aige.mjs" open --url "%1"`；桌面版安装器注册 `"AIGE.exe" "%1"`（`/NOPROTOCOL` 跳过），卸载时删除。手动管理：`aige protocol install | uninstall | status`。
- 也可独立使用命令行：`aige launcher --open` 运行启动器并打开页面，`aige open <目录> --browser` 直接打开编辑器。

### 1.3 项目目录里的「打开山雀编辑器」快捷方式（2026-12-13 傍晚）

**新建项目**（`project_create` 或 `aige new`）时在项目根目录生成一个可直接双击的快捷方式，等价于在终端执行 `aige open <项目目录> --browser`：启动（或复用）这个项目自己的 Core，再用默认浏览器打开编辑器地址。它和启动器、aige:// 链接是三条并列的入口，**不依赖注册表或 `aige://` 协议**，本机安全策略禁止 `reg.exe` 时也能用。

| 平台 | 文件 | 目标 |
|---|---|---|
| Windows | `打开山雀编辑器.lnk` | 安装版 `resources/bin/aige.cmd`（自带 `ELECTRON_RUN_AS_NODE=1`）或开发版当前 `node.exe` + `packages/cli/dist/aige.mjs`；参数是 `open --browser "<项目目录>"` |
| macOS | `打开山雀编辑器.command` | 可执行脚本（`chmod 755`），同样调用 `aige.mjs open --browser` |
| Linux | `打开山雀编辑器.sh` | 同上 |

- `.lnk` 用 `WScript.Shell` COM 生成（`-EncodedCommand` 传 UTF-16LE 脚本，中文路径和嵌套引号不会出错），工作目录设为项目目录，图标取运行时 exe（`AIGE.exe,0` 或 `node.exe,0`），描述写明用途。
- `project_create` 返回值多一个 `shortcut` 字段（失败为 `null`），hints 提示可以双击；`aige new` 在输出里打印「快捷方式：…」。
- **打开已有项目也补建**：`project_open` 调 `ensureProjectShortcut()`（已有则直接返回路径，不重复生成），搬移过的项目 / 功能上线前建的项目不会再缺快捷方式；返回值同样带 `shortcut`，工具的 `readOnlyHint` 相应改为 `false`。
- 快捷方式里含本机绝对路径，模板的 `gitignore.txt` 已把三个文件名写进项目 `.gitignore`，不进 Git。
- 回归：`packages/editor-core/test/shortcut.test.ts`（命令与文件）、`tools/e2e-shortcut.mjs`（真实 MCP 创建、读回 .lnk 属性、按 .lnk 命令启动后台、`aige new` 同样生成）。

## 2. 端到端链路

```
用户安装 AIGE 桌面端（注册 aige 命令行）→ 按第 1.1 节接入 stdio MCP 并启用
→ 用户说“我想做一个类似哈迪斯的游戏”
→ aige-guide 技能 → project_create(template=roguelike-hades，dir=当前会话工作空间) → 返回编辑器 URL
→ Agent 打开用户可见的山雀编辑器，展示正在制作的场景
→ 按阶段推进，用 project_status 核对进度，在视口演示可玩环节
→ 交付前核对最新场景，留着编辑器供用户试玩
```

## 3. 七阶段创作流程

| 阶段 | 产出 | 自动检查项（举例） | 进入下一阶段的条件 |
|---|---|---|---|
| 1 立项 concept | `design/concept.md`：类型、视角、核心循环、目标体验、范围 | 文档的必要章节齐全 | 用户确认概念 |
| 2 核心玩法 core-gameplay | 可以玩的白盒：操控、1 种敌人、2 个技能 | 运行时 0 报错；Bot 能在 120 秒内清完一个房间 | 检查全部通过，并且用户试玩确认 |
| 3 配表 data | 角色、敌人、技能、奖励等配表 | project_validate 0 错误；没有悬空引用 | 校验通过 |
| 4 关卡白盒 level | 房间和野外的白盒、导航网格、关卡流程 | 导航覆盖率 ≥ 95%；出生点能走到出口；房间链能生成 | 检查全部通过 |
| 5 美术资源 art | 替换占位资源 | 占位资源替换率 ≥ 80%；资产没有 fail | 检查通过 |
| 6 打磨 polish | 特效、音效、UI、数值平衡、性能分档 | sim_run 跑 100 局，死亡率落在目标区间；perf_profile 在 T0～T3 都达到预算 | 检查通过 |
| 7 发布 ship | Web 构建、可分享的链接 | 构建 0 错误；包体 ≤ 预算 | 发布成功 |

- 阶段状态保存在项目的 `design/workflow.json` 里，所以换会话、换 agent 都不会丢失进度。
- 检查项定义是数据文件 `packages/editor-core/src/workflow-stages.json`（每项有 id、label、kind）；kind=manual 是人工确认，其余由检查器自动判断。检查器按 kind 注册（`registerWorkflowCheck`），导航、模拟、性能、构建等模块做好后注册同名检查器即可接入。
- 已实现的自动检查（2026-12-13，main）：doc-sections（文档必要章节）、file-exists、tables-exist、validate-errors-zero（project_validate 0 错误）、no-dangling-refs、run-no-errors（最近一次运行 0 报错）、scripts-no-errors（脚本构建 0 错误）、navmesh-coverage（大场景导航覆盖率，普通场景没有覆盖率统计时为 unavailable）、placeholder-ratio（模型实体 / 可见实体）、assets-no-fail、build-ok（最近一次 project_build 成功）、bundle-size（`settings/build.json` 的 maxSizeMB，默认 64MB）。还没有检查器的项（sim-clear、nav-reachable、sim-balance、perf-budget；sim、hades 分支也没有注册）状态为 unavailable，由 agent 按 aige-guide 的 `references/stages.md` 做替代验证（sim_run、perf_profile、run_input）后，问用户并用 workflow_update(action=confirm) 标记。
- 检查项状态：pass / fail / unavailable / pending（manual=true 的人工项未确认）。
- 推进（advance）要求当前阶段全部检查为 pass；带 force=true 和原因可以强制推进。project_status 返回 workflow.checks 和“当前阶段还缺：…”的提示。
- 允许跳过某个阶段或回退（通过 workflow_update），但要记录原因。
- 自动检查项由引擎执行；需要人工确认的项由 agent 询问用户后再标记。

## 4. 常用技能举例

完整清单由 `skill_list` 返回，含工程启用的内置插件指引。玩法诊断用 aige-playability，可按需读取 20 个设计机制。模型、场景和地编分别用 aige-assets、aige-levelkit、aige-terrain。

| 技能 | 用途 | 主要工具 |
|---|---|---|
| aige-guide | 总入口：连接器安装引导（mcp-install）、文件和工具分工、错误码（11 个）、七个阶段和 workflow_update、模板表（blank-3d、roguelike-hades、tower-defense、platformer-2d）、无人值守时的确认例外（用户明确说不用确认时自己补全立项、替代验证后 confirm，最终回复列出替用户确认的项；破坏性操作和发布仍要确认）、验证类工具（sim_run、perf_profile、editor_command）、项目放当前会话工作空间、设备预览和触屏、编辑器卡顿/后台断线处理、2D 与联机项目说明、“还没有提供”一节（0.7.0 起没有登记项）；细则放在 `references/stages.md`（每阶段步骤和完成标准，按 workflow-stages.json 的检查项 id 列出） | project_*、scene_manage、workflow_update、table_*、project_validate、project_build、report_export、job_status |
| aige-assets | 生成和入库、导入预设和前缀、规范检查 code 表、KTX2 / 优化 glb 产物、asset_manage 全部动作（含 .aigepack） | asset_*、editor_view |
| aige-scripting | lint 规则表、SDK 全部 API（含 input.pointer / pointerRay / pointerGround、tables、navigation、audio / ui / save / physics / scene / animation / camera / perf、metrics / defineBot、net / physics2d / camera2d / tilemap / sprites）、玩法模块 modules、编辑器扩展、热重载规则 | sdk_docs、script_check、scene_edit、run_start |
| aige-debug-loop | run_start(mode) → run_observe(scriptErrors) → run_input（含 pointer 指向世界坐标）→ run_eval → 修复的闭环（最多 3 轮）、run_control 暂停单步、sim_run + job_status、设备预览和联机测试客户端 | run_*、sim_run、job_status |
| aige-render-perf | 材质（含 tiers 覆盖）、天光、档位验证（perf_profile）、超标处理顺序；`references/tiers.md` 和 `runtime/src/perf.ts`、`core/src/asset.ts` 的实现逐项一致 | material_*、asset_update_meta、run_control、perf_profile、foliage_scatter、world_manage |
| aige-materials | 材质创建、编辑、贴图与渲染检查 | material_create、material_edit、asset_info |
| aige-share | 分享给好友的完整流程：五个 target 的产物和门槛、发布要用户当轮同意、拿到 publicUrl 后再分享一次、微信小程序业务域名和小红书小工具 CSP 限制、扫码预览和送审 | project_share、job_status、run_observe |

技能里引用的工具名和参数由 `tools/check-skills-tools.mjs` 对照真实 MCP 检查（docs/13 第 9 节，已接进 pnpm check）。

七个阶段**不拆成七个技能**，而是放在 aige-guide 的 references 里，避免技能太多导致触发不准。所有技能的 description 都写明了“不适用于 Unreal/UE”，以免在其他引擎的工作中被误触发。

## 5. 技能的写法

- 每个阶段技能都包含：目标、开始前读取 project_status、具体步骤、要用到的工具、完成标准、常见错误和处理方法。
- 统一要求：做完每一步都要调用 project_status，并按 `hints.next` 继续；遇到 EDITOR_UNAVAILABLE 时，先核对工程并尝试恢复原页面。仍无法打开时，说明原因并给出启动器入口。
- 技能里不能写死具体的游戏内容，游戏相关的知识放在模板自带的 `design/` 文档里。

## 6. 资源生成的协作方式

| 资源 | 生成方式 | 入库方式 |
|---|---|---|
| 2D 图片（UI、图标、贴图、概念图） | Agent 生图 | 保存到 `assets/_inbox/`，或调用 asset_import 并附带 source |
| 3D 模型 | 用户使用的外部生成工具 | 拖进编辑器，或放进 Inbox |
| 音频 | 外部工具 | 同上 |

导入之后，agent 调用 asset_info 查看检查结果；结果为 fail 时，先按建议修复（换预设、压缩），再放进场景。导入预设、规范检查和产物见 06 第 3、4、8 节，agent 侧的流程见 aige-assets 技能。

## 7. MCP 工具一览

当前 stdio 服务的可用工具以实际连接为准。可用 `node tools/e2e-agent.mjs` 验证工具发现。

| 领域 | 工具 | 技能 |
|---|---|---|
| 项目 | project_create、project_open、project_status、project_resolve_conflict、project_validate、project_build、report_export、module_manage | aige-guide |
| 场景 | scene_query、scene_edit、scene_manage、editor_undo、editor_view | aige-guide（各技能都用） |
| 工作流、配表 | workflow_update、table_query、table_write | aige-guide |
| 大场景 | world_manage、terrain_edit、foliage_scatter、navmesh_bake、job_status | aige-guide、aige-render-perf |
| 资产、材质 | asset_search、asset_import、asset_info、asset_update_meta、asset_manage、material_create、material_edit | aige-assets、aige-render-perf |
| 脚本 | sdk_docs、script_check | aige-scripting |
| 运行 | run_start、run_stop、run_observe、run_input、run_eval、run_control | aige-debug-loop |
| 模拟、性能、编辑器命令 | sim_run、perf_profile、editor_command | aige-debug-loop、aige-render-perf、aige-scripting |
| 游戏界面 | ui_query、ui_edit | aige-guide、aige-scripting |
| 2D 图块 | tilemap_edit | aige-guide、aige-scripting |
| 分享 | project_share | aige-share |

错误码（docs/07 第 2 节）：NOT_FOUND、VALIDATION_FAILED、CONFLICT、BUSY、EDITOR_UNAVAILABLE、CONFIRM_REQUIRED、SCRIPT_ERROR、NOT_RUNNING、EVAL_REJECTED、EVAL_FAILED、INTERNAL。各车道没有新增错误码（sim_run 并发返回 BUSY，editor_command 页面没打开返回 EDITOR_UNAVAILABLE、命令不存在 NOT_FOUND、命令抛错 VALIDATION_FAILED）；aige-guide 第 2 节的错误码表覆盖全部 11 个。

MCP server 的 instructions（`packages/mcp/src/server.ts`）概括了上面的分工：project_status + hints.next 驱动、scene_edit / scene_manage / table_* / asset_* / material_* 的分工、dry_run + confirm、脚本闭环和 run_control、长任务 job_status、project_build。

新增能力不都靠新工具：设备预览是 `editor_view` / `run_start` 的 device / orientation / touch 参数（07 第 15 节），联机是 `project_build(multiplayer)`、`run_start(players)`、`run_input(client)`（[15](15-多人联机.md)），后台启动器是 `launcherUrl` 和编辑器页面按钮（02 第 2.1 节）。
