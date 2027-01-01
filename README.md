# 山雀-AI游戏编辑器（AIGE）

> 品牌名“山雀”，项目代号 AIGE（AI Game Editor）。目前在内网试用阶段；M2～M5 已开发完成，待用户验收（[docs/验收清单.md](docs/验收清单.md)）。

山雀是一个**不内置 AI 对话**的 3D / 2D 游戏编辑器和引擎（Web 技术栈：three.js + Rapier + recast + Electron；2D 模式见 docs/05 第 13 节）。对话、模型和计费都留在外部 Agent 里，山雀通过 MCP 和 Skills 提供“做游戏”的能力：创作流程引导、策划和配表、资产管理、3D 场景编辑（2.5D 俯视角优先）、运行调试、无头模拟，以及性能分档。

[山雀 Hub：在线安装、更新、工程备份与回退](docs/hub.md) · [接入任意支持本地 stdio 的 Agent](docs/08-Agent接入与创作流程.md)

[机器人实验室](docs/机器人实验室.md) · 从顶部「机器人」打开 MuJoCo 鸭头仿真，选择持续仿真可独立设置物理、电机、AI 决策和视口频率，支持倍速及关闭渲染。两秒实验支持批量测试和写入场景。

**让用户看到游戏是怎样做出来的。** Agent 新建或接手游戏时，尽早打开目标工程的山雀编辑器，已有窗口就复用。制作中展示当前场景，玩法可运行时在视口里演示。交付前确认最新成果可见，保留窗口供用户接着编辑或试玩。

开发前先读 [AGENTS.md](AGENTS.md) 和 [Git 分支与发布规范](docs/git-release.md)。Windows x64 可使用正式 Release 的便携 ZIP；需要修改源码时选择 Git。

[Web UI 模板与计数器示例](docs/web-ui-template.md) · 在界面编辑器中预览自定义 HTML、CSS 和脚本，并随游戏一起打包。

## 山雀品牌

<img src="./brand/shanque_emo.png" width="96" height="96" alt="山雀标志，蓝底白色小鸟">

**山雀（Shanque）** 是从游戏创作到玩家试玩共用的品牌。蓝色方框里的白色山雀微微歪着头，身体和双脚之间的轮廓呼应了 AIGE 的首字母 A。

用 **山雀 Hub** 管理引擎版本和工程，在 **山雀引擎（AIGE）** 里制作和调试游戏。WorkBuddy 插件和 MCP 让外部助手接入编辑器。游戏可以选用 **山雀云** 提供账号、存档和排行榜，再通过[游戏馆](https://ivanyangyangxi.github.io/Game_Play/)分享给玩家。

[品牌原图](https://github.com/IvanYangYangXi/artifexnexus/blob/main/packages/ui/src/icon/shanque_emo.png)保存在 `brand/shanque_emo.png`。网页、桌面窗口和 MCP 使用 128 像素版，Windows 程序与快捷方式使用多尺寸 ICO。山雀云插件自带 PNG，WorkBuddy 的 `ai.workbuddy/assets/icon.svg` 内嵌同一份 PNG，离线安装也可显示。更新标志时请一并同步这些文件和游戏馆的副本，保留各款游戏自己的封面和分享图。

## 目录

| 目录 | 内容 |
|---|---|
| `docs/` | 开发文档，入口是 [docs/README.md](docs/README.md) |
| `skills/` | Skills 源码（唯一来源），带版本清单 `skills.json` |
| `tools/skills/` | Skills 的校验、版本号、安装和会话启动校验脚本 |
| `packages/` | 引擎和编辑器源码（core、sdk、runtime、scripting、tables、asset-convert、sim、editor-core、editor-ui、editor-sdk、mcp、cli、player、desktop） |
| `modules/` | 内置玩法模块与[标准插件](docs/runtime-plugins.md)，包括 LevelKit、StoryKit 和 ParticleKit。优先复用已有能力，需要人工交互时再加面板。 |
| [山雀云 · Shanque Cloud](packages/shanque-cloud/README.md) | 可选插件：共享账号、独立存档、排行榜、好友、成就、签到、统计；SQLite / PostgreSQL |
| `templates/` | 预置模板：blank-3d、roguelike-hades（类哈迪斯肉鸽）、tower-defense（塔防）、platformer-2d、[farm-3d（牧场、账号与存档）](docs/17-Web服务与牧场模板.md) |
| `examples/` | 示例项目：third-person-demo（从空白项目只写脚本做出的第三人称平台跳跃） |
| `plugin-workbuddy/` | 可选的 WorkBuddy 宿主适配器 |
| `tools/` | 构建、分层检查、自测（e2e-*.mjs、ui-smoke）、模板回归（sim-regress）、复用模块 API 检查（check-module-api）、Skills 与 MCP 一致性检查（check-skills-tools）、MCP 调试（mcp-call）、MCP 连接器安装（mcp-install）、插件同步、开发期命令行注册 |
| `poc/` | 概念验证代码（不进入产品） |

游戏项目**不放在**这个仓库里（见 docs/03 和决策 D10）。

## 快速开始

```bash
# 安装依赖并构建（需要 Node ≥ 24、pnpm 12；Node 22.23 实测也能构建并通过全部自测，pnpm 会给 engine 警告）
pnpm install
pnpm build
pnpm check            # 类型检查 + 分层检查 + 测试 + Skills 校验

# 开发期把 aige 命令行注册到 ~/.local/bin，然后新建并打开项目
# 如果使用简写 `aige mcp`，aige 必须在 PATH 里；~/.local/bin 不在 PATH 时用 --bin 指到已在 PATH 的目录，
# Windows 上可以用 npm 全局目录：node tools/dev-link.mjs --bin "%APPDATA%/npm"
node tools/dev-link.mjs
aige new my-game --dir ../projects   # 项目目录里会生成「打开山雀编辑器」快捷方式，双击即可启动后台并打开编辑器
aige open ../projects/my-game   # 打印编辑器地址，在浏览器或宿主预览面板打开（--browser 直接用默认浏览器打开）
aige launcher --open            # 启动器 http://127.0.0.1:7210/：最近项目、启动 / 停止后台（连接器在运行时自动托管，平时不需要这条命令）
aige new my-hades --dir ../projects --template roguelike-hades   # 类哈迪斯模板（新建后先让 agent navmesh_bake 地牢和野外两个场景）
aige new my-farm --dir ../projects --template farm-3d             # 牧场模板（Node 24，带账号服务）
aige new my-td --dir ../projects --template tower-defense        # 塔防模板
aige build web ../projects/my-game [--serve]   # Web 构建，输出到 <项目>/build/web；--serve 或 aige serve <目录> 本机试玩
aige report ../projects/my-game                # 导出问题报告 zip（日志 + 项目摘要，不含资产），在 <项目>/build/reports/

# 第三人称示例：把 examples/third-person-demo 复制到项目目录后打开（不要在仓库里直接打开）
cp -r examples/third-person-demo ../projects/ && aige open ../projects/third-person-demo

# 桌面版安装包（Electron + NSIS，输出到 packages/desktop/release/）
# pnpm 12 不会自动下载 electron 二进制，先手动下载一次
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node packages/desktop/node_modules/electron/install.js
cd packages/desktop && node scripts/pack.mjs && cd ../..   # 先 pnpm build；生成 release/AIGE-Setup-0.1.0.exe（--dir 只生成免安装目录）
node tools/smoke-installed.mjs --exe <安装目录>/AIGE.exe   # 安装版冒烟：经 aige.cmd 的 MCP 新建两个玩法模板、script_check、navmesh_bake、sim_run

# 生成 Agent 的 stdio MCP 配置，按需合并到宿主设置（详见 docs/08）
node tools/mcp-install.mjs print --hub
# 其他格式：加 --format toml、--format vscode 或 --format opencode
# 仅对使用 mcpServers 的 JSON 文件，可直接合并并验证
node tools/mcp-install.mjs install --config "<宿主 MCP 配置路径>" --hub
node tools/mcp-install.mjs status --config "<宿主 MCP 配置路径>"

# 各车道的自动化自测（真实 MCP stdio + Playwright 本机 Edge），例如：
node tools/e2e-scripts.mjs --root ../projects-test     # 脚本闭环 58 项
node tools/e2e-hades.mjs --root ../projects-test       # 类哈迪斯模板 86 项（含 sim_run 100 局）
node tools/e2e-td.mjs                                  # 塔防模板 57 项
node tools/sim-regress.mjs --templates                 # 模板回归
node tools/check-module-api.mjs                        # 复用模块公开 API 零修改
# 完整列表和数字见 docs/10 第 4 节、docs/开发报告/

# M1 验收自测（第 2 段需要先打开第 1 段输出的编辑器地址）
node tools/e2e-m1.mjs setup --root ../projects --name m1-demo
node tools/e2e-m1.mjs play --project ../projects/m1-demo

# 资产/材质/天光自测（真实 MCP）和编辑器界面测试（Playwright + 本机 Edge；加 &backend=webgl2 测 WebGL2）
# 两者都需要编辑器页面开着；必须先跑 e2e-assets，界面测试依赖它建的材质、材质球和带贴图的模型
# 测试素材：node poc/preview-panel/make-test-assets.js 生成 poc-cube.glb、poc-textured-cube.glb、poc-checker.png
node tools/e2e-assets.mjs --project ../projects/m1-demo --sources poc/preview-panel/test-assets --checker poc/preview-panel/test-assets/poc-checker.png
# 默认从 `npm root -g`/@playwright/cli 找 playwright-core；装的是 playwright 包时用 --playwright 指过去
node tools/ui-smoke.mjs --url "<编辑器地址>" --project ../projects/m1-demo --shots ../projects/m1-demo/.aige [--playwright <playwright-core 目录>]

# 开启提交前检查（克隆后执行一次）
git config core.hooksPath .githooks

# 可选：将 Skills 安装到宿主指定的目录
node tools/skills/aige-skills.mjs install --skills-dir "<宿主技能目录>"
node tools/skills/aige-skills.mjs status --skills-dir "<宿主技能目录>"

# 运行预览面板 PoC（默认 http://localhost:5199）
cd poc/preview-panel && npm install && node make-test-assets.js && node server.js
```

PoC 默认读写 `../projects/poc-sandbox`（也就是和 engine 目录同级的 projects 目录），可以用 `PROJECT_DIR` 环境变量指定其他项目。

## 当前进度

- 2026-12-11～12：方案和开发文档；PoC-1 预览面板；M1 骨架（Core、最小编辑器、运行时、MCP、WorkBuddy 插件初版），2026-12-12 在 WorkBuddy 对话里验收通过（自定义连接器 shanque-aige）
- **2026-12-13：M2～M5 一晚开发完成，待用户验收**（docs/10 第 4 节、[docs/验收清单.md](docs/验收清单.md)）
  - M2：脚本闭环（保存到热重载 285ms、lint、script_check / run_input / run_eval）、配表和全量校验、七阶段工作流、预制体、资产管线（glb 入库约 1.8 秒、规范检查、优化 glb 和 KTX2）、大场景 / 地形 / 植被 / 导航、渲染管线和 T0～T3 档位、无头模拟 sim_run（≥ 159 倍实时）和 perf_profile
  - M3：编辑器扩展 API、十个玩法模块、roguelike-hades 模板（Bot 100 局 15～18 秒、通过率 71%）、第三人称示例 examples/third-person-demo
  - M4：独立运行窗口、`aige build web`、Electron 桌面版和 NSIS 安装包（开发机上安装到运行 3 步）、新手引导、`aige report` 问题报告
  - M5：tower-defense 模板（鼠标或键盘建造，Bot 胜率 72%），8 个复用模块公开 API 零修改
  - MCP 38 个工具，Skills 0.7.0；最终回归：pnpm check 212 个单测、15 个 e2e 脚本共 717 项一轮全部通过（docs/开发报告/final.md）
- **2026-12-13 白天：七条追加车道完成，待用户验收**（docs/10 第 4.9 节、[docs/验收清单.md](docs/验收清单.md) 3.6）
  - 项目放在会话工作空间、性能诊断与低画质编辑（软件渲染）；后台启动器 `127.0.0.1:7210` 和编辑器「启动后台」按钮
  - 游戏 UI 编辑器（`ui/*.ui.json`、绑定与事件、运行时热重载）、2D 模式与 `platformer-2d` 模板、2D 补完（精灵合批、2D 关节与碰撞事件、规则/斜坡图块、动画片段编辑、2D 工作流检查）
  - 手机 / 平板设备比例预览和触屏摇杆、多人联机（服务器权威、单端口 Node 应用、WS + SSE 降级）、分享五渠道（网页链接、微信转发、小程序、小红书小工具、联机版）
  - MCP **42 个工具**，Skills **0.13.5 / 6 个技能**（新增 aige-share）；主线回归：pnpm check 300 个单测，e2e-mobile 68 / 2d2 48 / net 37 / share 82 / ui 50 / launcher 56 / 2d 39 / hades 86 / gfx 等全部通过
  - 画质与帧率：**默认正常画质**，「视口 ▾ → 画质」只有正常 / 低两档（没有自动档，立即生效、记在本机）；软件渲染下的性能优化（静止按需渲染、阴影 512²、交互期动态分辨率）是独立的后端适配与调度层，不改变用户选的画质；MSAA 4× 抗锯齿在所有档位和后端都保留；状态栏不再提示「复制地址到浏览器打开」（[05 第 3.0 节](docs/05-编辑器.md)、[验收清单 3.6 第 6 项](docs/验收清单.md)）
  - 编辑视口阴影：**和运行时一样用级联阴影**（2 级 512² 软件渲染 / 3 级 2048² 有显卡，覆盖距离随相机到焦点放大），修复「聚焦小物体后拉远、远处阴影消失」（原因是当时单张阴影 `maxHalf=80` 上限，不是 CSM 故障）；级数按后端适配，低画质切档拆装代理光；**每级 `bias` / `normalBias` 按该级 texel 自适应**（`?nb` / `?sb` 定出 `0.25 / 0.1`）；接触处亮线最终确认是第一级贴图 texel 太大（零偏置仍在、`2048²` 消失），所以软件渲染下**只把第一级提到 2048²**、其余级仍 512²（`?nearshadow=` 可对比）（[05 第 3.0.3 节](docs/05-编辑器.md)、`tools/e2e-shadow.mjs`）
  - 帧率口径：状态栏是呈现帧率，受 60Hz 垂直同步限制；实测真实显卡（nvidia/ampere）页面 `software:false`、3 级 CSM 2048²、静止 / 拖动 60/60 fps，`renderOnce` JS 耗时 P50 0.1～0.9ms，掉帧来自光栅化阶段（`tools/prof-gpu.mjs`）；SwiftShader 下正常画质静止 59 / 拖动 49 fps
  - 文档新增 [15-多人联机](docs/15-多人联机.md)、[16-分享与发布](docs/16-分享与发布.md)；**协作进度总览在 [docs/开发报告/进度.md](docs/开发报告/进度.md)**（当前状态、待办、维护规则、车道分支表、变更日志，随 git 提交），子代理规则在 [开发约定.md](docs/开发报告/开发约定.md)；画质车道（到 `eec89c6`）已 push 到 origin/main，之后的阴影与渲染车道提交（`5b5ba94` → `c9f3bac`）仍在本机 main，等用户验收通过后 push
  - 发布 / 上传 / 送审、小程序业务域名、小红书 CSP、联机托管 WebSocket、aige:// 注册：见 docs/16 和 docs/10 第 4.9 节
- **2026-12-13 傍晚（用户反馈「增加编辑器相机移动速度控制」「新建项目目录下增加快捷图标」）**：`视口 ▾ → 相机移动速度`（对数滑块 0.25～400 m/s、± 步进、重置、状态栏常显、记在本机）和项目根目录的「打开山雀编辑器」快捷方式（Windows `.lnk`，CLI `new` / MCP `project_create` 生成）。回归：`tools/e2e-camspeed.mjs`、`tools/e2e-shortcut.mjs`、`pnpm check`。细节见 [05 第 3.0.4 节](docs/05-编辑器.md)、[08 第 1.3 节](docs/08-Agent接入与创作流程.md)、[验收清单 3.8](docs/验收清单.md)
- **2026-12-13 傍晚（用户截图「点运行后，阴影有明显问题」）**：编辑视口和运行时是两套 `SceneView` / 相机 / 阴影灯。自动档 T0 走单张自适应阴影，而运行时主相机挂在实体节点下，`SceneView.fitShadows()` 误把 `camera.position` 的本地坐标 0,0,0 当世界坐标，导致 `half` 塌到下限 4m（十几米外的物体完全没阴影）。改为 `updateWorldMatrix(true,false)` + `getWorldPosition()` 后 `half` 恢复 16.45m；诊断新增 `__aige.shadow().runtimeView`，`tools/e2e-shadow.mjs` 第 5 节点运行按世界坐标反算范围防回归。细节见 [05 第 3.0.3 节](docs/05-编辑器.md)、[04 第 7 节](docs/04-引擎运行时.md)、[验收清单 3.9](docs/验收清单.md)
- **2026-12-13 傍晚（用户反馈「GTAO 转动视角时侧面很多噪点」「接触阴影和 AO 应该可以共存」）**：`GTAONode` 不做空间降噪（`SSAONode` 自带），接上 three 的 `DenoiseNode` 并给「视口 ▾ → 渲染设置」加可关的降噪开关；贴脸 A/B 高频能量 0.270 → 0.177。接触阴影从互斥的 AO 选项拆成独立开关，与 GTAO / SSAO 相乘叠加，取全分辨率避免远处竖条纹；运行时 T3 的 `shadow.contact` 同步实现。`tools/e2e-render-settings.mjs` 第 2.5 节验收共存，Skills 升 0.13.5。细节见 [05 第 3.0.5 节](docs/05-编辑器.md)、[04 第 7.0 节](docs/04-引擎运行时.md)、[验收清单 3.10](docs/验收清单.md)
- **2026-12-13 夜间（资料库文档「引擎修改反馈-2026-12-13」AIGE-01～07）**：P0 独立运行 / Web 构建统一走 `expandForRuntime` 展开预制体（产物不含 prefab 标记，未解析实例直接报错）；P1 导航烘焙与运行时物理对 `Collider(auto)+Model` 用同一套模型包围盒语义、两个模板 `workflow.json` 非法阶段名改 `core-gameplay`、编辑器 RPC 无响应定位到后台页面 `requestAnimationFrame` 冻结导致 `nextFrames` 永不 resolve（加 watchdog + WS 心跳剔除僵尸连接 + `playing/running` 自愈）；P2 `mod-encounter` 的金币缓存改挂 `World.runtimeData`、`project_open` 幂等补建快捷方式、新建 `nav-reachable` 工作流检查器（detail 给出起终点与连通区域）。`pnpm check` 308 单测、e2e-product 39 / e2e-cross2 42 / e2e-hades 86 / e2e-shadow / e2e-gfx / e2e-render-settings 全过。细节见 [验收清单 3.11](docs/验收清单.md)、[04 第 6 / 12.1 节](docs/04-引擎运行时.md)、[05 第 3.0.3.1 节](docs/05-编辑器.md)
- **2026-12-13 夜间（验收准备与 AIGE-03 收尾）**：重启仍在跑旧构建的 MCP / Core 进程后，实测 `project_open` 返回 `shortcut` 并生成「打开山雀编辑器.lnk」；发现老项目 `projects/hades-like` 的 `design/workflow.json` 仍是旧模板的非法阶段名 `core`，`WorkflowService.read()` 会把它重置回「立项」并报错，现在用 `STAGE_ALIASES` 原地归一到 `core-gameplay`（`stage` / `stages` 键 / `log` 一起改，只在内存归一，下一次 `workflow_update` 落地），新增 `workflow-alias.test.ts` 3 项。`pnpm typecheck` / `pnpm check` 313 单测 / Skills 0.13.5 校验、`node tools/build.mjs`、e2e-product 39 / e2e-cross2 42 / e2e-hades 86 全过。已打开 `hades-like` 供验收，编辑器地址 `http://127.0.0.1:8667/editor/?token=8792075af47d760afd76b71b181a7f5d`（详见[验收清单 3.11](docs/验收清单.md)）。画质车道到 `eec89c6` 已 push；此后本机的渲染 / 反馈车道提交（含 AIGE-01～08）已于 2026-12-13 夜间用户验收通过后 push 到 `origin/main`
- **2026-12-13 夜间（测试项目反馈的 AIGE-08，P0 入口级）**：工具栏「▶ 运行 / ■ 停止」与 Ctrl+P 以前直接调 `viewport.startPlay()`，不带脚本 bundle，组件 Schema 注册了但项目脚本系统一个都没执行 —— 同一 Hub 场景、同一脚本 build，点 ▶ 只有 19 个编辑态实体（无 Player、HUD、摇杆、watches 为空、core 日志无「运行开始…脚本 build」），而 MCP `run_start` 有 20 个实体且主角与 HUD 齐全。现在 `togglePlay()` 和 MCP 走同一个 Core 入口 `run.start` / `run.stop`（`prepareScriptsForRun` 下发 bundle + 输入配置、登记 running、写日志），Core 再把 `ui.run` 发回发起调用的那一页，不按活跃度排到旧标签页。新增 `tools/e2e-play-button.mjs` 15 项与 `core-server.test.ts` 定向路由单测；`pnpm check` 314 单测、e2e-product 39 / cross2 42 / shadow / gfx / render-settings / hades 86 全过。细节见 [05 第 9 节](docs/05-编辑器.md)、[验收清单 3.12](docs/验收清单.md)
- 未完成：PoC-3（集显和手机真机帧率）；Agent 对话验收；桌面安装包干净机器实测、签名和 PATH 注册实测（最终安装包已在 main 上重新打包并在开发机实测，见 docs/开发报告/product.md 第 3.3 节）；白天与傍晚新增功能没有重新打安装包。完整的已知限制见 docs/10 第 4.8、4.9 节
动作肉鸽的固定路线、角色改表和模拟步骤见[三房间实作](skills/aige-guide/references/roguelike.md)，低成本模型试做结果见[夜渡灯河验证报告](docs/开发报告/roguelike-agent.md)。

### 山雀云 · 按 Agent 平台连接 Supabase

发布邮箱注册前，请按[邮箱确认与重发](packages/shanque-cloud/README.md#邮箱确认与重发)配置默认回跳、允许的确认页和发信服务。牧场与游戏馆只用确认链接，确认后回游戏用密码登录。

编辑器「山雀云 → 连接 Supabase」可选择平台 MCP / 浏览器 OAuth 或环境变量。Windows 也可用 `aige cloud setup` 打开原生连接助手。[使用方法](packages/shanque-cloud/README.md) · [平台连接指引](skills/aige-cloud/references/clients.md)。
安装或更新引擎技能：`node tools/skills/aige-skills.mjs install --platform lightai`，也支持 workbuddy、codebuddy、claude、cursor、codex。按实际宿主选择；安装技能本身不会给 Supabase 授权。
