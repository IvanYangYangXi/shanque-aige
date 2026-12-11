---
name: aige-assets
description: 山雀-AI游戏编辑器（AIGE）的资源生成、导入和管理流程。在山雀项目里需要生成或导入图片、模型、音频，替换占位资源，排查资产检查问题，或者导入导出资源包时使用。不适用于 Unreal/UE 或其他引擎的资产工作。
agent_created: true
---

# 山雀 · 资源流程

如果当前会话里没有山雀的 MCP 工具（工具名包含 `project_status`），说明山雀编辑器未安装或未启动。处理方式：告诉用户“山雀编辑器尚未连接”，请用户先启动山雀（或安装后在 WorkBuddy 启用山雀插件），然后停止。**禁止**用手写项目文件来模拟编辑器操作。

## 生成和入库

| 资源 | 生成方式 | 入库方式 |
|---|---|---|
| 2D（图标、UI、贴图、概念图） | 宿主自带的生图能力 | `asset_import`（本机路径），或者保存到 `<项目>/assets/_inbox/`（1.5 秒后自动入库） |
| 3D 模型（glb / gltf / fbx / obj） | 用户自己的外部工具 | 请用户把文件拖进编辑器窗口；带外部贴图的模型要拖整个文件夹。也可以用 `asset_import` 导入本机路径 |
| 环境贴图（hdr / exr） | 外部下载或工具 | 同上，导入后作为天光贴图（见 aige-render-perf） |
| 音频 | 外部工具 | 同上 |

- 调用 `asset_import` 时**必须**带上 `source`（生成工具、提示词），方便以后按原提示词重新生成。
- 入库规则：散文件按类型放进 `assets/models`、`assets/textures`、`assets/hdri`、`assets/audio`；含模型的文件夹整体放进 `assets/models/<模型名>/`；重名自动加 `_1`、`_2`。
- 写实风格的贴图生成要求：PBR 贴图分开输出（BaseColor、Normal、ORM）；BaseColor 里不能烘焙光照和阴影。

## 导入之后

1. 用 `asset_search` 按类型或名称找到资产的 GUID。场景和材质里**只用 GUID 引用资产**（`a_` 开头），**禁止**写文件路径；类型不对或 GUID 不存在会被拒绝。
2. 模型的单位会自动换算成米（FBX 按文件里的单位设置，glTF 本身是米，OBJ 按米）。放进场景后用 `editor_view(screenshot=true)` 确认尺寸；尺寸或轴心不对时，用 `asset_update_meta` 改 `import.scale` / `import.pivot`（可撤销），**禁止**通过缩放场景里的实体来掩盖。
3. 用 `asset_info` 查看 meta 和“被谁引用”。

## 整理、移动和删除

- 用 `asset_manage`：`folders` 查看目录，`mkdir` 新建文件夹，`move` 移动，`rename` 重命名。都可撤销，GUID 不变，场景引用不受影响。**禁止**直接在文件系统里移动或删除资产文件。
- 按用途建文件夹（例如 `assets/characters/hero`），导入时用 `asset_import` 的 `dir` 直接放进去。
- 移动带外部贴图的模型时，移动整个模型文件夹，不要单独移动模型文件。
- 删除：先 `asset_manage(action="delete", dry_run=true)` 查看会失效的引用，**把引用列给用户并得到同意**后，再带 `confirm=true` 执行。删除可以用 `editor_undo` 撤销。
