---
name: aige-share
description: 山雀-AI游戏编辑器（AIGE）把做好的游戏分享给好友：网页链接、微信里转发、微信小程序、小红书小工具、多人联机网页版。用户说“CloudBase 静态托管”“分享给朋友”“发给好友玩”“生成链接”“发到微信 / 朋友圈”“做成小程序”“上架小红书小工具”“发布游戏”时使用。只负责山雀项目的打包和流程编排；真正的发布、上传都要用户当轮确认。不适用于 Unreal/UE。
metadata:
  agent_created: "true"
---

# 山雀 · 分享给好友

先在当前 Agent 的工具列表和按需发现入口查找 `project_status`；缺少时按 aige-guide 第 0 节定位当前平台的连接方式。涉及 Supabase、云存档或云端授权时先按 aige-cloud 检查独立的云连接。

## 1. 原则

- `project_share` 只在项目的 `build/share/` 下生成本地文件，**不发布、不上传**。发布网页、注册小程序、上传小红书小工具都是对外动作，**每一次都要用户在当轮明确同意**；之前同意过不能沿用。
- 先本地试玩，再发布。网页版发布后拿到分享链接，再调用一次 `project_share` 并传 `publicUrl`，生成带完整链接的分享卡片、二维码和小程序配置。
- 结果里的 `userSteps` 是要告诉用户的步骤（哪些要用户确认、扫码、填写），`say` 是用户可以直接在 Agent 中说的话；`checks` 有没通过的项要先说明。
- 长任务：`project_share` 默认等 60 秒，没结束时返回 `job_id`，用 `job_status(job_id=…, wait_ms=10000)` 等结果。

## 2. 选渠道

| 用户想要 | target | 产物 | 要用户做的事 | 能联机吗 |
|---|---|---|---|---|
| 一个链接，发给谁都能玩 | `web` | `build/share/web`（静态站点） | 同意发布 | 否 |
| 在微信里转发、发朋友圈 | `wechat-link` | 同一个 `build/share/web`，外加微信说明 | 同意发布；在微信里点“…”转发 | 否 |
| 多人联机 | `web-multiplayer` | `build/share/web-multiplayer`（Node 应用，`node server.mjs`） | 同意发布 | 是 |
| 微信小程序 | `wechat-miniprogram` | `build/share/wechat-miniprogram`（web-view 壳） | 微信开发者工具中预览或绑定；要在小程序里直接玩需要企业/组织主体小程序 + 业务域名 | 跟网页版一样 |
| 小红书小工具 | `xiaohongshu` | `build/share/xiaohongshu`（代码包 ZIP、图标、封面、草稿） | 登录扫码、预览扫码、确认送审 | 否 |

没说清楚渠道时，默认先做 `web`（门槛最低），做完再问要不要发到微信或小红书。

## 3. 网页链接（web / wechat-link）

1. 先确认能玩：`run_start` + `run_observe(screenshot=true)` 0 报错；编辑器打开着时封面会自动取视口截图（想要好看的封面，先用 `editor_view` 摆好镜头）。用户给了图片就传 `cover`。
2. `project_share(target="web")`（微信转发用 `project_share(target="wechat-link")`，同一个目录）。可以带 `title`、`description`（会写回 `settings/share.json`，下次不用再传）。
3. 把结果告诉用户：产物目录、包体积（gzip 后约多少 MB）、检查结果、`userSteps`。用户想先在手机上试，让他在编辑器工具栏点“分享 → 手机扫码试玩”（同一个 Wi-Fi）。
4. **问用户要不要发布**，用户在这一轮明确说“发布 / 上线 / 生成链接”后，按指定平台和已确认的环境发布 `build/share/web`（静态站点，入口 index.html）。只发布这个目录，**不要**发布整个 `build/share`（里面有小程序工程，会被当成小程序注册）。
5. 验证非临时的分享链接后 `project_share(target="web", publicUrl="<分享链接>")`，然后告诉用户需要再发布一次（同一个目录，会覆盖同一个链接，同样要用户同意）才能让卡片和二维码带上链接。
6. 微信：用户用微信打开链接 → 右上角“…” → 发送给朋友 / 分享到朋友圈。卡片标题取网页标题；没有公众号 JS-SDK 时卡片图片和描述由微信决定，不保证用封面（见 docs/16 第 3 节）。分享版网页在微信里会自动改用 WebGL2、第一次触摸时解锁声音，并提示“点右上角 ··· 发送给朋友”。

### 腾讯云 CloudBase 静态网站托管

1. 用户指定 CloudBase、TCB 或云开发时，按 [官方接入指南](https://docs.cloudbase.net/skill.md) 核实国内站或国际站。优先用 CloudBase MCP 查询登录状态、环境和托管域名。也可用 `tcb login`、`tcb env list`，或在已登录的云开发控制台查看「静态网站托管」。已有环境优先复用，检查环境有效期与目标目录。不要覆盖其他站点的根首页。
2. 用控制台「本地项目上传」选择静态产物 ZIP，设置独立应用路径（例如 `/Game_Play`，控制台表单不带末尾斜线，浏览器访问目录则带斜线），纯静态包留空安装和构建命令，产物目录填 `./`，或用 `tcb hosting deploy build/share/web /my-game/ -e <envId>`。将示例目录和环境替换为实际值。入口 index.html 位于包顶层。联机 Node 服务另行部署。保留现有账号与存档后端，检查子目录资源、邮件回跳和允许的来源。
3. 从控制台读取实际域名。用无登录态的浏览器打开带目录尾斜线的入口，验证首屏、脚本、资源、触控和刷新。默认域名可能有访问提示、频率限制或环境到期问题，记录实测限制，正式运营建议绑定自定义域名。
4. EdgeOne Pages 是另一项服务。带 eo_token 或 eo_time 的限时预览地址不能作为长期分享链接。不要把临时签名写入 publicUrl、二维码、仓库或登录回调。只有用户需要临时预览时才交付并注明期限。

### 工坊双站发布与回滚

- 发布前记录两个站点各自的入口、应用子路径、仓库提交、云环境及上一版静态文件。确认账号、存档、排行榜归属。配置独立 CloudBase 后端时先执行 aige-cloud 国内工坊流程，验证数据库后再切换前端。
- Hub 的工坊发布入口仅处理已构建的公开静态站仓库。检查目标地址和 main 提交。GitHub Pages 仅快进 gh-pages。腾讯云只写与仓库同名的子目录。确认发布分支、托管目录、线上内容三者一致。
- 增量上传按依赖顺序进行。先传公共 SDK、图标和业务脚本，再传游戏入口、邮件确认页，最后更新工坊首页。控制台文件管理中每次核对面包屑与文件大小，刷新列表看更新时间。脚本使用版本号，改图标同时核对页头、favicon 与触屏图标，保留引擎蓝标。遇到旧缓存，检查实际引用的脚本版本并复测不带参数的正式网址。
- 分别用未登录和已登录窗口验收。工坊新标签打开游戏，两个游戏免二次登录，账号面板可打开，昵称能恢复继承。保存后关闭再打开，核对上次进度与云端记录。检查触控、角色、访客、密码恢复、登录过期和浏览器错误。使用测试账号做发信、提交分数和签到测试，未验证的步骤单独列出。
- 发布异常先恢复已记录版本的入口和依赖，保留玩家数据与其他目录。不得通过重建数据库、覆盖根站点或强推分支回滚。

## 4. 联机网页版（web-multiplayer）

`project_share(target="web-multiplayer")`。返回 VALIDATION_FAILED 且提到 server.mjs 时，说明这个版本还没有联机功能，改用 `web`。成功时产物是 Node 应用：本机先在目录里 `node server.mjs` 用两个浏览器窗口试；发布时同样要用户当轮同意，按“发布为应用”发布这个目录（Node 应用，监听 PORT，同一个端口提供网页和 WebSocket）。

## 5. 微信小程序（wechat-miniprogram）

1. 先完成第 3 节，拿到 https 分享链接。
2. `project_share(target="wechat-miniprogram", publicUrl="<分享链接>")`，用户有自己的小程序时再传 `appId`。
3. 用微信开发者工具导入 `build/share/wechat-miniprogram` 并预览（不要调用小程序 scaffold，工程已经生成；这一步不是网页发布）。由用户选择预览或绑定已有小程序。
4. 如实告诉用户限制：小程序里的 web-view 只能打开**已配置为业务域名**的网址，试用小程序和个人主体小程序都不能用。没有满足条件时小程序会显示备用页（封面 + 复制链接），好友复制后在浏览器里玩。要在小程序里直接玩：用户用自己的企业/组织主体小程序，在微信公众平台“开发管理 → 开发设置 → 业务域名”添加游戏网址的域名，把下载的校验文件放到项目的 `settings/share-files/`，重新 `project_share(target="web")` 并（经用户同意）再发布一次。
5. 原生小游戏移植（不走 web-view）目前不支持，工作量评估见 docs/16 第 4 节。

## 6. 小红书小工具（xiaohongshu）

1. 小红书小工具的页面不允许 WebAssembly、Web Worker 和外部网络请求（本地模拟器实测），山雀游戏的物理引擎跑不起来，所以默认生成**游戏卡片**：封面 + 标题 + “开始游戏”（跳到网页版）+ 二维码。先完成第 3 节拿到链接。
2. `project_share(target="xiaohongshu", publicUrl="<分享链接>")`。名称和简介各最多 14 个字符（超了会给截断建议，要和用户确认后用 `appName`、`slogan` 重新生成）；图标 512×512、封面 3:4 自动生成。
3. 本地模拟器试运行（不需要登录）：按 redapp-cli 技能的 dev 流程，`--dir` 指向 `build/share/xiaohongshu/package`。
4. 上传和送审按 redapp-cli 技能执行：登录扫码 → 上传 ZIP、icon.png、cover.jpg（先 dry-run）→ 用回执填 `preview.draft.json` / `submit.draft.json` → 生成预览二维码 → **用户扫码体验并明确回复“预览通过”后**才送审。submitted 只表示已接收，不等于已发布。
5. `xhsMode="game"` 会把整个网页版打成代码包，但目前在小工具里跑不起来，只在平台放开 WebAssembly 后再用。

## 7. 常见问题

| 现象 | 处理 |
|---|---|
| 封面是渐变占位图 | 打开编辑器（或先 `run_observe(screenshot=true)`）后重新分享，或传 `cover` |
| 检查 first-load 未通过（首次加载 > 20 MB） | 资产太大：按 aige-assets 技能压缩贴图和模型后重新分享 |
| 小红书 xhs-zip-size 未通过 | 卡片模式不会超；game 模式超了就用卡片模式 |
| 用户改了游戏想更新线上 | 本地改完先试玩，再问一次要不要同步到线上（会覆盖现有链接），同意后重新 `project_share` 并发布 |
