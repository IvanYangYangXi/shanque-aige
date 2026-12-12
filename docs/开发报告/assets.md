# 开发报告：资产管线（车道 assets，分支 wp-assets）

范围：docs/06 全部未完成项 + docs/04 第 7.2 节材质降级。设计和最终实现已写回 06（第 1.1、3、4、5、6、8 节）、03 第 4.4 节、04 第 7.2 节、07 第 3 节。

## 完成项

| 文档章节 | 内容 | 主要代码 |
|---|---|---|
| 06 §3 | 导入预设（7 个默认）和规则（assets/presets.json、assets/rules.json 覆盖）；Inbox 流水线：识别类型 → 推断预设（参数 > _inbox/<预设>/ > 文件名前缀 > 带骨骼）→ 规范化设置（高度 1.8m / 1m 网格 / 网格尺寸、轴心含 bottom-corner、朝向 rotationY）→ 移到预设目录 → meta → 后台规范检查和产物 → assets.changed 带 imported | editor-core/src/pipeline/presets.ts、assets.ts（processInbox） |
| 06 §4 | 规范检查：面数、骨骼、材质数、贴图尺寸 / 2 的幂（含模型内嵌贴图）、零/负缩放、包围盒异常、命名、解析失败、音频；写 meta.validation（结构化 items + fix + stats + key），资源浏览器角标；导出 `validateAssets()` 给 project_validate | pipeline/pipeline.ts |
| 06 §2、§8 | 产物：优化 glb（dedup、prune、meshopt 简化出 LOD、meshopt 压缩+量化）；FBX/OBJ 在 Core 里转 glb；KTX2（ktx2-encoder wasm，worker 线程；颜色 ETC1S、法线 UASTC+Zstd，带 mip，多个尺寸）；缓存键 = 源文件 + 导入设置 | asset-convert/src/model.ts、pipeline/ktx2.ts |
| 04 §7.2 | 运行时优先加载产物（MeshoptDecoder、THREE.LOD、KTX2Loader），按档位贴图上限选 KTX2，材质按档位去掉特性/贴图槽（规则表 TIER_MATERIAL_RULES + 材质 tiers 覆盖），`AssetLibrary.setTier()`，编辑器 `?tier=T0` | core/src/asset.ts、runtime/src/assets.ts、materials.ts |
| 06 §2 | 音频：wav / ogg（Vorbis、Opus）/ mp3 时长、声道、采样率写进 meta.audio，资源属性里试听；动画片段统一命名写进 meta.animations | asset-convert/src/media.ts |
| 06 §5 | 资源浏览器：网格/列表、类型/状态/来源/标签筛选、未使用、全文搜索（名称/标签/提示词）、角标、Ctrl 多选批量（打标签、改预设、重新导入、移动、导出资源包）、资源属性（检查结果、预设、标签、动画、音频、产物、引用了谁）、3D 预览（旋转、线框、UV、骨骼） | editor-ui/src/asset-extras.tsx |
| 06 §6 | 导出单个资产；.aigepack 导出（含依赖）/导入（keep-both 改写 GUID 引用、overwrite 需 confirm、skip；dry_run；一个可撤销的文件事务） | pipeline/pack.ts |

## MCP 工具变更（工具总数不变）

资产工具从 server.ts 移到 `packages/mcp/src/tools/assets.ts`（server.ts 只留一行注册）：

| 工具 | 变更 |
|---|---|
| asset_search | 新增 status（pass/warn/fail/unchecked，可多选）、tag、source、preset、unused；全文匹配名称、标签、提示词、原文件名 |
| asset_import | 新增 preset、wait；source 可带 model、seed |
| asset_info | 新增 uses（引用了谁），返回 validation、animations、audio、artifacts |
| asset_update_meta | 新增 preset、import.rotationY / normalize / lod / texture.*、pivot=bottom-corner |
| asset_manage | 新增 reimport、preset（dry_run + confirm）、tag、export、pack_export、pack_import（dry_run，overwrite 需 confirm）、presets、validate |

新增 Core RPC（handlers/assets.ts）：asset.refs、asset.unused、asset.presets、asset.pipeline、asset.validate、asset.waitIdle、asset.reimport、asset.tag、asset.export、asset.packExport、asset.packImport；asset.list、asset.import 被覆盖为新实现。Core HTTP 新增 `/cache/<guid>/<文件>`。

## 测试结果

- `pnpm check`：类型检查、分层检查、vitest 6 个文件 42 项（新增 pipeline.test.ts 4 项）、Skills 校验，全部通过。
- `node tools/e2e-assets-pipeline.mjs --root wt/projects-assets`（真实 MCP stdio + Playwright/Edge WebGPU）：**34/34 通过**。
  - glb 放进 _inbox → 入库 1747 ms → scene_edit 放置并在页面里加载完成 **1765 ms**（目标 < 5 秒）
  - 预设推断（前缀、_inbox/tile/、带骨骼）、fail（面数、sprite 非 2 的幂）/ warn（非 2 的幂 + 命名）、音频元数据、动画命名
  - 产物：优化 glb + 2 级 LOD、KTX2 3 个尺寸（ETC1S）、法线 UASTC；页面实际从产物加载（artifactModels=2、有 LOD），KTX2 按档位 T2→1500、T0→1024
  - 未使用资产；pack 导出 → 另一个项目导入（dry_run、无冲突导入、GUID 冲突、overwrite 需 confirm、keep-both 改写引用）
  - 打标签、改预设并重新导入（fail → pass）、导出单个资产
  - 资源浏览器：按“不合格”筛选和角标、3D 预览（线框 + UV）、列表视图 + 来源筛选；编辑器日志 0 报错
- 测试素材全部程序化生成：`tools/make-pipeline-assets.mjs`（球体 glb 可控面数/骨骼/动画、png、wav、ogg/mp3 文件头）。
- 旧的 e2e-assets.mjs、ui-smoke.mjs 本车道没有重跑（需要外部素材目录 / 较长时间）；资源浏览器改动保留了它们用到的选择器（.tile、.tile-name、.asset-grid、.tile.folder）。

## 未完成 / 与文档的差异

| 项 | 原因 / 缺什么 |
|---|---|
| FBX 用 ufbx 转 glTF（D14） | 没有可用的 ufbx wasm 包；改用 three 的 FBXLoader 在 Node 里解析。带骨骼的 FBX 产物只有绑定姿势的静态网格（artifacts.runtime=false，运行时仍用源文件） |
| 音频转码成 ogg/mp3 | 没有找到可在 Node 里跑、体积合适的编码器；保留原文件（浏览器能直接播放 wav/ogg/mp3） |
| webp / hdr / exr 的 KTX2 | webp 在 Node 里没有纯 JS 解码器；Basis 的 UASTC HDR 没接入。保留原图 |
| glb 内嵌贴图转 KTX2 | 没做（需要 KHR_texture_basisu 改写）；内嵌贴图仍是 png/jpg |
| 动画片段“拆分” | 只做了统一命名并写进 meta；片段没有拆成单独文件（运行时按名字取片段即可） |
| 缩略图按游戏相机角度渲染 | 没改，仍是固定角度 |
| 档位自动检测 | 属于 render 车道；本车道只提供 `AssetLibrary.setTier()` 和 `TIER_MATERIAL_RULES` |

## 已知问题

- 流水线写 meta.validation 不进撤销历史；用户撤销 asset_update_meta 时 meta 会回到修改前的文本（含旧的 validation），随后流水线按 key 自动重新检查。
- “未使用”是全文查 GUID（场景、配表、预制体、脚本、材质、模型默认材质），注释里提到的 GUID 也算“使用”。
- KTX2 编码 2048 的 ETC1S 约数秒；大量贴图首次导入时产物会延后出现（期间用原图）。

## 合并时注意的共享文件

- `tools/check-layers.mjs`：ALLOW 新增 `asset-convert`，editor-core 允许依赖 asset-convert。
- `tools/build.mjs`：Node 打包加了替换 sharp 的插件；UI 打包复制 three 的 basis 转码器到 dist/basis。
- `packages/mcp/src/server.ts`：删除资产工具块，改为 `registerAssetTools(...)` 一行。
- `packages/editor-core/src/server.ts`：方法表合并 `assetPipelineMethods`、流水线日志、`/cache/` 路由（3 处小改）。
- `packages/editor-core/src/project.ts`：fileTxn / fsTxn 改为 public；updateMeta 支持新导入设置。
- `packages/editor-core/src/assets.ts`：processInbox 重写、refreshFile 挂产物和流水线。
- `packages/core/src/asset.ts`（类型扩展、档位规则）、`packages/runtime/src/assets.ts`、`materials.ts`、`packages/editor-ui/src/viewport.ts`（cacheUrl、useRenderer、?tier）、`store.ts`、`assets-panel.tsx`、`editor.css`。
- 新依赖（精确版本）：@gltf-transform/core/functions/extensions 4.5.1、meshoptimizer 1.3.0、three 0.187.0、pngjs 7.0.0、jpeg-js 0.4.4（asset-convert）；fflate 0.8.4、ktx2-encoder 0.6.0（editor-core，cli 也依赖 ktx2-encoder：打包后从 cli 解析 wasm）。

## 给用户的验收步骤

1. `pnpm install && pnpm build`。
2. `node tools/e2e-assets-pipeline.mjs --root <测试目录>`：应输出 34/34 通过，第 1 步计时 < 5 秒。
3. 在编辑器里：把一个 `prop_xxx.glb` 拖进项目的 `assets/_inbox/`，约 2 秒后出现在 assets/props/，缩略图右上角有检查角标；选中看资源属性里的“规范检查”“产物”，点“3D 预览…”切换线框 / UV / 骨骼。
4. 资源浏览器工具栏选“✕ 不合格”或勾“未使用”；Ctrl+点击多选，试“打标签… / 改预设…”，Ctrl+Z 可撤销。
5. 对话里让 agent：asset_manage(action="pack_export") 导出一个材质，再到另一个项目 pack_import（先 dry_run）。
6. 地址栏加 `&tier=T0` 打开编辑器，贴图按 1024 上限加载（KTX2 产物）。
