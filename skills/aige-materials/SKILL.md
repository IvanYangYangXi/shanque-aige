---
name: aige-materials
description: 山雀游戏编辑器（AIGE）的母材质选择、材质实例管理、通用玩法着色开关、道路方向层及特殊表面扩展。用于新建或调整材质、设计新效果、迁移旧材质和排查贴图问题。
metadata:
  agent_created: "true"
---

# 山雀材质管理

## 先确定复用范围

1. 读取目标资源、使用它的实体和现有材质。多个实体共用一个 GUID 时，修改会同步影响全部使用者。只改部分对象时新建材质实例，复制所需参数，再分配给目标对象。
2. 仅颜色、纹理、平铺、透明度不同，复用母材质并编辑实例。用 parent 选择表面类型，用 shading 独立选择 pbr 或 unlit。
3. 所有表面都可能使用的玩法反馈，例如受击闪烁、选中描边，注册为通用特性。所有母材质都要能独立开启、关闭。普通数值变化只更新 uniform。
4. 依赖特定网格、专用纹理坐标、特殊渲染流程或专用参数时，新建母材质。海水和天空球是未来的扩展示例，当前可用项以 MATERIAL_PARENTS 为准。

## 创建与编辑

用 sdk_docs(topic="materials") 核对字段。使用 material_create 和 material_edit 时按当前工具提供的参数结构传入，先读取再做局部修改。下列 JSON 为材质字段示例。

~~~json
{
  "parent": "road",
  "shading": "pbr",
  "features": {
    "rim": { "enabled": true },
    "roadSurface": { "edgeWidth": 0.25, "repeat": 4, "fade": 1 }
  }
}
~~~

- standard 用于普通表面。road 用于道路及路口。切换母材质时保留非活动参数。旧文件中启用的 roadSurface 自动迁移到 road。
- 道路底纹使用 UV0，方向叠加使用 UV1。textures.roadOverlay 的 Alpha 控制叠色，textures.roadMask 和底纹 Alpha 控制边缘过渡。路口保留底纹。相邻道路与路口应匹配底纹、贴图比例和路缘宽度。
- 使用资产库导入贴图。GUID、类型、标签和来源元数据要齐全。缺失来源时保留原 GUID，修复后检查缩略图、属性、搜索、引用及重新加载。

## 引擎扩展与验收

- 在 packages/core/src/material.ts 登记母材质、专用字段及贴图槽，校验未知 ID，补默认值，维护旧文件迁移和文档。编辑器从登记表生成母材质选项。专用控件只在对应母材质中显示。
- 通用特性用 defineMaterialFeature 声明，并在运行时注册同名实现。AIGE_USE_ 加上特性名形成编译期开关，关闭时不生成该特性的节点或 uniform。结构开关进入变体缓存键，避免按颜色或时间创建变体。
- 特殊表面单独建立运行时文件和构建入口，复用公共着色、玩法特性、透明模式和画质降级。把母材质 ID 纳入缓存键，切换时释放旧变体，避免影响其他共享实例。水面可增加波浪和折射，天空球可增加方向采样，均要保留公共玩法开关。
- 每个母材质都测试通用特性开启和关闭的效果、切换后参数恢复、保存重开和旧文件加载。用实际场景核对编辑器及播放器、纹理缺失降级、透明排序与深度写入。

## 分区、母材质与附加 Pass

- 生成网格时用 applyMaterialPartitions 按索引顺序传入各段的 count 和 material。count 必须覆盖全部三角形。相邻同材质段合并，分离的同材质段复用 ID。导入模型沿用原始分组，不要重排共享网格。
- 母材质在 MATERIAL_PARENTS 和运行时 materialParents 中成对声明。标准表面只需共享着色流程。特殊表面返回专用 uniform 和派生材质，交由通用流程绑定附加 Pass 并释放。修改几何布局的参数必须进入 structureKey。
- 同一几何范围确实需要重复绘制时，通过 FeatureOutput.passes 追加 MaterialPass。phase 指定主体前后，order 指定同阶段顺序，slots 可限制材质 ID。顺序只对当前绘制分区有效。阴影、覆盖材质和半透明双面预绘制不重复执行描边。
- 法线外扩使用 features.outline。enabled 控制开关，width 使用模型局部单位，color 控制颜色，phase 可选 before 或 after，order 默认为 100，slot 默认为 -1（所有可用分区）。只对带法线的非透明网格启用。路面 ID 0 和路缘 ID 1 共用一套几何，半透明路缘跳过描边。
- 验收时分别核对提交次数和索引范围。相同 ID 的不相邻分区仍可能产生多次提交。法线外扩适合封闭且法线连续的模型，开放平面和硬边模型可能出现断线。
