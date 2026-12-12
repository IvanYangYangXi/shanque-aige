# 开发报告：tables 车道（配表、全量校验、工作流、预制体、场景管理）

分支 `wp-tables`，日期 2026-12-13。

## 1. 完成项

| 功能 | 对应文档 | 实现位置 | 状态 |
|---|---|---|---|
| 配表 Schema（JSON Schema 子集 + assetRef / rowRef / vec2 / vec3 / color / curve / enum，含 array / object 嵌套） | 03 第 4.5 节 | `packages/tables/src/schema.ts` | ✅ |
| 配表校验（类型、范围、必填、未知字段、id 重复、curve 递增、跨表 rowRef 悬空引用、assetRef） | 03 第 4.5 节 | `packages/tables/src/validate.ts` | ✅ |
| 稳定写盘（按 id 排序、一行一条、键按 Schema 顺序、4 位小数） | 03 第 4.5、6 节 | `packages/tables/src/format.ts` | ✅ |
| Core 监听 tables/、校验结果进问题列表、外部改文件重载并广播 tables.changed | 02 第 4 节 | `packages/editor-core/src/tables.ts` | ✅ |
| MCP table_query / table_write（条件查询 + Schema 摘要；批量 upsert / unset / delete，删除和整行替换要 confirm，支持 dry_run，一次调用一个可撤销事务） | 07 第 9.1、9.2 节 | `packages/mcp/src/tools/tables.ts` | ✅ |
| project_validate + 校验器注册接口 registerValidator（内置 scenes、tables、component-rows、prefabs） | 07 第 9.3 节 | `packages/editor-core/src/validate.ts`、`tables-ext.ts` | ✅ |
| SDK tables 只读 API（get / require / rows / has / names / version / onChange、evalCurve） | 04 第 4 节 | `packages/sdk/src/tables.ts`、`packages/tables/src/store.ts` | ✅ |
| 运行中改配表立即替换数据、保留游戏状态（table_write 和外部改文件都生效） | 04 第 10 节 | `packages/editor-ui/src/tables-panel.tsx`（initTablesSync） | ✅ |
| 组件 t.rowRef 引用检查（scene_edit 时拦截、project_validate 报出） | 04 第 13.2.1 节 | `TableService.checkComponentRows` | ✅ |
| 配表面板（表格视图、按 Schema 的单元格编辑器、rowRef 下拉和跳转、错误标红、新增 / 删除行、Ctrl+Z） | 05 第 6.3 节 | `tables-panel.tsx` | ✅ |
| workflow_update（advance / confirm / unconfirm / skip / back / goto，记原因和日志，可撤销）；七阶段检查项数据文件；project_status 返回检查清单 | 03 第 4.7 节、08 第 3 节 | `workflow.ts`、`workflow-stages.json` | ✅ |
| 工作流面板（阶段进度、检查清单、确认、推进 / 跳过 / 回退） | 05 第 6.3、10 节 | `tables-panel.tsx` | ✅ |
| 预制体：prefabs/*.prefab.json、scene_edit instantiate（prefab + overrides 按路径覆盖，不展开存储）、实例修改记为覆盖 / 还原、子实体覆盖 | 03 第 4.2、4.2.1 节，07 第 9.6 节 | `packages/core/src/prefab.ts`、`ops.ts` | ✅ |
| 编辑器“创建预制体”（大纲右键）、Details 预制体信息（覆盖列表、还原、应用到预制体） | 05 第 6.2 节 | `prefabs.ts`、`tables-panel.tsx` | ✅ |
| 预制体改动传播到实例（外部改文件、应用到预制体），运行时展开（编辑器和 Play 拿到展开后的实体） | 03 第 4.2.1 节 | `PrefabService.propagate / viewDoc / viewEntries` | ✅ |
| scene_manage：list / create（含大场景骨架）/ duplicate / rename / delete（confirm + dry_run）/ switch / set_start；工具栏场景切换 | 07 第 9.5 节 | `scenes.ts` | ✅ |

## 2. MCP 工具

- 新增 5 个：table_query、table_write、project_validate、workflow_update、scene_manage（M1 的 19 个 + 5 = 24 个）。
- 修改：scene_edit（instantiate 操作、对实例 update 记为覆盖，文档 SCENE_EDIT_DOC 已更新）；scene_query（expandPrefabs）；project_status（workflow 检查清单、tables、prefabs，hints 里有“当前阶段还缺：…”和配表错误）。
- Core RPC 新增：table.list / query / write / all / schema、project.validate、workflow.status / update、scene.manage、prefab.list / get / create / apply。

## 3. 测试结果

| 测试 | 结果 |
|---|---|
| `pnpm check` | ✅ 类型检查、分层检查（8 个包，新增 tables）、vitest 54 个测试全部通过（本车道新增 16 个：tables 8、prefab 3、Core 集成 5）、Skills 校验通过 |
| `node tools/e2e-tables.mjs --root ../projects-tables` | ✅ 42 / 42 项（真实 MCP stdio + Playwright 本机 Edge 无头，WebGPU）。第一次跑出现过 1 次“运行时间没推进”（开始运行后头几帧编译着色器卡住），改为运行 3 秒后再计时，之后连跑 3 次全部通过 |
| \`node tools/e2e-m1.mjs setup\`（回归） | ✅ 全部通过（scene_edit / 撤销 / 外部改文件重载没有受预制体改动影响） |

e2e 覆盖：建表（agent 直接写 schema 文件）→ table_write（排序、键顺序）→ 非法值 / 悬空引用被拦 → 删除被引用行被拦 → dry_run → CONFIRM_REQUIRED → 撤销 → 外部改文件制造悬空引用，project_validate 和问题列表报出 → 修正后 0 错误 → agent 写预制体文件 → instantiate 两个实例（含子实体覆盖），场景文件只存 prefab + overrides → 非法覆盖被拦 → 工作流检查清单、确认、推进、跳过（原因写进 workflow.json）→ scene_manage 全套 → 打开编辑器页面运行：运行中读配表、预制体子实体在运行时展开 → table_write 改 hp，运行中的数据立即变化且游戏时间继续（没有重启）→ 外部改表文件同样生效 → 日志有“配表热更新”且 0 报错 → 外部改预制体文件，编辑器里两个实例同时更新 → 配表面板：非法输入被拦、改单元格、Ctrl+Z、悬空引用单元格标红 → 工作流面板 → 页面 0 报错。截图在测试项目的 `.aige/e2e-tables-panel.png`、`.aige/e2e-workflow-panel.png`。

## 4. 设计决定（已写回文档）

| 决定 | 原因 | 文档 |
|---|---|---|
| 预制体实例的 Transform 存在实例自己的 components 里，不写成覆盖 | 每个实例位置都不同；打组、重新挂父、按区域查询都能和普通实体一样处理 | 03 第 4.2 节 |
| 预制体 id 写在 prefab 文件里（a_ + ULID），不用 .meta | 预制体是 Core 自己的格式，不经过资产导入；改名移动不影响引用 | 03 第 4.2.1 节 |
| 展开出来的子实体 id = 实例 id + `~` + 预制体实体 id | 稳定、可以从 id 反推出实例和目标实体，子实体的修改能直接记成覆盖 | 03 第 4.2.1 节 |
| table_write 只有删除和整行替换要 confirm；改数值不要 | 调数值是最频繁的操作 | 07 第 9.2 节 |
| table_write 只拦截新引入的问题 | 表里已有的问题不应该阻止修正其他行 | 07 第 9.2 节 |
| 工作流里引擎还没有的检查（脚本、导航、模拟、性能、构建）状态为 unavailable，可人工确认兜底 | 先让流程能走通，对应模块用 registerWorkflowCheck 接入后自动生效 | 08 第 3 节 |

## 5. 未完成

| 项 | 原因 / 缺什么 |
|---|---|
| prefab.create / prefab.apply 没有开放为 MCP 工具 | 工具数量控制（07 第 1 节）；agent 可以直接写预制体文件 + instantiate。需要的话可以并进 scene_manage 或单独加 prefab_manage |
| 预制体编辑模式（05 第 6 节“进入预制体编辑模式”）、预制体嵌套 | 时间；嵌套会让覆盖路径和 id 规则复杂很多，先报错拒绝 |
| instantiate 的 snap: "ground" | 需要射线检测（物理 / 地形），现在只返回警告 |
| Details 里覆盖字段加粗 | 现在覆盖列在“预制体实例”框里，每条带还原；字段级加粗没做 |
| 配表类型生成（docs/03 第 2 节 tables 包“类型生成”，生成 .aige/types） | 需要和脚本车道的类型检查一起做 |
| 工作流检查 scripts-no-errors、sim-clear、navmesh-coverage、nav-reachable、sim-balance、perf-budget、build-ok、bundle-size | 依赖脚本、导航、模拟、性能、构建模块；它们用 registerWorkflowCheck(kind, fn) 接入即可 |
| 项目自定义检查项（模板覆盖 workflow-stages.json） | 时间；建议以后读 `design/workflow.stages.json` 合并 |

## 6. 已知问题

- project_status 每次都会运行当前阶段的自动检查（配表阶段会跑一次全量校验）；大项目上可能变慢，以后可以缓存到文件变化为止。
- 配表面板一次最多显示 500 行；数组里的 rowRef 用 JSON 文本编辑，没有下拉。
- Core 刚启动、配表还没扫描完的几十毫秒内，scene_edit 的 rowRef 检查会报“表不存在”。

## 7. 合并注意（改动的共享文件）

| 文件 | 改动 |
|---|---|
| `packages/core/src/ops.ts` | applyEdit 增加第 3 个参数 ctx（预制体解析）；update 分支开头处理预制体实例；instantiate 分支实现；mustFind 对子实体 id 给出专门的错误 |
| `packages/core/src/scene.ts` | Override 增加 entity?；EntityData 增加 fromInstance?（不写盘） |
| `packages/core/src/index.ts` | 导出 prefab |
| `packages/editor-core/src/project.ts` | 扩展点：fileHooks、editCheckers、editContext、entityView、docView、emitEvent、emitEntities、replaceProblems、renameSceneState、dropSceneState；edit() 增加 extra.custom；undo/redo 先执行 custom、纯 custom 事务跳过场景；Problem.kind 增加 validation |
| `packages/editor-core/src/history.ts` | Txn.custom、renameScene |
| `packages/editor-core/src/server.ts` | 一行合并 tablesHandlers；recentLogs()；project.status 用 tablesStatus（workflow / tables / prefabs / hints）；scene.get 返回展开后的场景；scene.query 支持 expandPrefabs |
| `packages/editor-core/src/index.ts` | 导出新模块 |
| `packages/mcp/src/server.ts` | 一行 registerTablesTools；scene_query 增加 expandPrefabs 参数 |
| `packages/mcp/src/docs.ts` | SCENE_EDIT_DOC 增加 instantiate 和 rowRef 说明 |
| `packages/sdk/src/index.ts`、`packages/sdk/package.json` | 只加一行 export 和 @aige/tables 依赖 |
| `packages/editor-ui/src/` App.tsx、main.tsx、panels.tsx、outliner.tsx、store.ts、editor.css | 底部加“配表”“工作流”标签、工具栏场景切换、initTablesSync 一行、Details 加 PrefabInfo 和 RowRefPicker、大纲右键“创建预制体…”、bottomTab 类型、样式追加在文件末尾 |
| `tools/check-layers.mjs` | ALLOW 加 tables，sdk / editor-core / editor-ui 允许依赖 tables |
| `packages/editor-core/package.json`、`packages/editor-ui/package.json`、`pnpm-lock.yaml` | 加 @aige/tables（workspace） |

## 8. 给用户的验收步骤

1. `pnpm install && pnpm build && pnpm check`。
2. `node tools/e2e-tables.mjs --root <项目父目录>`（需要本机 Edge），应输出“全部通过（42 项）”；看测试项目 `.aige/` 下两张截图。
3. 在 WorkBuddy 对话里（打开任意项目后）：
   - 说“帮我建一张怪物配表，有名字、生命、移速、掉落（引用道具表）”→ agent 写 `tables/*.schema.json` 并用 table_write 写数据；编辑器底部“配表”标签里能看到表格。
   - 手动把一行的掉落改成不存在的 id → 单元格标红，“问题”标签里出现；让 agent “做一次全量校验”→ project_validate 报出悬空引用。
   - 点“运行”，让 agent 改某一行的数值 → 日志出现“配表热更新”，游戏没有重启。
   - 在大纲里右键一个物体“创建预制体…”，再让 agent“在旁边放 3 个这个预制体，第 2 个改成红色”→ 场景文件里只有 prefab + overrides；改预制体文件后 3 个实例一起变。
   - 让 agent “看一下现在的项目阶段”→ project_status 返回检查清单；底部“工作流”标签内容一致。