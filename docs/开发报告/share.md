# share 车道报告（分享与发布，2026-12-13）

分支 `wp-share`，最后 commit `6e2f89a`，合并进 main 为 `34e0921`。对应文档：[16-分享与发布](../16-分享与发布.md)、07 第 16 节、08、README、验收清单 3.6；技能 `aige-share`（Skills 0.13.0）。

## 调研结论（只读，没有发布 / 上传 / 登录）

| 渠道 | 结论 |
|---|---|
| 网页链接 + 微信转发 | WorkBuddy「发布为应用」支持静态站点 / 单端口 Node 应用；发布后微信里转发链接即可，卡片图片和描述在无公众号 JS-SDK 时由微信决定 |
| 微信小程序 | 原生小游戏移植需要 adapter、WebGPU 不可用、wasm 受限，工作量大；可行路径是 web-view 壳，但只能用已配置业务域名的网址，需要用户自己的非个人主体小程序 |
| 小红书小工具 | 页面 CSP 不允许 WebAssembly / Web Worker / 外部网络请求（本地模拟器实测），Rapier 物理跑不起来；默认做「游戏卡片」链到网页版，代码包格式（根目录 index.html、ZIP ≤ 10 MiB、名称简介 ≤ 14 字、图标 1:1、封面 3:4）都可满足 |

## 完成项

- MCP `project_share`（工具总数 41 → 42）：`web` / `wechat-link` / `web-multiplayer` / `wechat-miniprogram` / `xiaohongshu` 五个 target；长任务 + `job_status`；`hints.next` 明确哪些步骤要用户确认或扫码；返回 `userSteps`、`say`（用户可以直接在 WorkBuddy 里说的话）、`checks`、`size`、`qr`。
- 网页版打磨：分享卡片 meta（标题、描述、og:image / og:url）、封面（编辑器截图 → 运行截图 → 占位）、图标组、manifest、二维码页 share.html、包体积报告、微信 UA 下 WebGL2 回退 + 音频解锁 + 转发提示、`settings/share-files/` 业务域名校验文件复制。
- 小程序工程（app.json / project.config.json / web-view / fallback 页 / config.js / 5:4 分享图）和小红书代码包（ZIP、512 图标、480×640 封面、preview/submit 草稿）的结构生成与检查。
- 编辑器「分享」对话框：选渠道、一键构建、检查结果、包体积、本机 / 局域网 / 已发布链接二维码、「接下来」「在 WorkBuddy 里说」。
- Core RPC `project.share` / `share.serve` / `share.stopServe` / `share.qr` / `share.status`；Web 构建的 `keep` 支持（重建时不删分享文件）。
- 新技能 `aige-share`：完整流程与每一步的用户确认点；check-skills-tools 0 错误 0 警告。

## 测试数字

- 分支内 `pnpm check`：41 个测试文件 259 项；`tools/e2e-share.mjs` 87 项通过、1 项跳过（联机构建当时未合并）。
- 主线合并后：298 个单测；e2e-share 82 项通过、1 项跳过（本机模拟器 prefix 未指定），`web-multiplayer` 成功产出 server.mjs + package.json；用 `--redapp <已安装 prefix>` 可覆盖模拟器 87 项版本。
- 编辑器分享对话框 5 个渠道、一键构建 5 项检查通过、本机试玩地址可打开；四个模板微信 UA 下 WebGL2、0 报错；小程序 7 项检查（只有 AppID 未填）、小工具 12 项检查全过；游戏整包被 CSP 拦下 WebAssembly 作为已知限制复现。

## 合并冲突与修复

冲突都是「两边各加内容」：`packages/editor-core/src/handlers/product.ts`（ multiplayer 与 keep 两个参数）、`packages/editor-core/src/product/web-build.ts`、`editor.css`、`skills/aige-guide/SKILL.md`、`skills/skills.json`、`tools/build.mjs`（netServerOpts 与 shareOpts 两个构建入口）。合并后 `share.test.ts` 里「联机分享必然失败」的断言改为验证明确的 NOT_FOUND 提示（单测夹具没有构建好的 net-server.mjs），联机分享成功路径由 e2e-share 覆盖。

## 未完成 / 需要用户做的事

- 车道在收尾阶段因全局 Token 额度耗尽中断，docs/16 和本报告由总控补写；代码和 e2e 已完成并验证。
- 发布、小程序注册、小红书上传 / 预览 / 送审都要用户当轮明确同意或扫码，本车道**没有执行任何对外动作**。
- 小程序要直接玩需要用户自己的企业 / 组织主体小程序和业务域名；`xhsMode=game` 目前跑不起来（CSP 禁 WebAssembly）。
- 桌面版托管启动器、安装包、`aige://` 注册表（本机 reg.exe 被环境禁止）没有重新打包实测。
