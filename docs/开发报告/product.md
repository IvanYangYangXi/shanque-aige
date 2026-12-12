# 开发报告：product 车道（产品化 M4 + 独立运行时）

分支 `wp-product`，2026-12-13。范围：docs/10 的 M4（Electron 打包和安装器、Web 构建、新手引导、错误上报）+ 独立运行时播放器。

## 1. 完成项

| 项 | 对应文档 | 说明 |
|---|---|---|
| 独立运行时播放器 `packages/player` | 05 第 9.1 节 | 只加载运行时（three + Rapier + 项目脚本），不加载编辑器界面；Core 模式（带 token，WS 调试桥 role=runtime，协议和视口内 Play 相同）和静态模式（Web 构建，读 game.json）共用一份代码。构建到 `packages/editor-ui/dist/player/`，Core 以 `/editor/player/index.html` 提供 |
| run_start 的 mode | 05 第 9.1 节、07 第 11.1 节 | viewport（默认，原逻辑）/ window（Edge/Chrome `--app` 应用窗口；桌面版里 `AIGE.exe --player=<url>` 交给已打开的桌面版开 Electron 窗口）/ browser（返回 url）。run_observe 截图和 state 走播放器，日志和错误计数仍由 Core 生成；run_stop 下发停止并关窗口；用户关掉窗口 3 秒后运行结束 |
| aige build web / project_build | 04 第 12.1 节、07 第 11.2 节 | 按场景、配表、预制体引用裁剪资产（递归材质贴图、模型默认材质）；优先用 `.aige/cache/manifest.json` 登记的处理过的产物；脚本 bundle 接口 `getScriptBundle(root)`（读 `.aige/scripts/manifest.json` 或最大编号的 `build-<id>.js`，找不到跳过并警告）；生成 index.html、game.json、player.js、project/。`aige serve` / `--serve` 本机静态服务 |
| 错误上报 | 05 第 11 节 | 编辑器页面、播放器的未捕获异常经 runtime.log 写入 `~/.aige/logs/aige-YYYY-MM-DD.log`（JSON 行，10 秒去重）；`aige core` 崩溃记录 fatal；桌面版主进程、渲染进程、子进程异常也写日志；上报地址默认关闭（`~/.aige/config.json` 或 `AIGE_REPORT_URL`） |
| 导出问题报告 | 05 第 11 节、07 第 11.3 节 | MCP `report_export`、编辑器“帮助 → 导出问题报告”、桌面版菜单、`aige report`。zip：README、env.json、logs/（本项目 7 天错误日志、core.log 末尾、最近运行日志）、project/（project.json、summary.json、workflow.json），不含资产文件。无依赖的 zip 写入器 |
| Electron 桌面版 `packages/desktop` | 02 第 6 节、03 第 2 节 | 主进程：单实例、起始页（最近项目、模板卡片、打开文件夹）、菜单（文件 / 编辑 / 视图 / 帮助：导出问题报告、打开日志目录、注册 aige 命令行、关于）、用自带 Node（ELECTRON_RUN_AS_NODE）运行 `aige open` 拉起或复用 Core、`--player=<url>` 独立运行窗口、`--project <目录>`。electron-builder 生成 NSIS 一键安装包；`resources/bin/aige.cmd` 命令行；安装时把它加入用户 PATH（`/NOPATH` 跳过），卸载时移除 |
| 新手引导 | 05 第 10 节 | 桌面版起始页首次启动显示欢迎提示，点模板卡片即创建并打开；编辑器第一次打开显示 3 步引导卡片（看场景 → 用对话改游戏 → 运行试玩），“帮助 → 新手引导”可重开；自动化测试不自动弹出 |

## 2. 新增 / 修改的 MCP 工具

| 工具 | 变化 |
|---|---|
| run_start | 新增参数 `mode`（viewport / window / browser），window 可传 width、height、timeoutMs；返回带 mode |
| run_observe / run_stop | 独立运行时返回 mode、url（行为见 07 第 11.1 节；参数没变） |
| project_build（新） | Web 构建，同步执行 |
| report_export（新） | 导出问题报告 |

MCP 工具总数 19 → 21（本分支）。Core 新 RPC：`player.boot`、`project.build`、`report.export`；包装了 `hello`、`runtime.status`、`runtime.log`、`run.start`、`run.stop`、`run.observe`（`packages/editor-core/src/handlers/product.ts`，通过 `withProductMethods(this.buildMethods(), ctx)` 接入）。

## 3. 测试结果

| 测试 | 结果 |
|---|---|
| pnpm check | 通过：类型检查、分层检查（9 个包）、vitest 8 个文件 56 项（本车道新增 18 项：product.test 9、player 3、desktop 6）、Skills 校验 |
| `node tools/e2e-product.mjs`（真实 MCP stdio + Playwright/Edge） | **39/39 通过**：browser 模式（播放器不加载编辑器、截图、物理、project_status.mode）、播放器异常写进本地日志、window 模式（Edge 应用窗口 0.9～1.1 秒连上、截图、物理、run_stop 关窗口）、project_build（6 个文件 5.15MB 34～45ms、用到的材质贴图带上、没用到的贴图裁掉、无脚本时跳过）、静态服务 + Edge 打开 Web 版（WebGPU 60fps、物理、贴图颜色、0 报错）、report_export（zip 内容、无资产文件、摘要数字）、编辑器新手引导 3 步、帮助菜单导出报告、默认 viewport 运行 |
| `node tools/e2e-product-desktop.mjs --exe <安装目录>/AIGE.exe`（Playwright Electron 驱动已安装的程序） | **12/12 通过**：aige.cmd 方式运行 `aige version`、起始页约 1.9 秒出现、首次启动欢迎提示、点模板 2.5 秒后编辑器连上 Core（WebGPU）、▶ 运行、桌面版里 run_start(mode=window) 开 Electron 运行窗口并截图、run_stop 自动关窗、最近项目记录、关闭 Core |
| e2e-m1 setup（回归） | 11 项全部通过 |
| 命令行 | `aige build web <目录>`（Core 没运行时本进程无头构建）、`aige report`、`aige.cmd version` 手动验证通过 |

截图在 `wt/projects-product/_shots/`：player-browser.png、player-window.png、web-build.png、desktop-start.png、desktop-editor.png、desktop-play.png、desktop-player-window.png。

### 3.1 Electron 打包结果

| 项 | 数值 |
|---|---|
| Electron / electron-builder | 45.7.0 / 26.18.0（npmmirror 镜像） |
| 安装包 | `packages/desktop/release/r7/AIGE-Setup-0.1.0.exe`，124,639,738 字节（118.9 MiB），NSIS 一键安装，x64，未签名（**已被第 3.3 节的最终安装包取代**） |
| 安装后大小 | 370 MB（其中引擎文件：aige.mjs、编辑器界面、播放器、模板） |
| 静默安装 | `AIGE-Setup-0.1.0.exe /S /NOPATH /D=<目录>` 10～12 秒；已在本机装到临时目录测试并用卸载程序卸载干净（注册表卸载项、桌面快捷方式都已移除，用户 PATH 未改动） |
| 能否启动 | 能。起始页、编辑器、运行、独立运行窗口都已截图（见上） |

### 3.2 安装到跑通第一个模板（3 步，≤ 5 步）

1. 双击 `AIGE-Setup-0.1.0.exe`（一键安装，约 10 秒，装完自动打开山雀，同时把 aige 命令行加入 PATH）。
2. 起始页点“空白 3D 项目”卡片（自动在 `~/AIGE/projects/my-game` 建项目并打开编辑器，约 3 秒）。
3. 点工具栏“▶ 运行”。

### 3.3 最终安装包（2026-12-13，main 上重新打包）

3.1 的 r7 是 product 车道基于 M1 打的，打包脚本只带了 aige.mjs、编辑器界面和 templates/。合并全部车道后在 main 上补齐打包内容并重新打包，旧的 r7 不再使用。

| 项 | 数值 |
|---|---|
| 安装包 | `shanque-aige/packages/desktop/release/AIGE-Setup-0.1.0.exe`（绝对路径 `C:/Users/Administrator/WorkBuddy/spaces/2026_12_12_20-48-47/shanque-aige/packages/desktop/release/AIGE-Setup-0.1.0.exe`，不进 git），142,137,687 字节（135.6 MiB），NSIS 一键安装，x64，未签名；SHA-256 `1340a47e…431b67d` |
| 安装后大小 | 434.6 MiB（455,722,713 字节）；其中 `resources/engine` 79 MB（运行时 npm 依赖 48 MB） |
| 静默安装 / 卸载 | `/S /NOPATH /D=<目录>` 全新安装 13 秒、覆盖安装 33 秒；`Uninstall AIGE.exe /currentuser /S` 12 秒，卸载后安装目录、注册表卸载项、桌面和开始菜单快捷方式都已移除，用户 PATH 未改动 |

**安装版引擎目录**（`resources/engine`，结构和仓库一致，Core 按 aige.mjs 往上三级找引擎根目录）：

| 内容 | 用途 |
|---|---|
| `packages/cli/dist/` aige.mjs、nav-worker.mjs、sim-worker.mjs | 命令行 / Core / MCP；navmesh_bake、sim_run 的 Worker（缺了会退回主线程运行） |
| `packages/editor-ui/dist/`（含 player/、basis/） | 编辑器界面、独立运行时播放器、KTX2 转码器 |
| `packages/sdk/dist/types/index.d.ts` | 项目 `.aige/tsconfig.base.json` 的 @aige/sdk 类型声明 |
| `templates/` blank-3d、roguelike-hades、tower-defense | 3 个模板（*.gen.mjs 生成脚本不带） |
| `modules/` 13 个玩法模块 | project.json 的 modules 引用（类哈迪斯 10 个、塔防 10 个） |
| `examples/third-person-demo` | 第三人称示例 |
| `node_modules/` esbuild 0.28.2 + @esbuild/win32-x64、oxc-parser 0.162.0 + @oxc-parser/binding-win32-x64-msvc + @oxc-project/types、typescript 7.0.2 + @typescript/typescript-win32-x64 | tools/build.mjs 里设为 external 的原生依赖（脚本构建、lint）和类型检查用的 TS7；pack.mjs 按 pnpm 的真实目录解析，连同依赖平铺复制，只带本机平台的二进制包 |

**本次修的打包问题**

| 问题 | 处理 |
|---|---|
| pack.mjs 没带 Worker、modules/、examples/、SDK 类型声明、external 依赖 | 按上表整理到 stage/engine，并逐项检查关键文件存在，缺了直接报错退出；`--stage-only` 只整理不打包 |
| electron-builder 默认不复制 extraResources 里的 node_modules | 运行时依赖单独列一项 extraResources 并显式给 filter |
| electron-builder 会丢掉 .gitkeep：blank-3d 的空 scripts/ 在安装版里没有 | createProject 复制模板后补建 scripts/（packages/editor-core/src/create.ts） |
| `packages/desktop/build/installer.nsh`（PATH 注册脚本）被 .gitignore 的 `build/` 忽略，main 上没有 | 从 product 车道补进仓库，.gitignore 加例外 |

**测试结果**（安装到 `wt/projects-package/_install`，测完已卸载）

| 测试 | 结果 |
|---|---|
| `node tools/e2e-product-desktop.mjs --exe <安装目录>/AIGE.exe` | **12/12 通过**：aige version、起始页 368ms（模板：类哈迪斯肉鸽、空白 3D 项目、塔防）、欢迎提示、点模板 2.2 秒进编辑器（WebGPU）、▶ 运行、桌面版独立运行窗口截图和自动关闭、最近项目、关闭 Core |
| `node tools/smoke-installed.mjs --exe <安装目录>/AIGE.exe`（新增；经安装版 `resources/bin/aige.cmd mcp` 的真实 MCP stdio） | **28/28 通过，13 秒**：MCP 38 个工具；roguelike-hades：script_check 0 错误（26 个组件、21 个系统，TS7 类型检查跑过）、@aige/sdk 类型声明和 10 个模块都解析到安装目录、navmesh_bake 地牢 33 Tile / 141 多边形（103ms）和野外 277 Tile / 2,929 多边形（524ms）都在 nav-worker 里、sim_run 5 局全胜 1.2 秒（5 个 sim-worker）、0 脚本报错；tower-defense：script_check 0 错误（26 个组件、25 个系统）、sim_run 5 局 3 胜 2 负 3.7 秒、0 脚本报错；塔防场景没有导航用的可行走表面（建造网格寻路），navmesh_bake 按预期返回 VALIDATION_FAILED |

仍未做：干净机器实测、代码签名和图标、PATH 注册实测（测试都带 /NOPATH）、安装版的 MCP 配置（mcp-install 指向 AIGE.exe），见第 4 节。

## 4. 未完成

| 项 | 原因 / 缺什么 |
|---|---|
| 干净 Windows 机器实测 | 只在开发机上装到临时目录测试；安装包未签名，干净机器上 SmartScreen 会提示“未知发布者”，需要点“仍要运行”（会多 1 步） |
| exe 图标和版本信息、代码签名 | 用了 `signAndEditExecutable: false`（避免下载 winCodeSign），图标是 Electron 默认的；需要图标文件和证书 |
| 安装包注册 PATH 的实测 | 为了不改本机用户环境，测试都带 `/NOPATH`；PATH 脚本（`build/installer.nsh`）只做了代码审查，没有跑过 |
| project_build 的 job 形式 | 任务系统 job_status 在 world 车道，合并后改成 job；现在同步执行（几十毫秒到几秒） |
| 资产压缩 | Web 构建只消费 `.aige/cache/manifest.json` 登记的产物（接口见 04 第 12.1 节），压缩本身是 assets 车道的 |
| 独立运行时的 run_input / run_eval | scripts 车道的工具；合并时 Core 要把 `ui.input` / `ui.eval` 发给播放器（见第 6 节） |
| 开发模式下桌面版的独立窗口 | 未打包的 electron.exe 不能用 `--player` 定位到本应用，开发时 window 模式走 Edge |
| 桌面版自动更新、MCP 指向安装版 | 没做；安装版的 MCP 命令应为 `AIGE.exe` + `ELECTRON_RUN_AS_NODE=1` + `resources/engine/packages/cli/dist/aige.mjs mcp`，需要改 tools/mcp-install.mjs |
| Core 崩溃记录的自动化测试 | `installCrashLogging` 只做了代码审查，没有构造崩溃来测 |

## 5. 已知问题

- Core 进程也是 AIGE.exe（ELECTRON_RUN_AS_NODE），卸载或覆盖安装时如果 Core 还在运行，安装程序会提示关闭 AIGE；Core 由桌面版拉起时带 `--idle-exit 900`。
- window 模式的 Edge 应用窗口共用 `~/.aige/player-profile`，同一时间只支持一个独立运行窗口（新开会先结束上一次）。
- 播放器 player.js 约 5.1MB（Rapier wasm 内嵌），Web 构建最小也有 5MB。
- 本环境的沙箱会拦截批量删除（> 50 个文件），所以 electron-builder 的“解压后整体改名”失败过；打包脚本改为直接用 pnpm 已解压的 `node_modules/electron/dist`，输出目录可用 `--out` 换。

## 6. 合并注意（改过的共享文件）

| 文件 | 改动 |
|---|---|
| packages/editor-core/src/server.ts | 加 1 行 import；构造函数 `this.methods = withProductMethods(this.buildMethods(), {...})`（ctx 暴露 clients、request、pushLog、saveScreenshot、recentLogs）。其他车道在 buildMethods 里加的 handler 不受影响；我的包装在最外层 |
| packages/mcp/src/server.ts | import；run_start 的 description、`mode` 参数、handler（超时 60 秒、browser 模式用返回的 hints）；`registerProductTools(server, { core, ok, wrap })` 一行 |
| packages/cli/src/main.ts | import；帮助文字；`aige core` 安装崩溃记录；`aige open --idle-exit`；build / serve / report 转给 `src/product.ts` |
| packages/core/src/index.ts、packages/editor-core/src/index.ts | 加 export |
| packages/editor-ui/src/App.tsx、editor.css | 加 HelpMenu、WelcomeGuide 两处；css 末尾追加 |
| tools/build.mjs、tools/check-layers.mjs | 播放器构建入口；ALLOW 加 player（core、runtime）、desktop（无） |
| pnpm-workspace.yaml、pnpm-lock.yaml、.gitignore | allowBuilds 加 electron: true、electron-winstaller: false；新包 player、desktop；忽略 packages/desktop/release、stage |
| docs/02、03、04、05、07 | 见第 1 节对应章节 |

- scripts 车道：PlaySession 需要接受 `opts.scripts = { buildId, code }`（播放器已经传了）；独立运行时 run_input / run_eval 要发给播放器：在 `handlers/product.ts` 里照 run.observe 的写法包装（ext 存在时用 `ctx.request(ext.client, 'ui.input' | 'ui.eval', ...)`），播放器 `bridge.handle('ui.input' / 'ui.eval')` 调用运行时对应函数。
- assets 车道：Web 构建认 `.aige/cache/manifest.json` 的 `{ items: { [guid]: { path, sourceVersion? } } }`，格式不同就改 `findProcessedAsset` 一个函数；runtime 的加载器要认处理后的扩展名（例如 .ktx2）。
- world 车道：project_build 改 job 时只需在 `project.build` 外面包任务。
- 新增依赖 electron 45.7.0、electron-builder 26.18.0（desktop 的 devDependencies）。`pnpm install` 后 electron 的二进制要手动下载：`ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node packages/desktop/node_modules/electron/install.js`（pnpm 12 没有自动跑 postinstall）。

## 7. 清理提醒（需要总控处理）

- 第一次提交时误把打包产物提交进去，已用 amend 移除，但共享仓库的 .git 里留下约 270MB 不可达对象；可在主仓库执行 `git reflog expire --expire-unreachable=now --all && git gc --prune=now` 回收。
- `packages/desktop/release/` 下有 win-unpacked、win-unpacked.tmp、r2～r7 多次打包产物（已 gitignore，每份约 490MB，沙箱拦截批量删除没能清掉），只需保留 r7。
- `wt/projects-product/` 下的 `_install*`（卸载后的残留目录）、`_e2e-home-*`（含 Edge 用户数据）、`_desk-*`、测试项目可以整体删除。

## 8. 给用户的验收步骤

1. 安装：双击 `shanque-aige/packages/desktop/release/AIGE-Setup-0.1.0.exe`（第 3.3 节） → 自动打开起始页 → 点“空白 3D 项目” → 编辑器里点“▶ 运行”。
2. 编辑器左下角的 3 步引导；“帮助 → 导出问题报告”，到项目的 `build/reports/` 看 zip（没有资产文件）。
3. 在 WorkBuddy 里说“用独立窗口运行”（run_start mode=window）：弹出一个只有游戏画面的窗口，再说“停止运行”窗口自动关闭。
4. 在 WorkBuddy 里说“把游戏构建成网页版”（project_build）→ 命令行 `aige serve <项目>/build/web` 打开地址能直接玩；或者用“发布为应用”发布 build/web。
5. 自测命令：`node tools/e2e-product.mjs`（39 项）、`node tools/e2e-product-desktop.mjs --exe <安装目录>/AIGE.exe`（12 项）、`node tools/smoke-installed.mjs --exe <安装目录>/AIGE.exe`（28 项）。