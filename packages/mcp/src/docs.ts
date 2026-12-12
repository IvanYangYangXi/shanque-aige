export const SCENE_EDIT_DOC = `ops 里每一项是一个操作：
- create：{ "op": "create", "ref": "a", "name": "Box", "parent": null, "tags": [], "components": { "Transform": { "pos": [0, 0.5, 0] }, "Primitive": { "shape": "box", "color": "#4488ff" } } }
  - ref 是本批次内的临时名字，后面的操作可以用它代替 id（例如 parent: "a"）；返回结果的 refs 里有 ref → 新 id
  - 没写的组件字段用默认值；Transform 不写也会自动加上
- update：{ "op": "update", "id": "e_...", "name": "新名字", "components": { "Transform": { "pos": [1, 0, 2] } }, "set": { "components.Primitive.color": "#ff0000" }, "unset": ["components.RigidBody"] }
  - components 里按字段合并；写 null 表示移除这个组件；unset 某个字段表示恢复默认值
- delete：{ "op": "delete", "id": "e_..." }（会连同子实体一起删除）
- reparent：{ "op": "reparent", "id": "e_...", "parent": "e_..." 或 null, "keepWorld": true, "folder": "道具" }（keepWorld=true 保持世界变换，默认保持本地变换；folder 只在 parent 为 null 时有效）
- group：{ "op": "group", "ids": ["e_...", "e_..."], "ref": "g", "name": "Rocks" }（新建空实体放在中心，把它们挂到下面，世界变换不变）
- ungroup：{ "op": "ungroup", "id": "e_..." }（只能解只有 Transform 的组）
- folder：{ "op": "folder", "action": "create" | "rename" | "delete", "path": "环境/树", "to": "..." }（大纲文件夹只用于整理，不影响变换；delete 时里面的对象移到上一级）
- create / update 还可以写 "folder"（大纲文件夹，只对根实体有效）和 "hidden": true（在编辑器里隐藏，不影响运行）
- duplicate：{ "op": "duplicate", "id": "e_...", "ref": "c", "offset": [1, 0, 0] }
- instantiate：{ "op": "instantiate", "prefab": "prefabs/pillar.prefab.json"（或预制体 id）, "ref": "p1", "name": "Pillar_1", "parent": null, "at": { "pos": [0, 0, 0], "rot": [0, 45, 0] }, "overrides": [{ "path": "components.Primitive.color", "value": "#ff0000" }, { "entity": "<预制体里子实体的 id>", "path": "components.Light.intensity", "value": 2 }] }
  - 场景里只保存 prefab、实例自己的 Transform 和 overrides，不展开；预制体改了，所有实例跟着变
  - 之后对实例 update 组件字段（Transform 除外）会记成覆盖；unset 覆盖路径表示还原成预制体的值；展开出来的子实体 id 是 "<实例 id>~<预制体里的实体 id>"，也可以 update（记为对子实体的覆盖），不能单独删除或移动
  - 预制体文件可以直接写 prefabs/<名字>.prefab.json：{ "format": "aige.prefab/1", "id": "a_<26 位 ULID>", "name": "...", "entities": [根实体, 子实体...] }（实体格式同场景，第一个是根）

约定：单位米，+Y 朝上；旋转是欧拉角（度，XYZ）；颜色写 #RRGGBB。
常用组件：Transform、Primitive（box/sphere/cylinder/capsule/cone/plane 白盒，可设 material）、Model（asset 为模型 GUID；材质优先级：slots 按槽覆盖 > material 统一覆盖 > 资源默认材质（asset_update_meta 的 materials.<槽名>）> 模型自带，槽名用 asset_info 查看）、Light（directional/point/spot/ambient/hemisphere）、SkyLight（天光：colors 模式下 6 个方向各有颜色 up/down/...、强度 upIntensity...、朝向 upDir=[方位角, 仰角]，可任意摆放；或 texture 模式用 hdr 贴图；提供环境光和金属反射，和实体旋转无关）、Camera、RigidBody（fixed/dynamic/kinematic）+ Collider（auto 按 Primitive 或模型包围盒生成）。完整字段用 sdk_docs(topic="components") 查看。
资产引用（Model.asset、*.material、SkyLight.texture）必须是已存在的资产 GUID，用 asset_search 查找；组件的配表引用（t.rowRef）必须是已存在的配表行 id，用 table_query 查找。
物体放在地面上时，pos.y = 高度的一半（例如 1m 的立方体 y = 0.5）。
校验失败时整批都不生效，错误里的 details 会指出是哪个操作的哪个字段。`;