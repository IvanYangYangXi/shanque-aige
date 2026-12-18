# 山雀云 · Shanque Cloud

随引擎构建的可选插件。编辑器工具栏「山雀云」或 MCP `cloud_settings` 配置，默认不为普通项目创建服务。示例模板 `farm-3d` 默认开启。使用 Node 24+。

## 运行两个游戏

```sh
aige new sunrise --template farm-3d
aige new moonrise --template farm-3d
aige build web sunrise
aige build web moonrise
aige cloud serve sunrise/build/web moonrise/build/web --port 7390 --data ./player-data
```

打开 http://127.0.0.1:7390/ 选择游戏。在同一浏览器登录一次，就可以在两款游戏之间切换。「我的数据」可查看排行榜、每日签到。关闭服务后指定相同的数据目录重启可续玩。也可以直接运行 `node sunrise/build/web/server.mjs sunrise/build/web moonrise/build/web`（默认 8080，设置 AIGE_DATA_DIR 固定数据目录）。各目录必须是可信的游戏构建产物；同一站点下的游戏共享浏览器来源、账号和登录态。

## 设置

- 引擎级：编辑器「引擎默认服务」保存本机默认根地址到用户目录 shanque-cloud.json。空地址表示随游戏打包 Node 服务。只填写公开根地址，如 https://games.example.com。
- 游戏级：settings/cloud.json。enabled 总开关；mode 可选 inherit（继承）、standalone（强制单独打包）或 remote（endpoint 指定服务）。features 按需开启 guests、saves、leaderboard、stats、rewards、achievements、friends。项目变更后重新试玩、构建并重启部署端。
- CLI：`aige cloud enable 项目目录`、`aige cloud info 项目目录`、`aige cloud disable 项目目录`。远端模式附加 `--endpoint https://games.example.com`。MCP 只改项目，如 `cloud_settings({project:{enabled:true,features:{friends:false}}})`。
- 新建有云配置的模板时产生独立 gameId，已启用的老项目按配置保留。复制已有工程作为新游戏时在面板改 ID；同服拒绝重复 ID。旧 settings/build.json 的 accounts 仍兼容单机服务；启用游戏 ID 后旧存档不会自动搬迁。
- 内置服务端从可信构建注册游戏和开关。账号、公开昵称、头像和双向好友关系共用；存档、榜单、成就、签到、计数按游戏和用户隔离，停用功能也在服务器拒绝。共享账号并不授予跨玩家写入权。

## SDK 快速接入

从 @aige/sdk 导入下面的对象。在系统 init 内确认 web.current() 非空后运行异步逻辑；无头模拟不做网络请求。

```ts
const player = await auth.current() ?? await auth.guest();
const file = await openSave(() => ({ coins: 160 }));
file.data.coins += 42;
file.changed(); // 自动合并和重试；退出前等待 file.flush()，dispose 时 file.dispose()
await leaderboard.submit('wealth', file.data.coins);
const top = await leaderboard.top('wealth', 20);
const mine = await leaderboard.me('wealth');
```

正式账号用 auth.register(name,password) / login / logout；登录名不显示在公开榜单。profile.set('小雀','🐦') 修改共享资料。friends.add(id) 发起请求，对方反向 add 后成为好友；list() 查看状态，remove(id) 移除。stats.track('plays') / get() 记录和读取本人计数，achievements.unlock('first') / list() 记录成就。rewards.checkIn() 按 UTC 日去重，返回 claimed、days、day；具体奖励由游戏定义。自定义服务可用 gameServices(完整 API 前缀)。

榜单保留最高整数分，同分并列，最多显示 100 条。预置榜接收客户端成绩，仅适合休闲排名。若需核验，用 @aige/editor-core 的 serveCloud(dirs,port,host,{validateScore}) 提供服务端规则；函数接收 gameId、userId、board、score，返回 false 拒绝写入。正式竞赛应根据服务端对局记录结算。

## 部署选择

1. 单机或小规模：默认 SQLite，把 AIGE_DATA_DIR 指向站点外可写的持久卷，同一库只跑一个服务实例。可用构建产物的 Dockerfile 部署到支持持久存储的容器平台。
2. Supabase / 自建 PostgreSQL：在**服务端**平台的运行环境中配置 AIGE_DATABASE_URL，使用具备建表权限的 PostgreSQL 连接（Supabase Connect 面板的直接连接或连接池；按平台配置 TLS）。启动时在独立的 shanque schema 建表，不用公开表，也不用把数据库密码、服务角色密钥传给浏览器。使用山雀账号服务，不依赖 Supabase Auth。切换库需要另行迁移。多副本应使用相同的 AIGE_DATA_DIR 路径以保持 Cookie 名称一致。
3. 国内云：CloudBase 云托管可运行同一 Node 容器，建议接外部 PostgreSQL，配置 HOST=0.0.0.0 和平台端口 PORT。这里复用容器与数据库协议，不调用 CloudBase 原生认证 SDK。
4. GitHub Pages：项目 mode=remote 并填 HTTPS 根地址，重新构建后只托管静态产物。在山雀云服务器登记相同构建，附加 --origin 游戏ID=https://用户名.github.io，按游戏逐个登记。浏览器限制跨站 Cookie 时，优先把游戏和 API 放同一站点或反向代理 /api/game/。跨站登录按浏览器站点分区，跨域名不保证免登录。
5. 远端服务接口前缀为 /api/game/{gameId}，示例 GET health、GET me、POST register/login/guest/logout、GET/POST save/{slot}。不要把服务端连接配置放在构建目录。编辑器本地测试使用项目 .aige/game-data，和部署环境分开。

## 本地服务与自建 Node 服务的邮箱格式校验
项目 settings/cloud.json 中设置 `emailOnly: true`，并启用 `features.guests`。编辑器内也可勾选「仅允许邮箱注册和登录」。服务器对注册、登录和已登录身份执行相同的限制；不影响其他沿用用户名的项目。此模式使用山雀账号密码和邮箱格式校验，不验证邮箱所有权，不依赖 Supabase Auth 或短信。
自定义网页可加载构建的 packages/cli/dist/shanque-cloud.js，用 `ShanqueCloud.createGameClient('/api/game/'+gameId)` 获得与 SDK 相同的接口。浏览器只需公开的服务地址。
多目录部署时可设置 AIGE_GAME_ORIGINS 为按游戏 ID 映射的 HTTPS 来源数组（JSON 对象），用 AIGE_REQUIRE_POSTGRES=1 要求提供数据库连接，缺失时阻止退回 SQLite。

## 官方 Supabase MCP 模式

在编辑器打开「山雀云 → 连接 Supabase → 连接数据库（Windows）」。已绑定的游戏会自动识别项目，命令行只需 `aige cloud setup <游戏目录...>`。未绑定时补充 --ref，部署时另需游戏站点来源 --origin（例如 https://example.org，不含游戏子路径）。

### 连接数据库

输入创建 Supabase 项目时设置的数据库密码，点击「连接并保存」。助手先用 TLS 只读测试，通过后才写入当前用户的 AIGE_DATABASE_URL，新启动的自托管 Node 服务生效。已保存的同项目密码可留空沿用。只做测试用 --read-only。数据库密码不能部署 Edge 函数，也不改变现有游戏的 Supabase Auth 登录方式。

已知 Session pooler 时可给 setup 传 `--host <主机名>`，只接受 Supabase 连接池域名。连接助手与 Node 服务在 verify-full 下为 Supabase 数据库额外加载官方生产根证书，保留主机名与证书链校验，不更改系统信任库。证书来源及指纹见 src/supabase-tls.ts；更新时比对官方 Dashboard → Database → SSL Configuration 的下载文件。

默认按项目编号直连。若网络不支持直连，优先复用已保存的连接池主机；已有管理授权时可通过官方接口查询主库的 Session pooler。若仍缺地址，从 Supabase → Connect → Direct → Session pooler 复制 Host 或带密码占位符的 URI，点「粘贴地址」。只提取主机，端口固定为 5432，用户名、数据库名与密码转义由助手处理。不要选 Transaction pooler。

### 线上管理

展开「更多选项 → 管理线上服务」，按使用习惯选择下面任一方式。可由山雀 MCP 的 cloud_supabase 生成 connect、migration、function 或 verify 结果；Agent 按实际 Supabase 工具 schema 操作。技能名为 `aige-cloud`，平台说明在 skills/aige-cloud/references/clients.md。

### 方式一：本机环境变量（经常管理服务器）

Windows 从编辑器进入连接助手，或运行下方第一条命令。可以一次指定多个游戏目录。--return-url 可省略；填写时使用已部署的同源确认页。助手只打开设置，点「只读检查」不部署，点「核对并部署」才会执行部署。命令随窗口关闭结束。

```sh
aige cloud setup <游戏目录...> --ref <ref> --origin https://example.org --return-url https://example.org/confirm/
aige cloud authorize <游戏目录...> --ref <ref> --origin https://example.org --env --read-only
```

1. 在助手打开 [Supabase 个人令牌](https://supabase.com/dashboard/account/tokens)，创建个人访问令牌。它继承账号权限，不是项目的 anon、service_role 或 publishable key。
2. 点「打开 Windows 环境变量」，在用户变量中新建 SUPABASE_ACCESS_TOKEN，值仅填在系统对话框。保存后返回助手点击「只读检查」。其他系统使用宿主的环境配置功能。用户变量会被同一用户的新进程继承，建议限定在受信任的管理环境；不要放入游戏构建、命令行参数或聊天。
3. 助手会重新读取 Windows 用户变量。旧终端或 Agent 需重启才能继承更改。命令行显式传 --env 才使用该方式；部署前核对目标，再去掉 --read-only。仍会校验项目、迁移历史和已有函数。撤销时在令牌页删除令牌，并在系统移除变量、重启相关进程。

### 方式二：平台 MCP 或临时浏览器 OAuth（按需授权）

用当前 Agent 平台连接。没有远程连接器时，可从助手切换到浏览器 OAuth、展开编辑器里的备用授权，或执行下列命令（需先构建）：

```sh
aige cloud connect --ref <ref> --platform lightai
aige cloud prepare <游戏目录...> --ref <ref> --origin https://example.org
aige cloud authorize <游戏目录...> --ref <ref> --origin https://example.org
aige cloud verify <游戏目录...> --ref <ref> --origin https://example.org
```

prepare 仅生成迁移、index.js 和计划。authorize 使用官方 MCP SDK 的 OAuth、PKCE 和临时回环回调，默认自动打开浏览器；--no-open 仅输出本地入口，--read-only 只检查。授权信息只在内存使用。写入操作在核对项目后进行，跳过已应用迁移，不替换无法确认版本的同名函数。中断时先检查迁移和函数列表。verify 检查项目、游戏、来源和健康接口，不代表已做真人登录验收。通过后把返回的 endpoint 应用到游戏的远程模式，保存并重新构建。多款游戏共同登记时只对指定游戏更新设置，追加允许的来源；不同来源的游戏分开登记。

此模式由 Supabase Auth 处理邮箱注册与密码登录，按项目设置发送确认邮件，公开注册前配置邮件服务和回跳地址。边缘函数从平台内置环境读取连接，访问 shanque 私有架构。登录后山雀云独立管理 HttpOnly 会话（30 天或主动退出）；管理后台撤销 Supabase Auth 身份不会自动清除已有山雀会话。与自建 Node 模式的密码账号不自动互通，勿直接将不同身份源混用。跨站 Cookie 受限时优先同源代理。函数不要求入口 JWT，注册、登录、游客和健康接口公开；玩家数据接口在函数内检查会话和功能权限。生产使用前按需要配置注册频控、代理和成绩校验。

### 邮箱确认与重发

牧场模板和游戏馆使用 **邮件链接确认 + 密码登录**。注册后打开最新邮件中的确认链接，看到确认结果后回游戏输入原邮箱和密码。已经确认的账号直接登录。不要在同一界面再要求填写验证码。

#### 配置 Supabase Auth

1. 先发布确认页，直接打开网址，检查页面和返回游戏的入口。可参考[游戏馆确认页源码](https://github.com/IvanYangYangXi/Game_Play/blob/main/confirm/index.html)。处理成功、过期和缺少参数三种状态，尽早清除地址中的认证参数，不记录或转发令牌。
2. 在 Authentication → Sign In / Providers 启用邮箱注册和 **Confirm email**。在 Emails → Confirm sign up 保留 `{{ .ConfirmationURL }}` 链接。若内置邮件模板锁定，使用默认链接即可。
3. 在 Authentication → URL Configuration 中保存以下设置，重新打开页面核对。下表使用山雀游戏馆举例，其他部署请换成自己的域名和路径。

| 设置 | 游戏馆示例 | 用途 |
| --- | --- | --- |
| 山雀云游戏站点来源（origin） | `https://ivanyangyangxi.github.io` | 只含协议、主机和必要的端口，登记在山雀云 |
| Site URL | `https://ivanyangyangxi.github.io/Game_Play/confirm/` | 未提供回跳地址或地址未获允许时的默认落点，公网不能保留 localhost |
| Redirect URLs | `https://ivanyangyangxi.github.io/Game_Play/confirm/` | 添加完整确认页地址，保留末尾斜杠与其他应用已有条目 |
| SDK 的 confirmPath | `/Game_Play/confirm/` | 注册和重发传同一个同源路径，函数用已登记的来源拼成完整地址 |

同一 Supabase 项目共用 Site URL。已有其他应用时先确认默认落点是否适合所有应用，优先新增精确回跳地址。牧场模板按游戏目录的同级 `confirm/` 计算路径，改变目录布局时同步调整。连接助手、数据库迁移和健康检查不会替你配置邮件模板、发信服务或 URL 白名单。

#### 重发与验收

- `auth.register(email, password, confirmPath)` 返回 `email_pending` 或登录返回 `email_unconfirmed` 时，保留邮箱、清空密码并提示收信。玩家也可从「未收到确认邮件？」进入。
- 重发调用 `auth.resendSignup(email, confirmPath)`。仅对待确认的注册使用，不传密码，不创建游戏会话。请求期间禁止重复点击。注册待确认、重发成功或 HTTP 429 后，游戏界面倒计时 60 秒。项目发信额度可能需要更长时间恢复。
- 测试时用待确认的邮箱，等倒计时结束，点一次「重新发送确认邮件」。核对 Auth 日志中 `POST /resend` 的结果、实际收件、最新链接落点、密码登录及刷新后的会话。HTTP 200 只表示请求已受理。已确认、地址填错或未发起注册时不能据此判断邮件已投递。
- 若旧链接失效，先尝试密码登录。仍未确认再重发。若跳回本机或页面打不开，检查 Site URL、白名单、部署路径和末尾斜杠。若返回 `mail_restricted`，检查收件人是否为团队成员。若返回 `rate_limited`，等待额度恢复，避免循环重试。
- [内置发信服务](https://supabase.com/docs/guides/auth/auth-smtp)仅适合团队测试，目前整个项目每小时最多 2 封。对外开放前在 Authentication → Emails → SMTP Settings 配置自定义 SMTP，核对[项目限流](https://supabase.com/docs/guides/auth/rate-limits)并用非团队测试邮箱验收。发信凭证只填入服务端配置。

已有线上函数升级使用 `aige cloud authorize ... --previous-sha256 <上次已部署的 index.js 的 SHA-256>`；入口不匹配时停止。请保留部署产物以便后续比对。

## 云服务中断与存档恢复

- 工坊的 current() 会合并同一时刻的资料请求。窗口重新获得焦点时，30 秒内不重复自动刷新。无定时心跳。登录、退出与改名仍主动处理。
- SDK 的 openSave 支持传入 offlineService（仅限本地的独立游客槽）。配置后首次读取默认最多等 5500 毫秒。网络故障或超时后该会话只用游客槽，晚到的数据不会替换当前进度。认证、权限及版本错误应由界面处理，不能当作空档。未配置时保留读取失败抛错的行为。
- 通过 journal 传入 storage、包含服务端标识/游戏/已验证用户/槽位的 key 和数据校验函数 validate。不要将密码、令牌存入草稿。在公共设备上不应默认启用。仅在同账号重新载入且版本一致时恢复未提交草稿。版本不同则读云端并把本机副本移至 key + ':backup:' + 时间戳，使用 onDraftConflict 提示。存储配额异常应通过 onLocalError 显示给玩家。
- changed() 跳过重复快照，默认等待 1.2 秒合并。单次失败后自动重试两次（5 秒、30 秒），之后由界面手动 flush()。冲突、过期、拒绝写入不自动重试。退出前等待 flush() 并检查返回值，换号或切场景时 dispose()。本机模式下 saved 不代表云端已确认。
- 浏览器版 ShanQueWorkshop.saveQueue、recoverDraft 对应 packages/sdk/src/save-queue.ts。修改队列后同步更新 browser/workshop.js，运行 node --test tools/test-save-queue.mjs。SDK 变更需要重新构建和导出游戏，已发布的游戏不会自动更新。

成本排查时分开记录数据库计费时间、静态托管流量和 API 请求。减少同一计费时段内的写次数不保证按比例节省数据库费用。开发测试优先使用本地服务，勿为检测可用性定时查询生产数据库。静态站点也停服时，只有已在本机可用的页面或独立部署才能启动。

## 本机用量日志和按需加载

游戏启动时调用 `const usage = startUsageLog('demo')`，同一浏览器窗口只需启动一次，退出时调用 `usage.dispose()`。SDK 云客户端自动记录操作名、耗时和成功或失败。游戏自定义事件只传固定名称，禁止传玩家标识、凭证、存档内容和完整地址。无需查询云端。若使用普通网页，构建后把 CLI dist 的 usage.js 放在 workshop.js 之前加载，以 data-app 指定项目名，用 data-usage 按钮打开面板，也可调用 SQUsage.show()。

- `usage.report()` 返回当前来源最近七天内最多 800 条样本，时间戳为 Unix 毫秒。使用 `toggle(false)` 暂停采样，`clear()` 删除日志。浏览器拒绝本地存储时仅保留内存数据。同源多页共用日志，按 app 区分。发生崩溃或并发覆盖时部分记录可能丢失。
- cloud 的 status 为操作结果，成功统一为 200，未知失败为 0。rpcFiveMinuteWindows 是本机成功的 CloudBase 业务 RPC 所在的不重复五分钟窗口，无法推断后台定时任务、其他玩家、真实 CU 或扣费。API 调用数不等于 SQL 语句数。
- asset 只采集同源白名单静态资源，bytes 为 Resource Timing 的 transferSize（含协议头）。传输为零且解码大小大于零时推测由浏览器缓存提供。跨域资源不统计。cache 的 loaded、joined、hit、evict、retry、error 分别表示载入完成、合并在途请求、内存命中、淘汰、重试、失败。不要把缓存事件和传输记录相加。
- `createAssetCache({limit:2, log:(key,event,ms)=>usage.cache(key,event,ms)})` 创建按需缓存。用 `pin([activeKey])` 保护当前使用项，`load(key,loader)` 在首次使用时才调用加载器。键应含资产版本，切换后及时更新保护列表。容量限制针对已完成的可淘汰项，保护项和加载中任务可暂时超限。通过 dispose 回调释放资源。退出时清空缓存。
- 测试命令为 `node --test tools/test-local-usage.mjs`。对照冷启动、重复进场和切回场景的导出日志，检查下载字节数和失败情况。
