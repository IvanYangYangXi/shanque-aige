---
name: aige-render-perf
description: 山雀-AI游戏编辑器（AIGE）的写实渲染、材质制作和性能分档（T0 手机、T1 集显、T2 主流独显、T3 高端）流程。在山雀项目里新建或修改材质、灯光、天光、植被密度，排查卡顿，切换或测试性能档位，或者需要保证游戏在集显和手机浏览器上流畅运行时使用。不适用于 Unreal/UE 材质。
agent_created: true
---

# 山雀 · 写实渲染与性能分档

如果当前会话里没有山雀的 MCP 工具（工具名包含 `project_status`），说明山雀的连接器没有装好或没有启动。处理方式：告诉用户“山雀编辑器尚未连接”，请用户先按 aige-guide 技能第 0 节装好 shanque-aige 连接器并新开对话，然后停止。**禁止**用手写项目文件来模拟编辑器操作。

## 1. 原则

- 默认写实风格：PBR 金属度/粗糙度工作流、天光（IBL）环境光、级联阴影、GTAO、ACES 色调映射。
- 游戏必须同时支持 T0（手机浏览器）、T1（集显）、T2（主流独显）、T3（高端）四个档位。运行时首次自动检测档位并保存，用动态分辨率保帧率，连续 5 秒低于目标帧率 80% 会自动降一档。各档位的渲染设置、材质降级和每帧预算见 `references/tiers.md`（和引擎实现一致）。
- **只做一份材质**，低档位由引擎按档位自动降级；只有自动降级效果不对时，才在材质的 `tiers` 字段里写覆盖。**禁止**为不同档位复制多份材质。
- 档位的渲染设置是引擎内置的，项目里不能按档位改阴影、AO、抗锯齿（`settings/rendering.json` 目前不按档位生效，不要往里写档位配置）。

## 2. 制作材质

1. 先调用 `sdk_docs(topic="materials")` 读材质格式。参数：baseColor、metallic、roughness、emissive、emissiveStrength、opacity、normalScale、aoStrength；贴图槽：baseColor、normal、orm、roughness、metallic、ao、emissive；所有贴图共用一个 UV 映射（mapping 的 tiling、offset、rotation）。`shading: "unlit"` 不受光照。
2. 用 `material_create` 新建、`material_edit` 修改（会校验，并记入撤销历史）。**禁止**手写材质 JSON 来绕过校验。
3. 贴图按 aige-assets 技能入库后，把 GUID 填进 `textures.<贴图槽>`。优先用 ORM 打包贴图（R=AO，G=粗糙度，B=金属度），减少采样次数；`orm` 和 `roughness` / `metallic` / `ao` 单独贴图只能二选一。
4. 透明模式 `alpha.mode`：
   - `opaque`：默认；
   - `mask`：按 `cutoff` 裁剪（树叶、栅栏）；
   - `dither`：抖动半透，不排序、写深度，用于遮挡淡出、渐隐、半透幽灵等，优先选它；
   - `blend`：真半透，开销大且有排序问题，只用于玻璃、水面这类必须真半透的情况。
5. 材质特性写在 `features` 里。现在内置的特性是菲涅尔描边 rim：`material_edit` 设置 `features.rim.enabled = true`，需要闪烁时再设 `features.rim.flash = true`（受击、可交互、锁定提示）。参数以 `sdk_docs(topic="materials")` 列出的为准。整个物体的描边高亮也可以用 Highlight 组件。
6. 档位覆盖（少用）：`material_edit` 设置 `tiers.T1` 为 `{ "textureMaxSize": 1024, "drop": ["rim"], "keep": ["sheen"] }` 这样的对象：drop 额外去掉特性或贴图槽，keep 保留默认会被去掉的，textureMaxSize / smallTextureMaxSize 改贴图上限。
7. 赋给物体：白盒用 `scene_edit` 设置 `components.Primitive.material`。模型先用 `asset_info` 看 `model.slots`（槽名、自带材质和贴图；需要编辑器页面打开），再按需求选：所有实例都换 → `asset_update_meta` 设置 `materials.<槽名>`；只换这一个实例的某个槽 → `scene_edit` 设置 `components.Model.slots.<槽名>`；整个模型换成一种材质 → `components.Model.material`。优先级：slots > material > 资源默认材质 > 模型自带。

## 3. 环境光和反射（天光）

- 金属和光滑表面反射的是天光（`SkyLight` 组件）。场景里没有天光时，金属会发黑。
- `mode = colors`：用上、下、东、西、南、北 6 个方向的颜色生成环境光，开销最低，默认用这个。
- 6 个方向各自独立：颜色 `up`/`down`/`east`/`west`/`south`/`north`，强度 `<方向>Intensity`，朝向 `<方向>Dir = [方位角, 仰角]`（方位角 0 北、90 东、180 南、270 西）。要让暖光从西南低角度照来，就把某个方向的 Dir 设成 `[225, 15]` 并调高它的强度，不要靠旋转天光实体（实体旋转不影响天光）。`sharpness` 控制方向之间的过渡。
- `mode = texture`：用 hdr / exr 全景图（按 aige-assets 技能导入后填 `texture` 的 GUID），效果更真实；需要天空背景时设置 `background = true`。
- 用户没有指定时选 colors；用户要写实天空或有 HDR 素材时选 texture。
- 阴影只来自投射阴影的平行光（Light 的 `castShadow`）；级联阴影只作用于第一盏投射阴影的平行光。

## 4. 改完之后必须验证

0. 先用 `editor_view(screenshot=true)` 截图确认画面效果；要看某个档位的效果时 `run_start` 后 `run_control(tier="T0")` 再 `run_observe(screenshot=true)`，看完 `run_control(tier="auto")`。
1. 调用 `perf_profile`（sim 分支实现；当前会话里没有时告诉用户“暂时无法做分档性能验证”，**禁止**自行估算性能数值，可以用 `run_control(tier=…)` + `run_observe` 的 `frameTime` 给出实测参考）：
   - `tiers` 默认 T0、T1、T3；`seconds` 每档采样秒数（默认 5）、`warmup` 预热（默认 1.5，不要再调小）。
   - 驱动三选一：不操作（默认）、`bot: { name: "aige.wander" }`（和 `sim_run` 同一套 Bot）、`camera: { points: [[x,y,z], ...], seconds }`。前后两次对比时用同样的驱动和种子。
   - 需要编辑器页面打开且在前台；会占用运行，结束自动 `run_stop`。返回 job，用 `job_status(job_id, wait_ms=60000)` 取结果。
2. 读结果的 table（每个档位的 fps、平均 / P99 帧时间、Draw Call、三角形、贴图内存、pass）、超预算项和归因（按三角形 / Draw Call / 贴图内存排序的实体、材质、贴图）、advice。逐项对照 `references/tiers.md` 的预算。
3. 有超标的，按下面的顺序处理，每做完一步就用同样的参数重新测一次：
   1. Draw Call 超标：相同的静态基础形体会自动合批（不要给它们分别建不同材质）；同一种模型很多份时减少材质数，或改用植被系统（`foliage_scatter`）。
   2. 三角形超标：给模型设 `import.lod`（例如 `[1, 0.5, 0.2]`，引擎按档位 LOD 偏移切换）；大场景减少植被：降低 `foliage_scatter` 的 density，或用 `world_manage(action="configure")` 调小植被类型的 `cullDistance` / `fadeStart` / `lodDistance`、流式加载半径。
   3. 贴图内存超标：设 `import.texture.maxSize`、确认用了 KTX2 压缩（`import.texture.compress`），或在材质 `tiers` 里降低该档位的 `textureMaxSize`。
   4. 仍超标：在材质 `tiers` 里 drop 开销大的特性；替换面数超标的资产（交给 aige-assets 技能）。
4. 向用户汇报每个档位处理前后的数值，并说明画面上有哪些取舍。T0 / T1 的结论以 WebGL2 后端的结果为准（perf_profile 会提示）；参考机上无头浏览器帧率被垂直同步限制在约 60fps，档位差别主要看 Draw Call、三角形和超预算项。
