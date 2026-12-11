export const SCENE_EDIT_DOC = `ops 里每一项是一个操作：
- create：{ "op": "create", "ref": "a", "name": "Box", "parent": null, "tags": [], "components": { "Transform": { "pos": [0, 0.5, 0] }, "Primitive": { "shape": "box", "color": "#4488ff" } } }
  - ref 是本批次内的临时名字，后面的操作可以用它代替 id（例如 parent: "a"）；返回结果的 refs 里有 ref → 新 id
  - 没写的组件字段用默认值；Transform 不写也会自动加上
- update：{ "op": "update", "id": "e_...", "name": "新名字", "components": { "Transform": { "pos": [1, 0, 2] } }, "set": { "components.Primitive.color": "#ff0000" }, "unset": ["components.RigidBody"] }
  - components 里按字段合并；写 null 表示移除这个组件；unset 某个字段表示恢复默认值
- delete：{ "op": "delete", "id": "e_..." }（会连同子实体一起删除）
- reparent：{ "op": "reparent", "id": "e_...", "parent": "e_..." 或 null }（保留本地变换）
- duplicate：{ "op": "duplicate", "id": "e_...", "ref": "c", "offset": [1, 0, 0] }

约定：单位米，+Y 朝上；旋转是欧拉角（度，XYZ）；颜色写 #RRGGBB。
常用组件：Transform、Primitive（box/sphere/cylinder/capsule/cone/plane 白盒，可设 material）、Model（asset 为模型 GUID；材质优先级：slots 按槽覆盖 > material 统一覆盖 > 资源默认材质（asset_update_meta 的 materials.<槽名>）> 模型自带，槽名用 asset_info 查看）、Light（directional/point/spot/ambient/hemisphere）、SkyLight（天光：colors 模式下 6 个方向各有颜色 up/down/...、强度 upIntensity...、朝向 upDir=[方位角, 仰角]，可任意摆放；或 texture 模式用 hdr 贴图；提供环境光和金属反射，和实体旋转无关）、Camera、RigidBody（fixed/dynamic/kinematic）+ Collider（auto 按 Primitive 或模型包围盒生成）。完整字段用 sdk_docs(topic="components") 查看。
资产引用（Model.asset、*.material、SkyLight.texture）必须是已存在的资产 GUID，用 asset_search 查找。
物体放在地面上时，pos.y = 高度的一半（例如 1m 的立方体 y = 0.5）。
校验失败时整批都不生效，错误里的 details 会指出是哪个操作的哪个字段。`;