# 山雀-AI游戏编辑器 开发文档

> 产品名：**山雀-AI游戏编辑器**（品牌名“山雀”）；项目代号：**AIGE**（AI Game Editor，用于代码、包名、仓库名）
> 文档版本 v1.4 ｜ 2026-12-13 13:47 ｜ 状态：M2～M5 开发完成，并已完成 UI 编辑器、2D 模式、后台启动器、手机预览、2D 补完、多人联机、分享渠道，待用户验收（验收步骤见 [验收清单](验收清单.md)）

山雀是一个**不内置 AI 对话**的 3D / 2D 游戏编辑器和引擎（2D 模式见 05 第 13 节）。对话、模型和计费都留在外部 Agent 里，山雀通过 MCP 和 Skills 把“做游戏”的能力开放给 agent，同时也提供给人直接操作的可视化编辑器。

## 文档目录

| 文档 | 内容 | 主要读者 |
|---|---|---|
| [分支与发布规范](git-release.md) | 稳定开发线、版本维护、自动推送和正式发包 | 开发者、Agent |
| [山雀 Hub](hub.md) | 引擎安装与更新、工程升级、完整备份与回退 | 全员 |
| [引擎插件规范 · API 1](runtime-plugins.md) | 引擎与游戏边界、清单、能力索引、依赖冲突和入库流程 | 引擎、玩法、工具开发 |
| [01-产品定位与决策](01-产品定位与决策.md) | 目标用户、范围、非目标、决策记录、术语表 | 全员 |
| [02-总体架构](02-总体架构.md) | 进程模型、分层与依赖规则、数据流、通信、技术选型 | 全员 |
| [03-目录与文件格式](03-目录与文件格式.md) | 引擎和项目的目录分离、各类文件的格式规范 | 引擎、编辑器、模板开发 |
| [04-引擎运行时](04-引擎运行时.md) | ECS、脚本 SDK、物理、寻路、渲染、大场景、无头模拟 | 引擎开发 |
| [05-编辑器](05-编辑器.md) | 布局、交互原则、场景/地形/植被工具、扩展 API、Play 模式 | 编辑器开发 |
| [06-资产管理](06-资产管理.md) | GUID 与 meta、Inbox 自动导入、处理管线、规范检查、导入导出 | 编辑器、TA |
| [07-MCP接口](07-MCP接口.md) | 接口约定、工具清单、错误码、安全 | 编辑器、插件开发 |
| [08-Agent接入与创作流程](08-Agent接入与创作流程.md) | 插件结构、Skills、七阶段创作流程 | 插件开发、策划 |
| [09-模板-类哈迪斯肉鸽](09-模板-类哈迪斯肉鸽.md) | 首个模板：房间加野外、模块拆分、配表、垂直切片范围 | 模板开发、策划 |
| [10-里程碑与验收](10-里程碑与验收.md) | M0～M5 的交付物与验收标准、性能预算 | 全员 |
| [11-PoC报告](11-PoC报告.md) | 预览面板 PoC 的结果、已知问题、下一轮 PoC 计划 | 全员 |
| [12-风险与待定事项](12-风险与待定事项.md) | 风险清单、待定事项及结论 | 负责人 |
| [13-Skills源码与版本校验](13-Skills源码与版本校验.md) | Skills 源码位置、版本号规则、安装到各 agent 平台、新对话自动校验 | 插件开发、全员 |
| [14-模板-2D平台跳跃](14-模板-2D平台跳跃.md) | 2D 模板：规则图块、斜坡、关节摆锤、碰撞事件金币、Bot 通关 | 模板开发、策划 |
| [15-多人联机](15-多人联机.md) | 服务器权威、WS + SSE 降级、快照与预测、net SDK、联机构建与发布 | 引擎、编辑器、策划 |
| [16-分享与发布](16-分享与发布.md) | 网页链接、微信转发、小程序、小红书小工具、联机版；发布流程和各渠道限制 | 全员、用户 |
| [开发报告/](开发报告/) | 各车道开发报告、合并回归报告，以及 [进度.md](开发报告/进度.md)（协作唯一真相源：当前状态、待办、维护规则、车道分支表、变更日志）和 [开发约定.md](开发报告/开发约定.md) | 全员 |
| [验收清单](验收清单.md) | 用户验收步骤：5 分钟快速看、30 分钟主要功能、Agent 对话验收 | 用户、负责人 |

## 用语约定

- **必须 / 禁止**：硬性规范，不满足就不能合入。
- **应当**：默认做法，偏离时要在 PR 里写明原因。
- **可以**：可选。
- 所有路径用正斜杠；“项目”指 `projects/<项目名>/`，“引擎”指 `engine/`。

## 变更记录

| 版本 | 日期 | 说明 |
|---|---|---|
| v1.19 | 2026-12-13 | 测试项目反馈的 **AIGE-08（P0，入口级）**：工具栏 ▶ / Ctrl+P 的 `togglePlay()` 以前直接 `vp.startPlay()` 不带 scripts，组件 Schema 注册了但项目脚本 bundle 一个都没下发，运行副本只有 19 个编辑态实体、无 Player / HUD / 摇杆、watches 为空；现在 ▶ 与 MCP `run_start` 同走 Core `run.start`（`prepareScriptsForRun` 下发 bundle + input、登记 running、写日志），■ 同走 `run.stop`，从编辑器页面发起时 `ui.run` 定向发回该页而不按活跃度选旧标签页；新增 `tools/e2e-play-button.mjs` 15 项（core 日志含脚本 build、`count('PlayerCharacter')`、`find('Player')`、`watches`、`build.id`、0 报错）与 core-server 单测；`pnpm check` 314 单测、e2e-product 39 / cross2 42 / shadow / gfx / render-settings / hades 86 全过；05 §9、10 §4.9、验收清单 3.12、README、进度.md 同步 |
| v1.18 | 2026-12-13 | AIGE-03 收尾：老项目 `design/workflow.json` 里的非法阶段名 `core` 不再把工作流重置回「立项」并报「stage 不是已知阶段」；`WorkflowService.read()` 用 `STAGE_ALIASES` 把 `stage` / `stages` 键 / `log` 的 `from` `to` 原地归一到 `core-gameplay`（只在内存归一，下一次 `workflow_update` 的 `save()` 落地），新模板单测之外补 `workflow-alias.test.ts` 3 项；重启旧 MCP / Core 进程后实测 `project_open` 返回 `shortcut`、`project_status` 的 `workflow.stage = core-gameplay` 且 `hints` 干净；`pnpm check` 313 单测、e2e-product 39 / e2e-cross2 42 / e2e-hades 86 全过；验收清单 3.11、10 §4.9、README、进度.md 同步 |
| v1.17 | 2026-12-13 | 用户给「引擎修改反馈-2026-12-13」（AIGE-01～07）后的引擎侧逐条处理：P0 `player.boot` 与 Web 构建统一走 `expandForRuntime` 展开预制体并拦未解析实例、产物场景不含 prefab 标记；P1 `Collider(auto)+Model` 的烘焙几何用模型包围盒（`navBoundsOf`，与运行时物理同语义）、两个模板非法阶段名 `core` → `core-gameplay`（加模板单测）、编辑器 RPC 无响应定位为 `nextFrames` 纯 rAF 在后台页面挂起并加 watchdog + WS ping/pong 心跳剔除僵尸连接 + `editor.stats.playing` 自愈 `running`；P2 模块级状态改挂 `World.runtimeData`（新增模块 lint 单测）、`project_open` 用 `ensureProjectShortcut` 幂等补建快捷方式、实现 `nav-reachable` 检查器（烘缓存新增 `islandBounds`，detail 给出起终点与连通区域）；`pnpm check` 308 单测、e2e-product/cross2/shadow/gfx/render-settings 全过；04 §6/§12.1、05 §3.0.3.1、08 §1.3、10 §4.9、验收清单 3.11、README、进度.md 同步 |
| v1.16 | 2026-12-13 | 用户反馈「GTAO 转动视角时模型侧面很多噪点」「接触阴影和 AO 应该可以共存」：核实 GTAONode 不做空间降噪（SSAONode 自带），接 three 的 `DenoiseNode` 并给可关的菜单开关（`?aodenoise=0` / `?aosamples=` A/B，高频能量 0.270 → 0.177）；接触阴影从 `AoMode` 的互斥选项改成独立布尔 `contact`，与 GTAO / SSAO 相乘叠加，全分辨率避免远处竖条纹；运行时 `post.ts` 同步（T3 `shadow.contact` 真正生效 + GTAO 降噪 + 时域抖动），`__aige.gfx().pipelineKey` 诊断；e2e-render-settings 加 2.5 节共存断言；Skills 0.13.5（tiers.md 同步）、04 §7.0、05 §3.0.5、10 §4.8/4.9、13、验收清单、README、进度.md 同步 |
| v1.15 | 2026-12-13 | 用户截图「点运行后，阴影有明显问题」：编辑视口与运行时是两套 SceneView / 相机 / 阴影灯；诊断加 `__aige.shadow().runtimeView`，逐档位 A/B 定位到自动档 T0 的单张阴影 `half` 塌到下限 4m —— `SceneView.fitShadows()` 用 `camera.position`（运行时主相机挂在实体节点下，是本地 0,0,0）减世界坐标焦点。改为 `updateWorldMatrix(true,false)` + `getWorldPosition()`（`play.ts` 同步更新父链），`half` 恢复 16.45m、橙色方块阴影出现；顺带把 04 §7.0 过时的编辑器 maxFar 公式与 T3 抗锯齿说明、05 §3.0.3 覆盖距离口径同步到内容驱动覆盖 / TRAA；`tools/e2e-shadow.mjs` 新增第 5 节点运行按世界坐标反算 `half`；04 §7、05 §3.0.2/3.0.3、验收清单、10 §4.9、进度.md 同步 |
| v1.14 | 2026-12-13 | 用户两张截图「远处阴影还是有问题」+ 渲染车道收尾：核实是 CSM 深度硬边界（`min(camera.far,maxFar)`）而非 texel，`maxFar` 改为内容最远深度 +8m、关闭 `fade`、默认关闭会让阴影整体消失的横向收紧（留 `?clip=1`）；编辑视口接入 GTAO / SSAO / 接触阴影 / FXAA / SMAA / Bloom 与 TRAA（`TRAANode` + velocity MRT，按用户确认开 TRAA 时临时关 MSAA），运行时 T3 档位 `aa:'taa'` 打通、不再降级 smaa；连续渲染做成通用条件；新增 `tools/e2e-render-settings.mjs`，e2e-shadow 加 fade / maxFar ≥ 内容最远深度断言；Skills 升 0.13.4（tiers.md 同步）；04/05/10/12/13/08、README、验收清单、进度.md 同步 |
| v1.13 | 2026-12-13 | 用户要求「增加编辑器相机移动速度控制」「新建项目目录下增加快捷图标」：05 §3.0.4 相机速度（对数滑块 0.25～400 m/s、±/重置、状态栏常显、`aige.flySpeed` 记忆、只作用于右键 WASDQE 飞行）；03 §3 / 08 §1.3 项目快捷方式（`createProjectShortcut()`、Windows `.lnk`、模板 gitignore、CLI/MCP 返回值）；新增 `tools/e2e-camspeed.mjs`、`tools/e2e-shortcut.mjs`、`shortcut.test.ts`；验收清单 3.8、根 README、进度.md 同步 |
| v1.12 | 2026-12-13 | 用户第三张截图「还是有亮线」：决定性对照 `?nb=0&sb=0` 零偏置亮线仍在、`?shadow=1024` 变细、`?shadow=2048` 基本消失，确认主因是**第一级阴影贴图 texel 太大**（512² 铺 67m，texel 0.1317m），不是偏置；`ShadowConfig` 加 `nearMapSize`，软件渲染只把第一级提到 2048²（texel 0.0329m）、其余级仍 512²，`syncDepth` 按每级实际 mapSize 算偏移，加 `?nearshadow=` 旋钮；`__aige.shadow().editor.levels` 增 mapSize、e2e-shadow 加第一级 texel ≤ 0.05m 断言；04 §7.0、05 §3.0.3、10 §4.9、README、验收清单 3.6/3.7、进度.md 同步 |
| v1.11 | 2026-12-13 | 用户刷新后反馈「底边亮线还在」：第一轮按 texel 自适应（`1 / 0.3`）系数仍偏大（CSM 第一级 texel 0.1317 是单张近距 texel 约 0.016 的 8 倍）；用 `?nb` / `?sb` 在用户实际相机下扫 5 组系数截图对比，取 `normalBias = 0.25 texel`、`bias = 0.1 texel 的归一化深度`，近距贴脸与 300m 远距均无亮线、无自阴影条纹；e2e-shadow 公式断言同步；04 §7.0、05 §3.0.3、10 §4.9、README、验收清单 3.6/3.7、进度.md 同步 |
| v1.10 | 2026-12-13 | 用户实测截图反馈「又出现漏光问题」：CSM 代理光沿用固定 `bias=-0.0005` / `normalBias=0.05`（且被 CSM 按级数放大），在编辑器 512² 下比按 texel 换算的值大 2～4 倍，阴影被推离物体、接触处出现亮边；改为每级按该级 texel 自适应（`normalBias = 1 texel`、`bias = 0.3 texel 的归一化深度`），贴脸特写复核无亮边也无自阴影条纹；`__aige.shadow().editor.levels` 诊断、e2e-shadow 加公式断言；04 §7.0、05 §3.0.3、10 §4.9、README、验收清单 3.6/3.7、进度.md 同步 |
| v1.9 | 2026-12-13 | 用户反馈「选择一个小物体，聚焦显示后再拉远，远处阴影会消失」：核实不是 CSM 没做好，而是当时编辑视口用单张自适应阴影且 `maxHalf=80` 硬上限；用户选择「编辑器接入 CSM 级联」后，Viewport 与 PlayRuntime 共用 `ShadowController`（各自实例），级数按后端适配（2 / 3 级）、覆盖距离随相机到焦点放大、低画质切档拆装代理光；`__aige.shadow()` 诊断、`tools/e2e-shadow.mjs` 验收；04 §7.0、05 §3.0.3、10 §4.9、12、验收清单 3.6/3.7、README、进度.md 同步 |
| v1.8 | 2026-12-13 | 用户反馈「正常画质的抗锯齿没了」：撤销软件渲染关 MSAA，固定 `antialias: true`（renderer.samples=4），删建渲染器前的 WebGL2 显卡探针和 `?msaa=` 诊断旋钮；`__aige.gfx()` 改用 `msaaSamples` 字段（原先读 `getContextAttributes().antialias` 恒 false 会误判）；05 §3.0.2、10 §4.9 gfx4、12、验收清单、进度.md 同步；e2e-gfx 断言两档都 samples=4 |
| v1.7 | 2026-12-13 | 用户确认移除「自动」档：画质只剩正常画质（默认）/ 低画质两档，后端适配完全由引擎按页面实际渲染器决定；05 §3.0.1/3.0.2、验收清单 3.6、README、12、13、aige-guide 同步；e2e-gfx 覆盖两档菜单与 ?gfx=auto 被忽略；Skills 0.13.3 |
| v1.6 | 2026-12-13 | 默认正常画质；正常画质帧率优化（静止按需渲染与画质档位解耦、软件渲染关 MSAA、阴影按后端 512²、交互期动态分辨率）；去掉「复制地址到浏览器打开」；05 §3.0.2 补测量口径（呈现帧率 vs 垂直同步、JS 耗时 vs 光栅化、真实显卡页面渲染器核实）；e2e-gfx 与 prof-gfx / prof-gpu；Skills 0.13.2 |
| v1.5 | 2026-12-13 | 画质可在「视口 ▾ → 画质」切自动 / 正常 / 低三档（立即生效、记在本机）；05 第 3.0 节重写、e2e-gfx、stats.gfxMode、Core hint 与 aige-guide 引导更新；Skills 0.13.1；修复验收清单和本表几处被合并挤在一起的表行 |
| v1.4 | 2026-12-13 | 按用户要求把总控进度记录纳入仓库：新增 docs/开发报告/进度.md 与 开发约定.md（本地 wt/ORCH.md 改为指针），文档目录索引补这两个入口；方便多人协作开发 |
| v1.3 | 2026-12-13 | 文档与进度同步：08 技能清单（0.13.0 / 6 个技能、42 个工具）、10 第 4.9 节当前状态与白天回归、12 风险状态、13 技能清单、验收清单准备项和已知限制、根 README 当前进度、01 决策 D18～D21、02 进程模型补联机服务器；功能提交 796c0f8，本条为文档同步提交 |
| v1.2 | 2026-12-13 | 下午四条车道：手机设备比例预览与触屏（07 第 15 节）、2D 补完（05/04/03/07）、多人联机（新增 15）、分享与发布（新增 16、07 第 16 节，project_share，MCP 42 个工具，Skills 0.13.0）；e2e-mobile / e2e-2d2 / e2e-net / e2e-share |
| v1.1 | 2026-12-13 | 项目放在会话工作空间：project_create 的 dir 必填（WorkBuddy 连接器不再固定项目目录），不允许放进引擎目录，project_open 用绝对路径（07 第 2.1 节）；新增 e2e-projectdir；Skills 0.8.0 |
| v1.0 | 2026-12-13 | M2～M5 一晚开发完成，待用户验收：脚本闭环、配表 / 校验 / 工作流 / 预制体、资产管线（预设、规范检查、优化 glb、KTX2）、大场景 / 地形 / 植被 / 导航、渲染管线和 T0～T3 档位、无头模拟 sim_run 和 perf_profile、编辑器扩展 API、13 个玩法模块、roguelike-hades 和 tower-defense 模板、第三人称示例、独立运行时、Web 构建、Electron 桌面版和安装包、新手引导、错误上报；MCP 19 → 38 个工具，Skills 0.7.0；最终回归 212 个单测 + 717 项 e2e 一轮全部通过；03～09、13 按实现更新；10 第 2、4 节写入完成状态、实测数字和已知限制；新增开发报告/ 和验收清单；12 更新风险状态 |
| v0.13 | 2026-12-12 | M2-1 脚本闭环设计稿（待确认）：04 第 13 节（SDK API、编译和热重载、lint、报错定位、验收用例）、07 第 8 节（script_check / run_input / run_eval，run_start / run_observe 变更）、新增 4 个错误码；aige-guide 标出还没有提供的工具和模板，Skills 0.4.0 |
| v0.12 | 2026-12-12 | M1 对话验收通过（10 第 1.1 节） |
| v0.11 | 2026-12-12 | 自定义连接器改名 shanque-aige（和插件连接器同名会被顶掉；插件连接器点“连接”报“尚未同步到本机”）；mcp-install 自动迁移旧名并显示信任状态；现阶段不要安装本地插件；Skills 0.3.1 |
| v0.10 | 2026-12-12 | 本地插件的连接器不会进入对话：新增 `tools/mcp-install.mjs`，用自定义 MCP 配置安装 aige（08 第 1.1 节）；aige-guide 缺少工具时按步骤引导安装；Skills 0.3.0、插件 0.3.0 |
| v0.9 | 2026-12-12 | 新机器复现环境并重跑全部自测（10 第 1.4 节）；界面测试去掉对旧机器私有素材的依赖；更新 M1 已知限制和进度 |
| v0.8 | 2026-12-11 | 阴影随视野自动适配（修复锯齿和漏光）；大纲：文件夹、显示/隐藏、打组/解组、拖动整理 |
| v0.7 | 2026-12-11 | 资源目录（文件夹树、新建、移动、重命名、删除到回收站，均可撤销）、右键菜单、MCP asset_manage |
| v0.6 | 2026-12-11 | 天光 6 方向独立控制（03 第 4.6.1 节）、层级 Shift 范围多选、模型缩略图 |
| v0.5 | 2026-12-11 | 验收反馈：G 游戏视图与视口设置菜单、天光方向跟随实体、颜色实时预览、模型材质槽（03 第 4.6.3 节）、贴图查看器 |
| v0.4 | 2026-12-11 | UE 式视口操作、选中描边、资产管理（06 第 1.1 节）、材质格式重写（03 第 4.6 节）、天光、MCP 增加到 18 个工具、Skills 0.2.0 |
| v0.3 | 2026-12-11 | M1 骨架：锁定依赖版本（02 第 7.1 节）、M1 进度和已知限制（10 第 1.1 节） |
| v0.2 | 2026-12-11 | 确定产品名；Q2～Q5 定案（内网试用、FBX 用 ufbx、支持集显和手机浏览器并做性能分档、默认写实）；新增材质格式、`perf_profile` 工具、PoC-3、第 13 篇 Skills 源码与版本校验 |
| v0.1 | 2026-12-11 | 根据方案讨论和 PoC-1 结果形成初版 |

- [17 · Web 服务与牧场模板](17-Web服务与牧场模板.md)：账号、存档、真实时间、浏览器扩展与部署。
