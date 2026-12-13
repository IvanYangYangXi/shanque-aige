# 从三间房验证动作肉鸽

这里的三间房合计为战斗 → 奖励 → 首领。战斗清场本身也会给奖励。如果只想领一次，选战斗 → 首领。先复述总数和顺序，按用户目标调整。

1. 新建时用 `project_create`，传 name、displayName（中文标题）、dir 和 template="roguelike-hades"。已有项目用 `project_open`，不要重复创建。打开返回的编辑器 url，等 `editor_command(list=true)` 列出 roomgraph.planRoute。
2. 新建后，分别调用 `navmesh_bake(scene="scenes/dungeon.scene.json", wait=true)` 和 `navmesh_bake(scene="scenes/wilds/scene.json", wait=true)`。检查 data.job.status 都是 done。只改配表不用重烘焙。
3. 用 `table_query` 分别查 characters、biomes，确认目标 id。角色改表，不改场景。下面是一条 `table_write` 参数示例，只填要改的列。

```json
{"table":"characters","upsert":[{"id":"hero","name":"提灯客","color":"#9FE8E0","dashCharges":2}]}
```

4. rooms 是房间素材池。要固定顺序，调用 `editor_command` 预览，参数如下。每间一个类型，第一间 combat，最后一间 boss。中间可用 combat、shop、reward，有对应房间和遭遇才用 elite。

```json
{"id":"roomgraph.planRoute","args":{"biome":"crypt","route":["combat","reward","boss"],"seed":1}}
```

5. 核对 data.result.graph.nodes 的 type 顺序。这是只读预览，应用会覆盖该群系的必出房间并关闭分支。需要随机分支时保留原配置。确定要固定路线时，把 data.result.tableWrite 整个对象作为 `table_write` 的参数。检查 updated，未变化时查表确认。用 `editor_command` 执行 roomgraph.generate，传相同 biome 和 seed，比对 signature。旧版缺命令时，默认模板三房示例可直接用以下配表参数（仅限这条路线）。

```json
{"table":"biomes","upsert":[{"id":"crypt","length":3,"required":[{"type":"reward","minDepth":1,"maxDepth":1},{"type":"boss","minDepth":2,"maxDepth":2}],"branchChance":0}]}
```

6. `script_check` 和 `project_validate` 的 errors 都应为 0。用 `sim_run` 跑下列冒烟测试。默认当前场景是大厅，通用战斗 Bot 不会走完地牢。

```json
{"scene":"scenes/dungeon.scene.json","bot":{"name":"rogue"},"seed":1,"runs":3,"duration":300,"wait_ms":60000}
```

若仍 running，用 `job_status` 传 job_id 和 wait_ms 等完成。核对 data.job.result.summary 的 runs 和 outcomes，报告胜负、超时。全超时先检查场景、Bot、导航和门。三局只测流程。最后用编辑器实际运行，检查大厅入口、清场、选奖励、首领和返回大厅。
