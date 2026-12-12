# 渲染车道开发报告（render）

> 分支 wp-render ｜ 2026-12-13 ｜ 范围：渲染、性能档位、2.5D 通用能力、运行时通用模块、Play 调试、帧时间采集

## 1. 完成项

| 项 | 对应文档 | 状态 | 说明 |
|---|---|---|---|
| 运行时渲染管线 | 04 第 7、7.0 节 | ✅ | CSM（T1～T3 为 2/3/4 级）、GTAO（T2 半分辨率、T3 全分辨率）、Bloom（低/中/高）、ACES、FXAA/SMAA、高亮描边；WebGPU 和 WebGL2 都通过 |
| 实例化合批、LOD、视锥剔除 | 04 第 7.0 节 | ✅ | 静态基础形体自动合批（e2e：40 个立方体 → 1 批）；曲面基础形体 3 级 LOD；模型 `_LODn` 网格切换；按档位 LOD 偏移 |
| 性能档位 | 04 第 7.1 节 | ✅ | 档位表来自 tiers.md；首次运行检测（后端、GPU 名、内存、触屏 + 1.5 秒基准）并保存；动态分辨率；连续 5 秒低于目标 80% 降一档并提示；玩家/脚本可改；当前档位接口 `perf.tier() / settings() / onTierChange` |
| 2.5D 通用能力 | 04 第 7.3 节 | ✅ | CameraFollow（俯视：俯仰可配、沿瞄准方向前移；第三人称：右键/脚本旋转、防穿墙）、遮挡物淡出、Highlight 描边（可闪烁）、相机震动 |
| 动画 | 04 第 9.1 节 | ✅ | Animator 组件 + defineAnimGraph：状态机、参数、条件过渡、exitTime、淡入淡出、一维混合、动画事件、可选根运动；逻辑在 core（无头可用） |
| 音频 | 04 第 9.1 节 | ✅ | WebAudio，Master/Music/SFX/UI 总线，AudioSource 组件（3D 音源，听者跟随游戏相机），`audio.play` |
| 游戏 UI | 04 第 9.1 节 | ✅ | DOM 覆盖层：数值条（HudBar 组件 + `ui.bar`）、ActionBar、选择卡片、对话框、文字、提示 |
| 存档 | 04 第 9.1 节 | ✅ | `save.get/set/delete/list`，Web 用 IndexedDB（按项目分前缀） |
| 物理查询 | 04 第 5、9.1 节 | ✅ | raycast、overlapSphere/Box、CharacterController（Rapier 运动学：滑墙、上台阶、贴地、重力）、setPosition |
| 场景切换 | 04 第 9.1 节 | ✅ | `scene.load / teleport / onLoaded`、SpawnPoint、Portal（跨场景或场景内传送，keep 实体带过去） |
| Play 调试 | 05 第 9 节 | ✅ | 调试栏：暂停、单步、倍速、碰撞体/触发区可视化、档位、帧统计；MCP run_control |
| 帧时间进 run_observe | 05 第 9 节、07 第 10.2 节 | ✅ | run_observe 运行中返回 frameTime |
| perf_profile 采集接口 | 04 第 9.2 节 | ✅ | `PlayRuntime.report() / profile()`，Core RPC `run.perf`；按实体/材质/贴图归因 |

## 2. 新增 / 修改的 MCP 工具和 RPC

| 名称 | 类型 | 说明 |
|---|---|---|
| run_control | 新 MCP 工具（共 20 个） | pause / step / timeScale / colliders / triggers / tier |
| run_observe | 变更 | 运行中多返回 frameTime |
| run.control、run.perf | 新 Core RPC | `editor-core/src/handlers/render.ts` |
| ui.runControl、ui.perf | 编辑器页面处理 | `editor-ui/src/play-debug.tsx` |

新组件（内置，sdk_docs 自动列出）：CameraFollow、Highlight、AudioSource、Animator、CharacterController、SpawnPoint、Portal、HudBar。

## 3. 测试结果

| 测试 | 结果 |
|---|---|
| `pnpm check` | ✅ 类型检查、分层检查（7 个包）、51 个测试（新增 13 个：档位检测 / 基准降档 / 档位表 / 动态分辨率 / 自动降档 / 帧时间统计 / 射线和重叠 / 角色控制器 / 服务注入；动画图 4 个）、Skills 校验 |
| `node tools/e2e-render.mjs` | ✅ **86 项全部通过**（WebGPU 和 WebGL2 各一遍；真实 MCP stdio + Playwright 本机 Edge 无头） |

e2e 覆盖：导入带 2 个动画片段的 glb 和 wav；scene_edit 新组件通过校验；运行截图；frameTime（WebGPU 实测约 46fps 无头、DC 101、3.7 万三角形）；合批 1 批 40 实例；墙被淡出；描边；HudBar；Animator 播放；AudioSource 播放；T3/T2/T1/T0 切换后阴影级数 4/3/2/1、AO full/half/off/off；恢复自动档位；暂停帧号不变、单步 5 帧、调试栏单步按钮、2 倍速；非法参数被拒；碰撞体 50 个、触发区 2 个；ui 动作栏/卡片/对话框回调；IndexedDB 读写；raycast/move/overlap；animation state/clips；音频总线；teleport；相机跟随；切换到第二个场景（第三人称相机在身后、orbit 90° 到侧面）；走进 Portal 回主场景并带上 Hero；日志 0 报错；性能归因；停止后 UI 移除、编辑数据未变；页面 0 报错。截图在测试项目的 `.aige/e2e-render/`。

## 4. 未完成

| 项 | 原因 / 缺什么 |
|---|---|
| T3 的 TAA、接触阴影、SSR、体积雾 | TAA 需要速度缓冲（MRT velocity）和抖动投影，时间不够，T3 先用 SMAA；接触阴影、SSR、体积雾没做 |
| 模型自动减面 LOD | 运行时只认模型里的 `_LODn` 网格；自动生成 LOD 网格属于资产管线（meshoptimizer） |
| 模型合批 | 只合批基础形体；模型实例化要按网格拆分，留给植被/流式（world 车道）一起做 |
| 多颜色高亮 | OutlineNode 只有一种颜色，同一帧共用第一个高亮的颜色 |
| 自动降档的端到端测试 | 真机上不好稳定制造“持续 5 秒掉帧”，只有单测（模拟帧时间）覆盖 |
| sdk_docs 的运行时 API 文档 | sdk_docs 的 topic 枚举由 scripts 车道改（topic=sdk）；运行时 API 已写在 04 第 9.1 节，合并时把它并进 topic=sdk |
| 桌面版文件存档、手柄/触屏输入、导航网格可视化 | 分别属于 product、scripts、world 车道 |

## 5. 已知问题

- WebGPU 着色器异步编译期间被跳过的对象不计入 Draw Call，刚开始运行的 1～2 秒统计偏低。
- CSM 只作用于第一盏投射阴影的平行光；其他投射阴影的平行光仍是单张阴影。
- 遮挡物淡出用混合透明（不写深度），T2/T3 开 GTAO 时被淡出的物体看起来偏暗。
- 角色控制器 `physics.move` 每个固定步应只调用一次（同一步内第二次调用用的是步前的碰撞体位置）。
- Rapier 射线和重叠查询在第一个物理步之前返回空。

## 6. 共享文件改动（合并时注意）

| 文件 | 改动 |
|---|---|
| packages/core/src/index.ts | 末尾加 3 行 export（runtime-components、anim-graph、services） |
| packages/sdk/src/index.ts | 末尾加 1 行 `export * from './runtime'`（导出 audio、ui、save、physics、scene、animation、camera、perf、defineAnimGraph 和新组件） |
| packages/runtime/src/play.ts | 加 `physics` 字段保存物理系统；fitShadows 加 maxHalf 参数 |
| packages/runtime/src/physics.ts | 扩展：碰撞体 → 实体映射、查询 API、角色控制器（原有行为不变） |
| packages/runtime/src/assets.ts | glTF 加载时保留 animations（1 行） |
| packages/runtime/src/scene-view.ts | fitShadows 加 maxHalf 参数 |
| packages/editor-core/src/server.ts | import + buildMethods 末尾 1 行合并 renderHandlers；run.observe 加 frameTime（3 行） |
| packages/mcp/src/server.ts | import + 1 行 registerRenderTools |
| packages/editor-ui/src/viewport.ts | Play 改用 PlayRuntime（`playRt`，保留 `play` getter 返回 PlaySession）；PlayRuntimeOptions 继承 PlayOptions，scripts 车道给 PlaySession.start 加的参数可以原样传进去 |
| packages/editor-ui/src/App.tsx、main.tsx | 调试栏、loadScene 回调、注册 ui.runControl / ui.perf（各 2～3 行） |

## 7. 验收步骤

1. `pnpm install && pnpm build && pnpm check`。
2. `node tools/e2e-render.mjs`（默认项目目录 `wt/projects-render/`，可加 `--headed` 看过程），应输出“全部通过（86 项）”。
3. 手测：打开测试项目的编辑器地址 → 运行 → 顶部调试栏试暂停、单步、倍速、碰撞体、档位；地址加 `&backend=webgl2` 再试一遍；加 `&tier=T0` 看低档画面。
