# 山雀游戏工坊账号

部署时把工坊和游戏放在同一来源，链接使用 target="_blank" rel="noopener"。不要在地址中传递会话。每个游戏使用自己的 game ID。工坊页可复用 account.html、account.css 和 account.js，在加载 account.js 前初始化如下。

```js
// 先加载 shanque-cloud.js 和 workshop.js。配置来自本站的发布设置。
window.workshop = ShanQueWorkshop.create({
  home: new URL('/Game_Play/', location.origin),
  game: config.gameId,
  env: config.cloudbaseEnv,
  endpoint: config.endpoint,
  publishableKey: config.publishableKey
});
```

- CloudBase 站点指定 env，提供支持邮箱验证码的 Web SDK，开启邮箱注册和密码登录，配置安全域名。按 ../cloudbase/001-workshop.sql 部署对应游戏白名单，用户身份来自 CloudBase。调用 workshop.servicesFor(user.id) 获取 cloud、leaderboard、rewards，工坊昵称和游戏昵称使用独立槽位。localSave(uid) 仅用于离线。不要在此站初始化其他站点的认证客户端。
- 山雀云站点省略 env，提供 Supabase Edge 函数地址和公开发布密钥。将工坊 confirm/ 加入允许跳转的地址。站点需自行提供确认页，处理 recovery 回调并立即清除地址中的凭据，使用恢复会话更新密码。不要嵌入服务端密钥。
- 游戏启动时等待 workshop.current()。空值或 guest 表示未登录。已登录用户的 account 为登录账号，nickname 为工坊用户名，name 为游戏内显示名。用 textContent 显示。调用 workshop.rename(user, value, true) 修改游戏昵称，传空串恢复继承。保存时使用稳定用户 ID。
- 使用当前 SDK 的游戏存档前仍应在该 SDK 调用 auth.current() 并比对 ID，绑定写入用户。切换账号前先保存。游客进度不自动覆盖账号存档。
- 在仓库根目录运行 node --test packages/shanque-cloud/browser/workshop.test.mjs。上线前分别实测邮件注册、重置、跨标签登录、退出与两款游戏的昵称隔离。

## Hub 发布

在 Hub 的工坊发布页输入专用静态仓库所有者/仓库名，预览并确认 main 的具体版本。必须是已构建且仅包含可公开文件的网站仓库。Pages 需要已登录 Git，更新现有 gh-pages 分支。国内站需已登录的 CloudBase CLI，并在启动 Hub 前将 SHANQUE_TCB_CLI 指向官方 CLI 的 JavaScript 入口绝对路径，SHANQUE_TCB_TARGET 设为 环境ID/所有者/仓库名。上传目录固定为 /仓库名/。配置不存密钥。发布不执行项目脚本或数据库迁移。按 aige-share 检查线上内容。