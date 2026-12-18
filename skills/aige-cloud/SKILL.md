---
name: aige-cloud
description: 山雀云（Shanque Cloud）接入 CloudBase PostgreSQL 或 Supabase、按当前 Agent 平台查找或配置 MCP、OAuth 或本机环境变量授权、打开 Windows 连接助手、迁移数据库、部署边缘函数、验证邮箱登录与跨游戏存档。用于山雀游戏的云服务配置和排障；本机单机玩法不需要 Supabase。
metadata:
  agent_created: "true"
---

# 山雀云

若目标是将网页游戏发布至腾讯云开发 CloudBase 静态网站托管，按 aige-share 第 3 节执行。更换静态站点时保留现有 Supabase 用户和存档，核对新域名的邮箱回调与跨域配置。只有明确要求迁移后端时才规划数据迁移。

## 国内工坊使用独立 CloudBase 后端

1. 区分网站托管、玩家身份、数据库和管理员授权。先读站点 setup.js 和各游戏 game.json，再核对线上主机。仅迁移静态文件时延续原后端。明确要求独立运营时按精确主机名选择适配器，不跨站复用会话、不迁移原存档。不要仅凭域名判断已隔离。相同 CloudBase 环境和来源的应用可能共用身份，给游戏数据独立命名空间。
2. [腾讯云官方 Codex 指南](https://docs.cloudbase.net/ai/cloudbase-ai-toolkit/ide-setup/codex)。先查当前会话 CloudBase 工具。Codex App 插件市场来源 TencentCloudBase/CloudBase-MCP，分支 main，安装 CloudBase。Windows Codex CLI 可运行仓库 tools/cloudbase/Connect-CloudBase-Codex.cmd。ChatGPT 工作模式的插件目录与 Codex App 分开。核验工具可用、登录状态、目标环境 ID 和托管目录后再写入。没有 MCP 时用已授权的控制台或 CLI。不索要密钥，不把管理员凭证写进网页。
3. 已有 PostgreSQL 实例可用 app.rdb().rpc。检查实际 auth.uid()、anon、authenticated 与表权限。平台通用告警与实例不符时先查 pg_roles 和 to_regprocedure，禁止盲目忽略。首次安装参考 packages/shanque-cloud/cloudbase/001-workshop.sql，按游戏配置修改 game ID 和榜单白名单。已部署实例用新迁移，不重复建表。函数固定 search_path，使用 auth.uid() 对照当前账号，禁止匿名执行与客户端直读表，限制存档大小。公开榜单只返回显示名与成绩，不返回账号邮箱。客户端分数只适用于休闲展示。
4. 在回滚事务里测试两个身份和两个游戏、存取、旧 revision 拒写、重复签到和排行榜，检查回滚后没有测试行，再部署。回读匿名调用权限、直接读表权限与已登录执行权限。共享实例不得改动其他产品的表或默认角色。
5. 开启对应邮箱登录方式，核对安全域名、验证码和密码恢复。工坊和游戏同源，先等待 current()，按稳定用户 ID 绑定 servicesFor(id)。用户名与登录账号分离，游戏昵称留空继承。游客保留本机档，不自动覆盖云档。getSession 的空会话或已确认的 credentials not found 可按访客处理，其他异常保留错误提示。401 重新认证，409 重新载入，413 不要重试原数据。验收按 aige-share 的双站流程。

## Supabase 站点

先辨认两个独立连接：山雀 MCP 管理项目，Supabase 官方 MCP 管理云资源。游戏运行时访问山雀云 HTTP 服务。Agent 登录 Supabase 和玩家登录游戏是两件事。

## 先沿用用户选择

- 日常管理可选**本机环境变量**，也可选**当前 Agent 的 MCP / 浏览器 OAuth**。用户已选就沿用，不主动换方式或反复弹授权。尚未决定且需要配置时，说明两者差别，让用户在窗口选择。只看公开健康状态用 verify 即可。
- Windows 请求弹窗：当前已绑定工程用 `cloud_supabase_setup()`，多游戏或无山雀 MCP 用 `aige cloud setup <目录...>`。自动识别项目，缺失才补 ref（CLI --ref）；需要线上管理再补 origin（--origin），可传 returnUrl（--return-url）和 readOnly（--read-only）。保持后台运行，窗口打开不代表已连接。管理入口在「更多选项 → 管理线上服务」。
- 环境方式：个人访问令牌由用户在系统里配置为 SUPABASE_ACCESS_TOKEN。用 `aige cloud authorize <目录...> --ref <编号> --origin <来源> --env --read-only` 核对；有部署授权时去掉 --read-only，继续按第 2 节核对范围。当前进程未继承新变量时用窗口的「只读检查」或重启宿主。不要输出、索取或把凭据写到项目、命令行参数和 MCP 参数。环境模式失败时报告原因，保留用户选择。
- AIGE_DATABASE_URL 只给自托管 Node 使用。让用户在窗口输入数据库密码，点「连接并保存」。已有同项目配置可沿用。网络无法直连时自动查找 Session pooler；仅在缺地址时，引导用户从 Supabase → Connect → Direct → Session pooler 复制 Host，回窗口点「粘贴地址」。不要猜区域或让用户在聊天发连接串。它不授权部署 Edge、修改邮件模板或迁移身份。线上游戏已经使用 Supabase Auth 时，保持该身份源。

## 1. 选择 OAuth 时，在当前平台找工具

- 先读当前会话的工具列表和客户端标识；有延迟工具发现时，分别查 shanque-aige、project_status、cloud_settings、cloud_supabase 和 supabase、get_project_url、list_migrations、list_edge_functions。按实际命名空间与 schema 调用。安装了 CLI、技能或另一个客户端的连接器，不代表当前 Agent 已连接。
- 从宿主明确名称或 MCP 客户端标识识别平台，不要根据模型名、系统、目录或曾用平台推测。优先当前会话的真实结果，连接器可能另取了别名。多个匹配时使用已绑定目标项目的那个，身份或项目不明时只做只读核对。
- 用 `cloud_supabase(action="connect", ref="项目编号")` 得到当前客户端对应的官方地址和指引。平台不符时传 platform；只读请求传 readOnly=true。工具独立于编辑器工程，可在打开项目之前使用。没有山雀 MCP 时可在引擎目录用 `aige cloud connect --ref 项目编号 --platform 平台`。两个都没有时按 [平台指引](references/clients.md) 生成配置。不要因为缺少编辑器连接器而跳过云端只读核对。
- 缺连接时只读 [当前平台对应的安装方法](references/clients.md)。先查平台原生的连接器目录、管理工具或官方说明，优先打开当前平台的安装/授权入口。没有接口时给一份能直接用的配置和下一步。仅当无法确定平台且安装方法取决于它时才问平台。由用户在官方浏览器窗口登录，不索要密码、连接串、个人令牌或 API key。不要修改其他平台的配置。
- 完成 OAuth 后，先刷新工具列表；若宿主不支持热加载，再提示新开会话。调用 get_project_url，核对返回域名精确匹配项目编号对应的 Supabase URL，再读迁移与函数列表。项目限定模式下没有 list_projects 是正常现象。401 在当前平台重连；403 或缺工具检查组织、项目权限、features 和只读模式。项目不匹配停止云端写入，不扩大权限。不从 URL 可访问、粘贴配置或 OAuth 成功推断部署成功。

## 选择 OAuth 但当前平台没有远程连接器时

不必换平台或要求用户提交密钥。若山雀云已安装，优先用编辑器「山雀云 → 连接 Supabase → 更多选项 → 当前平台没有 Supabase 连接器？」或 CLI。只读核对加 --read-only。写操作先用 prepare 生成本次材料，确认用户已指定目标和部署范围；已有授权不重复询问。

```sh
aige cloud authorize <游戏目录...> --ref <项目编号> --origin <游戏站点来源>
```

命令通过官方 MCP SDK 动态注册，默认打开系统浏览器；有侧栏时可加 --no-open，使用本次返回的本机 /start 链接让用户自己完成 Supabase OAuth，保持进程运行。授权后自动核对项目、对比现有函数、应用缺失迁移、部署和验证；只读时只列资源。等待程序的完成结果，不读取授权码。十分钟后未完成时重新发起；不要把临时授权算作当前平台长期安装。没有接入官方 MCP 的普通山雀游戏仍然可用本地服务。

## 2. 从授权到上线

1. 仅检查时到此为止。部署时先读取 `cloud_settings` 确认游戏 ID 和功能。已有 ID 不变；每个游戏独立。多游戏传完整 games 数组（每项 gameId、features）；origins 只填实际游戏站点的协议、域名和端口，不带路径。如多个游戏的来源不同，分别生成迁移。无关站点不登记。
2. 先准备可审查的材料：`cloud_supabase(action="migration", ref="项目编号", origins=["https://play.example.com"])` 生成 SQL；`cloud_supabase(action="function", ref="项目编号")` 生成函数参数。这些工具不修改云端。多游戏或仅有 CLI 时也可执行 `aige cloud prepare 游戏目录1 游戏目录2 --ref 项目编号 --origin https://play.example.com --out 构建目录外的路径`。不能联网时仍可生成并验证本地材料。
3. 按用户授权和实际 Supabase 工具 schema，通过 apply_migration 应用缺失的迁移；先按 name 核对已应用记录。已有同名 shanque-cloud 函数先用 get_edge_function 比对，不能误覆盖另一个应用。deploy_edge_function 使用生成的入口及全部文件；此适配器的公开注册、登录、预检和健康接口不要求平台 JWT，由函数内部验证山雀会话。若目标平台不支持所需参数，明确说明阻塞点。超时后先查询远端状态，勿重复提交。
4. `cloud_supabase(action="verify", ref="项目编号", origins=["https://play.example.com"])` 或 `aige cloud verify` 校验目标和来源；全部 healthy 后才将返回的 endpoint 写到当前项目的 remote 服务地址（`cloud_settings` 的 project 字段），启用 emailOnly、guests 和 saves，保留其他功能设置。重新构建，按授权发布。游戏脚本不要连接 MCP 地址。未验证时保持原服务。
5. Supabase 版牧场和游戏工坊使用邮件链接。先部署同源确认页，再到 Supabase Authentication 开启邮箱注册及 Confirm email，Confirm sign up 模板保留 `{{ .ConfirmationURL }}`。URL Configuration 的 Site URL 应为线上可访问的默认落点，Redirect URLs 添加完整确认页地址（含路径与末尾斜杠）。保留其他应用的条目，共用项目先核对默认落点。注册和重发传同一 confirmPath。参考 [山雀云配置](https://github.com/IvanYangYangXi/shanque-aige/blob/main/packages/shanque-cloud/README.md#邮箱确认与重发)。
6. 内置发信只供团队测试，公开注册前配置自定义 SMTP 和发信额度。健康检查不验证投递。用获准的待确认测试邮箱，从「未收到确认邮件？」进入，倒计时结束后重发一次。核对请求、实际收件、最新链接、确认页和密码登录。已确认账号直接登录。429 时等待，勿自动重发；不要记录确认链接中的令牌。
7. 从实际游戏域名验证免登录、退出、刷新续玩、两款游戏共用账号但进度独立。第三方 Cookie 受限时推荐同源代理。分别报告连接、迁移、部署、健康检查、邮件投递与登录，未执行的验收明确列出。
