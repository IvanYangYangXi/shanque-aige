---
name: aige-render-perf
description: 山雀-AI游戏编辑器（AIGE）的写实渲染、材质制作和性能分档（T0 手机、T1 集显、T2 主流独显、T3 高端）流程。在山雀项目里新建或修改材质、灯光、后处理、植被密度，排查卡顿，或者需要保证游戏在集显和手机浏览器上流畅运行时使用。不适用于 Unreal/UE 材质。
agent_created: true
---

# 山雀 · 写实渲染与性能分档

如果当前会话里没有山雀的 MCP 工具（工具名包含 `project_status`），说明山雀编辑器未安装或未启动。处理方式：告诉用户“山雀编辑器尚未连接”，请用户先启动山雀（或安装后在 WorkBuddy 启用山雀插件），然后停止。**禁止**用手写项目文件来模拟编辑器操作。

## 原则

- 默认是写实风格：PBR 金属度/粗糙度工作流、IBL 环境光、级联阴影、AO、ACES 色调映射。
- 游戏必须同时支持 T0（手机浏览器）、T1（集显）、T2（主流独显）、T3（高端）四个档位。运行时自动检测档位，并会动态调整分辨率。
- **只做一份材质**，低档位由引擎按功能自动降级；只有自动降级效果不对时，才在材质的 `tiers` 字段里写覆盖。**禁止**为不同档位复制多份材质。

## 制作材质

1. 先调用 `sdk_docs(topic="materials")` 读材质格式。材质参考 Blender 的 Principled BSDF：固定参数（基础色、金属度、粗糙度、自发光、不透明度、法线强度、AO 强度），每个参数可以接一张贴图，所有贴图共用一个 UV 映射（平铺、偏移、旋转）。
2. 用 `material_create` 新建、`material_edit` 修改（会校验，并记入撤销历史）。**禁止**手写材质 JSON 来绕过校验。
3. 贴图按 aige-assets 技能入库后，把 GUID 填进 `textures.<贴图槽>`。优先用 ORM 打包贴图（R=AO，G=粗糙度，B=金属度），减少采样次数；`orm` 和 `roughness` / `metallic` / `ao` 单独贴图只能二选一。
4. 透明模式 `alpha.mode`：
   - `opaque`：默认；
   - `mask`：按 `cutoff` 裁剪（树叶、栅栏）；
   - `dither`：抖动半透，不排序、写深度，用于遮挡淡出、渐隐、半透幽灵等，优先选它；
   - `blend`：真半透，开销大且有排序问题，只用于玻璃、水面这类必须真半透的情况。
5. 游戏常用效果作为材质特性写在 `features` 对象里，例如菲涅尔描边：`material_edit` 设置 `features.rim.enabled = true`，需要闪烁时再设置 `features.rim.flash = true`（受击、可交互、锁定提示）。
6. 赋给物体：白盒用 `scene_edit` 设置 `components.Primitive.material`。模型先用 `asset_info` 看 `model.slots`（槽名、自带材质和贴图），再按需求选：所有实例都换 → `asset_update_meta` 设置 `materials.<槽名>`；只换这一个实例的某个槽 → `scene_edit` 设置 `components.Model.slots.<槽名>`；整个模型换成一种材质 → `components.Model.material`。
7. 各档位的贴图上限、自动降级规则和性能预算见 `references/tiers.md`。

## 环境光和反射（天光）

- 金属和光滑表面反射的是天光（`SkyLight` 组件）。场景里没有天光时，金属会发黑。
- `mode = colors`：用上、下、东、西、南、北 6 个方向的颜色生成环境光，开销最低，默认用这个。
- 6 个方向各自独立：颜色 `up`/`down`/`east`/`west`/`south`/`north`，强度 `<方向>Intensity`，朝向 `<方向>Dir = [方位角, 仰角]`（方位角 0 北、90 东、180 南、270 西）。要让暖光从西南低角度照来，就把某个方向的 Dir 设成 `[225, 15]` 并调高它的强度，不要靠旋转天光实体（实体旋转不影响天光）。`sharpness` 控制方向之间的过渡。
- `mode = texture`：用 hdr / exr 全景图（按 aige-assets 技能导入后填 `texture` 的 GUID），效果更真实；需要天空背景时设置 `background = true`。
- 用户没有指定时选 colors；用户要写实天空或有 HDR 素材时选 texture。

## 改完之后必须验证

0. 先用 `editor_view(screenshot=true)` 截图确认画面效果。如果当前会话里没有 `perf_profile` 工具（M2 才提供），告诉用户“暂时无法做分档性能验证”，**禁止**自行估算性能数值。
1. 调用 `perf_profile`，至少跑 T0、T1、T3 三个档位（同一场景、同一个相机路径或 Bot）。
2. 逐项对照 `references/tiers.md` 里的预算：帧时间、Draw Call、三角形数、贴图内存。
3. 有超标的，按下面的顺序处理，每做完一步就重新测一次：
   1. 合批或实例化（同一种模型很多份时）
   2. 降低超标档位的植被密度、阴影距离、LOD 偏移（写进 `settings/rendering.json` 对应档位的配置）
   3. 在材质的 `tiers` 里去掉开销大的功能，或者降低贴图上限
   4. 替换面数超标的资产（交给 aige-assets 技能处理）
4. 向用户汇报每个档位处理前后的数值，并说明画面上有哪些取舍。