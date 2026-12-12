# world 车道开发报告（大场景、地形、植被、导航、样条与区域、任务系统、PoC-2）

分支 `wp-world`，2026-12-13。

## 1. 完成项

| 范围 | 状态 | 对应文档 | 说明 |
|---|---|---|---|
| 任务系统 | ✅ | 07 第 2、3.1 节 | `packages/editor-core/src/jobs.ts` JobManager（进度、说明、结果、错误、取消、互斥键、等待）；CoreServer.jobs；RPC job.status / job.cancel；MCP job_status；广播 job.changed |
| 大场景格式 | ✅ | 03 第 4.3 节 | scene.json + chunks/x_z.json + terrain/*.png + foliage/x_z.json；Core 内存合并、按块拆分写盘（只写变化的文件）、外部修改按哈希识别；listScenes 包含大场景 |
| 新建大场景 | ✅ | 07 第 3.1 节 | world_manage create（区块数、区块尺寸、初始起伏），info，configure（图层、植被类型、流式半径、导航参数，可撤销） |
| 地形数据和笔刷 | ✅ | 03 第 4.3 节、05 第 6 节 | 16 位 129×129 高度、2 张 RGBA 256×256 权重（8 层）；raise / lower / smooth / flatten / set / noise / paint / import；圆形、一笔（自动插值）、矩形区域；跨区块共用边缘一致 |
| terrain_edit | ✅ | 07 第 3.1 节 | 一批操作一个事务，可撤销；导入 8/16 位 PNG 高度图；地形改动后植被自动贴地 |
| 地形渲染和碰撞 | ✅ | 04 第 5、8 节 | 网格 LOD（1/2/4 倍步长 + 裙边），TSL 权重图混合材质（颜色或贴图），Rapier 高度场随区块增删 |
| 植被 | ✅（内置网格） | 04 第 8 节 | 6 种内置网格（近模/远模），按区块 InstancedMesh，fadeStart 之后按比例减少实例数，cullDistance 外隐藏，档位密度倍率 |
| foliage_scatter | ✅ | 07 第 3.1 节 | 密度、矩形/多边形区域、坡度、高度、图层权重、最小间距、缩放、种子；add / replace / erase；同种子可复现 |
| 流式加载 | ✅ | 04 第 8 节 | 编辑器和运行时按相机位置加载/卸载（滞回），每块顺序：地形 → 碰撞 → 静态物体 → 植被；常驻实体一直存在 |
| 导航 | ✅ | 04 第 6 节 | recast-navigation 0.44.0；TileCache（Tile 16m，区块 4×4 个）；Core Worker 烘焙，存 .aige/cache/nav；覆盖统计；运行时寻路、Crowd 代理、动态障碍；编辑器显示导航网格 |
| SDK | ✅ | 04 第 6 节 | `packages/sdk/src/navigation.ts`（navigation、regions），index.ts 加一行 |
| 样条、区域 | ✅ | 05 第 6 节 | Spline、RegionVolume 组件（新增字段类型 vec3list）；编辑器显示和拖动控制点；运行时区域进入/离开回调（并写入运行日志） |
| 编辑器工具 | ✅ | 05 第 6 节 | 工具栏“地形 / 植被 / 导航”，笔刷参数在弹出层（不进 Details），本地即时预览，松手一个事务 |
| PoC-2 | ✅（参考机） | 11 PoC-2 结果、10 第 2 节 | 256m 地形、19,729 株植被、3,000 个静态物体、50 个代理：WebGPU 和 WebGL2 都 ≥ 60fps |

## 2. 新增 / 修改的 MCP 工具

新增 5 个：world_manage、terrain_edit、foliage_scatter、navmesh_bake、job_status（`packages/mcp/src/tools/world.ts`、`tools/jobs.ts`）。现在共 24 个工具（M1 的 19 个 + 这 5 个；其他车道的工具合并后再加）。

新增 Core RPC（`packages/editor-core/src/handlers/world.ts`、`handlers/jobs.ts`）：world.create / info / configure、terrain.edit / get、foliage.scatter / get、navmesh.bake / get、job.status / cancel。

## 3. 测试结果

| 测试 | 结果 |
|---|---|
| `pnpm check` | 通过：类型检查、分层检查、vitest 9 个文件（新增 core/world 7 项、editor-core/world 6 项、runtime/world 1 项）、Skills 校验 |
| `node tools/e2e-world.mjs --root ../projects-world`（WebGPU） | **31/31 通过**：新建 4×4 大场景 → 配置流式半径 → terrain_edit（5 个操作一个事务）→ 非法图层被拒 → foliage_scatter 5 种 7,846 株 → scene_edit 45 个实体写进 12 个区块文件 → navmesh_bake（Worker，574ms，282 Tile，覆盖 93.2%）+ job_status 轮询 → 编辑器流式加载 13/16 块并截图 → 撤销/重做地形，编辑器收到 terrain.changed 刷新 → 运行：玩家落在地形上（高度场碰撞）、运行时流式 9 块、findPath 4 个路点、Crowd 代理向目标移动、区域进入事件 → 0 报错 |
| 同上 `--backend webgl2` | 全部通过 |
| `node tools/poc2-world.mjs` | 见 11 PoC-2 结果 |

## 4. 未完成

| 项 | 原因 / 缺什么 |
|---|---|
| 植被使用模型资产（FoliageType.model） | 字段和校验已有，运行时只画内置网格；需要从 AssetLibrary 的模型模板取网格做 InstancedMesh |
| 导航 Tile 随区块流式增删 | 现在 Play 开始时导入整张 TileCache（256m 约 290 Tile，没有压力）；更大的世界需要按区块 addTile / removeTile |
| 带 Collider 的静态物体随区块增删碰撞体 | 物理系统在 Play 开始时一次性创建（packages/runtime/src/physics.ts 归 M1 结构）；地形高度场已经流式 |
| 斜坡、噪声笔刷和坡度/高度过滤的界面 | MCP 已支持（terrain_edit noise、foliage_scatter slope/height），编辑器弹出层还没有对应控件 |
| 区域事件接入脚本事件系统 | 现在是回调（SDK regions.onEnter / onExit）+ 运行日志；scripts 车道的 events 完成后改为同时发出 aige.region.enter / exit |
| 静态物体合批 / 自动实例化 | PoC-2 里 3,000 个静态物体各占一个 Draw Call，是 P99 帧时间的主要来源 |
| T0/T1 真机测量 | 属于 PoC-3；这里只测了参考机，并按 T0 的植被密度 0.3 倍跑了一遍 |
| 地形贴图层的界面 | 图层贴图（layers[].texture）只能通过 world_manage configure 设置 |

## 5. 已知问题

- 大场景文件被外部修改、同时编辑器里有未写盘改动时，只记一条冲突问题，下一次写盘会覆盖磁盘版本（普通场景的“保留磁盘版本”流程没有用到大场景）。外部直接改 terrain/*.png、foliage/*.json 不会被 Core 重载。
- 地形改动后，相邻未改动区块的边缘法线不会重算，边缘可能有轻微的光照接缝。
- PoC-2 的帧时间是在和其他车道共用的机器上测的，有波动（同一配置 61～116 fps）。
- WebGPURenderer 的 info 在帧间清零，PoC 报告里的“Draw Call”用可见网格数代替。

## 6. 合并注意（改了哪些共享文件）

| 文件 | 改动 |
|---|---|
| packages/core/src/index.ts | 加一行 `export * from './world'` |
| packages/core/src/schema.ts | 新字段类型 `vec3list`（FieldKind、t.vec3List、validateField 一个 case）——scripts 车道也改这个文件（entityRef） |
| packages/editor-core/src/server.ts | import 3 行；`readonly jobs = new JobManager()`；stop() 里 cancelAll；buildMethods 末尾 `...jobHandlers(this), ...worldHandlers(this)` |
| packages/editor-core/src/project.ts | 大场景钩子：getScene / write / listScenes / onFileChanged（新方法 onLargeFileChanged）；flushHooks；notify()、touchScene()；undo/redo 支持 custom 事务；CoreEvent 增加通用事件类型 |
| packages/editor-core/src/history.ts | Txn.custom（自定义撤销/重做） |
| packages/editor-core/src/index.ts | 导出 jobs |
| packages/mcp/src/server.ts | import 2 行 + 注册 2 行 |
| packages/runtime/src/scene-view.ts | WorldStreamer 接入（load / upsert / remove / ready / dispose）、样条和区域的显示 |
| packages/runtime/src/play.ts | 物理系统存到变量后调用 attachWorldRuntime；stop() 释放——scripts 车道会重写这个文件，合并时保留这 3 处 |
| packages/runtime/src/index.ts、packages/sdk/src/index.ts | 各加一行 |
| packages/editor-ui：viewport.ts、main.tsx、App.tsx、panels.tsx、editor.css | 视口每帧更新流式、设置变化时更新、挂载笔刷；事件转发；工具栏组件；vec3list 显示 |
| tools/build.mjs | 新增 nav-worker 构建入口 |
| editor-core、runtime 的 package.json + pnpm-lock.yaml | recast-navigation 0.44.0 |
| docs | 03 第 4.3 节、04 第 5/6/7.1/8 节、05 第 6 节、07 第 3.1 节、11 PoC-2 结果 |

scene_manage（tables 车道）里的“新建大场景”可以直接调用 Core 的 `world.create`；sim_run、perf_profile、asset_import 用 `server.jobs.start(kind, label, fn, { key })`。

## 7. 验收步骤

1. `pnpm install && pnpm build && pnpm check`。
2. `node tools/e2e-world.mjs --root <测试目录>`，看到“全部通过”；截图在项目的 `.aige/e2e-world-editor.png`、`e2e-world-game.png`。
3. 手测：在对话里 `world_manage(action="create", name="wild", chunks=[4,4], noise={amount:5})` → 打开编辑器 → 工具栏“地形”拖动笔刷堆山、“绘制”刷图层 → Ctrl+Z 撤销 → `foliage_scatter` 刷树 → `navmesh_bake` + `job_status` → 工具栏“导航”查看导航网格 → ▶ 运行，相机移动时远处区块加载/卸载。
4. 性能：`node tools/poc2-world.mjs --root <测试目录>`（约 1 分钟），结果写到项目的 `.aige/poc2-report.json`。
