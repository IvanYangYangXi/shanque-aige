# Web 服务与牧场模板

选用预置功能，保留自定义的入口。创建项目：`aige new my-farm --template farm-3d`。CLI、MCP project_create 和启动器共用 templates 目录。脚本接口可由 sdk_docs(topic="sdk") 发现。

## 最少代码

工具栏「山雀云」勾选启用，或使用 `aige cloud enable .`，再重新运行或构建。多游戏共享、数据隔离、Supabase 与 GitHub Pages 的步骤见 [山雀云](../packages/shanque-cloud/README.md)。下面的逻辑放在系统 init 启动的异步任务里，表单负责收集新账号和密码。

```ts
import { web, auth, openSave } from '@aige/sdk';
async function enter(name: string, password: string) {
  if (!web.current()) return; // 无头模拟
  const user = await auth.current() ?? await auth.login(name, password);
  const file = await openSave(() => ({ gold: 160 }), { onState: state => renderSync(state) });
  file.data.gold += 42;
  file.changed(); // 连续操作合并，默认 320ms；断网后重试
  return { user, file }; // 退出前 await file.flush()，成功再 auth.logout()；dispose 时 file.dispose()
}
```

新建账号可改用 auth.register，游客用 auth.guest。使用 Supabase Auth 时，注册可能返回待确认状态。请先打开邮件中的链接，再回游戏用密码登录。未收到邮件时，填写原邮箱并在倒计时结束后重发。详见[邮箱确认、重发与回跳设置](../packages/shanque-cloud/README.md#邮箱确认与重发)。

内置登录用独立的账号名和密码，不验证邮箱或手机号的所有权。服务器用 scrypt 保存口令校验值、HttpOnly Cookie 维持会话，库中仅保存会话摘要。服务器时间戳以毫秒记录，存档限制 512 KiB。应用自行决定存档和记录的结构。模板记录游玩时长、操作、收获和最近 200 条动态。此预置适合单人跨设备续玩，经济数据由客户端计算。

自定义版本控制：`const slot = await cloud.load<MyData>('main')`，提交 `await cloud.save(data, slot.revision, 'main')`。版本冲突返回 409，禁止盲目覆盖。openSave 的 pending / saved / offline / conflict / expired / rejected 可用于界面。使用兼容后端时 `const {auth, cloud} = gameServices(base)`，把 cloud 传给 openSave 的 service 选项。协议见 packages/shanque-cloud/src/server.ts。接入不同协议可直接用 http.fetch 或 http.socket。

## 自由扩展

逻辑层继续使用 time、rng 和 input。非确定性功能通过 Web 宿主获取，manifest、sim 和无头服务器不注入浏览器。真实时间为 clock.now()；取消延时用 `const cancel = clock.after(800, fn)`，在 dispose 调 cancel()。浏览器平台还可用 `web.current()?.window` 访问 DOM、原生存储、WebSocket 等能力。h.container 是运行视口；h.scene、h.camera()、h.object(id) 及 h.three 为当前渲染器的原生对象，扩展自己释放新增资源。只运行可信项目代码，浏览器扩展与宿主页面同权。

## 构建和发布

`aige build web . --serve` 以及 `aige share web .` 在启用随包山雀云服务时附带 Node 服务与 Dockerfile。Node 24+，端口读 PORT，容器把持久卷挂到 /data（保证 node 用户可写），单实例。Core 试玩数据在项目 .aige/game-data，独立服务默认在用户目录 .aige/game-data 下并按部署路径隔离。联机对战服务器是另一种构建，组合时需独立托管账号服务。

使用自己的主机时部署构建目录即可。可选 Fly 适配器依赖已登录的 flyctl、已有应用及同区名为 aige_data 的持久卷。先预演：

```sh
aige publish fly build/web --app your-app --region sin --dry-run
```

去掉 --dry-run 会真实上传部署，成功后检查 /api/game/me，再输出公网链接。不要把预演地址当成已上线地址。发布完成后可把链接作为 aige share web --url 的参数制作二维码。
