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

## 邮箱与免登录
项目 settings/cloud.json 中设置 `emailOnly: true`，并启用 `features.guests`。编辑器内也可勾选「仅允许邮箱注册和登录」。服务器对注册、登录和已登录身份执行相同的限制；不影响其他沿用用户名的项目。此模式使用山雀账号密码和邮箱格式校验，不验证邮箱所有权，不依赖 Supabase Auth 或短信。
自定义网页可加载构建的 packages/cli/dist/shanque-cloud.js，用 `ShanqueCloud.createGameClient('/api/game/'+gameId)` 获得与 SDK 相同的接口。浏览器只需公开的服务地址。
多目录部署时可设置 AIGE_GAME_ORIGINS 为按游戏 ID 映射的 HTTPS 来源数组（JSON 对象），用 AIGE_REQUIRE_POSTGRES=1 要求提供数据库连接，缺失时阻止退回 SQLite。
