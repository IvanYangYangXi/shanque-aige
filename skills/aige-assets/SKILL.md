---
name: aige-assets
description: 山雀-AI游戏编辑器（AIGE）的资源生成、导入和管理流程。在山雀项目里需要生成或导入图片、模型、音频，选择导入预设，替换占位资源，排查资产规范检查问题，整理、打标签、导出资源，或者导入导出 .aigepack 资源包时使用。不适用于 Unreal/UE 或其他引擎的资产工作。
agent_created: true
---

# 山雀 · 资源流程

如果当前会话里没有山雀的 MCP 工具（工具名包含 `project_status`），说明山雀的连接器没有装好或没有启动。处理方式：告诉用户“山雀编辑器尚未连接”，请用户先按 aige-guide 技能第 0 节装好 shanque-aige 连接器并新开对话，然后停止。**禁止**用手写项目文件来模拟编辑器操作。

## 1. 生成和入库

| 资源 | 生成方式 | 入库方式 |
|---|---|---|
| 2D（图标、UI、贴图、概念图） | 宿主自带的生图能力 | `asset_import`（本机路径，带 source），或保存到 `<项目>/assets/_inbox/`（1.5 秒后自动入库） |
| 3D 模型（glb / gltf / fbx / obj） | 用户自己的外部工具 | 请用户把文件拖进编辑器窗口（带外部贴图的拖整个文件夹），或 `asset_import` 导入本机路径 |
| 环境贴图（hdr / exr） | 外部下载或工具 | 同上，导入后作为天光贴图（见 aige-render-perf） |
| 音频（wav / ogg / mp3） | 外部工具 | 同上 |

- 生成的资源调用 `asset_import` 时**必须**带 `source`（`kind: "generated"`、tool、prompt，可选 model、seed），方便以后按原提示词重新生成；`asset_search(source="generated")` 可以找回来。
- 写实风格的贴图：PBR 贴图分开输出（BaseColor、Normal、ORM）；BaseColor 里不能烘焙光照和阴影。
- `wait: true` 时等规范检查和产物生成完再返回（批量导入时只在最后一个文件上等，或之后用 `asset_info` 查看）。

## 2. 导入预设

预设决定目标目录、尺寸规范化、轴心、朝向和检查规则。推断顺序：`asset_import` 的 `preset` 参数 → `_inbox/<预设名>/` 子目录 → 文件名前缀 → 内容（带骨骼 → character）。都不命中时按类型放进 `assets/models`、`assets/textures`、`assets/hdri`、`assets/audio`，用默认规则检查。

| 预设 | 前缀 | 目录 | 规范化 | 默认检查 |
|---|---|---|---|---|
| character | ch_、char_、chr_ | assets/characters | 高度 1.8m，底部中心，转 180° 面朝 -Z | 面数 ≤ 20k，骨骼 ≤ 75，贴图 ≤ 2048 |
| building | bld_、building_ | assets/buildings | 水平最大边按 1m 网格取整，底部中心 | 面数 ≤ 50k |
| prop | prop_ | assets/props | 保持原样，底部中心 | 面数 ≤ 5k，贴图 ≤ 1024 |
| tile | tile_ | assets/tiles | 水平最大边缩放到网格尺寸，底部角点 | 面数 ≤ 2k |
| foliage | fol_、tree_、grass_ | assets/foliage | 保持原样，底部中心 | 面数 ≤ 1.5k，需要 LOD |
| sprite | spr_、sprite_ | assets/sprites | — | 必须 2 的幂，≤ 2048 |
| ui | ui_ | assets/ui | — | ≤ 2048 |

- 数值以项目的 `assets/presets.json`（预设）和 `assets/rules.json`（前缀、规则、命名、包围盒）为准；用 `asset_manage(action="presets")` 查看当前生效的预设和规则。这两个文件可以直接编辑（改完立即生效，已入库资产要 `reimport` 才按新规则重新检查）。
- 生成资源时就按前缀命名（例如 `prop_barrel.glb`），导入后自动进对应目录。

## 3. 规范检查和产物

入库后立即可用；后台做规范检查并生成产物，运行时自动换成产物。

- 检查结果在 `asset_info` 的 `validation`（status：pass / warn / fail / unchecked，items 每项有 code、level、message、fix）。汇总用 `asset_manage(action="validate")`（`recheck: true` 全部重新检查），筛选用 `asset_search(status="fail")`。

| code | 级别 | 常见修法 |
|---|---|---|
| faces | fail | 设置 `import.lod` 后重新导入，或请用户在 DCC 里减面 |
| bones | fail | 请用户减骨骼 |
| parse | fail | 文件损坏或格式不支持，请用户重新导出 |
| pot | sprite 为 fail，其他 warn | 缩放到 2 的幂后重新导入 |
| zeroScale / negativeScale | fail / warn | 请用户在 DCC 里应用变换 |
| materials、textureSize | warn | 合并材质；贴图由 KTX2 产物自动缩小，或设 `import.texture.maxSize` |
| bounds | warn | 单位错了：`import.scale` 设为 0.01 等，或换一个带规范化的预设 |
| naming | warn | 按建议名 `asset_manage(action="rename")` |
| duration / channels | fail / warn | 音频时长为 0 / 声道数 > 2 |

- fail 的资产可以在编辑器里用，但会让工作流的“资产检查没有 fail”不通过。先按 fix 修，再放进场景。
- 产物（`asset_info` 的 `artifacts`）：模型生成优化 glb + LOD（FBX / OBJ 先转成 glb）；png / jpg 贴图生成多个尺寸的 KTX2（颜色 ETC1S，法线 UASTC），运行时按档位贴图上限挑选。改导入设置后产物自动重新生成。
- 还没有提供的：webp / hdr / exr 和 glb 内嵌贴图不生成 KTX2（用原图）；音频不转码（保留原文件）；带骨骼的 FBX 产物只有静态网格（运行时仍用源文件）。遇到这些不要自己转换，照常使用。

## 4. 导入之后

1. 用 `asset_search`（type、query、tag、preset、status、unused）找到资产的 GUID。场景、材质、配表里**只用 GUID 引用资产**（`a_` 开头），**禁止**写文件路径；类型不对或 GUID 不存在会被拒绝。
2. 模型单位自动换算成米。放进场景后用 `editor_view(screenshot=true)` 确认尺寸和朝向；不对时用 `asset_update_meta` 改 `import.scale`、`import.pivot`（bottom-center / center / bottom-corner / origin）、`import.rotationY`、`import.normalize`（`{ mode: "height" | "grid" | "fit", value }` 或 null），**禁止**通过缩放场景里的实体来掩盖。整类问题改预设：`asset_update_meta` 的 `preset`。
3. `asset_info` 查看 meta、动画片段（`animations`）、音频信息、产物、`usedBy`（被谁引用）和 `uses`（引用了谁）；模型还有 `model.slots`（材质槽，需要编辑器页面打开）。
4. 贴图压缩和 LOD：`asset_update_meta` 设 `import.texture.maxSize`、`import.texture.compress`（ktx2-etc1s / ktx2-uastc / none）、`import.texture.normalMap`、`import.lod`（例如 `[1, 0.5, 0.2]`）。

## 5. 整理、批量操作和删除

`asset_manage` 的写操作都可撤销，GUID 不变，场景引用不受影响。**禁止**直接在文件系统里移动或删除资产文件。

| action | 用途 |
|---|---|
| folders / mkdir / move / rename | 查看目录、新建文件夹、移动、重命名；带外部贴图的模型移动整个模型文件夹 |
| tag | 打标签（`add` / `remove` / `set`）；`asset_search(tag=…)` 按标签找 |
| reimport | 重新检查并重新生成产物（不改设置） |
| preset | 批量改预设并重新导入：先 `dry_run: true`，用户同意后 `confirm: true` |
| export | 导出处理后的 glb / 原图和 KTX2 到 `to`（默认 build/exports） |
| pack_export | 把 items 连同依赖（材质的贴图、模型的默认材质）打成 `.aigepack`（默认 build/packs/） |
| pack_import | 导入 `.aigepack`（`file`）：先 `dry_run: true` 看冲突；`on_conflict`：keep-both（换新 GUID 并改写引用）/ skip / overwrite（需要 confirm） |
| presets / validate | 查看预设和规则 / 汇总检查结果 |
| delete | 先 `dry_run: true` 查看会失效的引用，**把引用列给用户并得到同意**后带 `confirm: true`；文件进 `.aige/trash`，可以 `editor_undo` 撤销 |

- 清理没用的资源：`asset_search(unused=true)` 列出没有被场景、配表、预制体、脚本、材质引用的资产，列给用户确认后再删。