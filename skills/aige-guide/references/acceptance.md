# 按玩法选择验收方法

1. 先写一条具体操作、预期反馈和可观察结果。已有项目先读 `project_status`，保留用户已经选择的能力。仅在 workflow.availableFeatures 存在时使用 configure。
2. 默认空白 3D 使用通用检查。塔防增加 tables。动作肉鸽在地牢使用导航，启动大厅不强求出口路径。只在实际需求改变时调用 `workflow_update`，传完整列表和原因。操作可以撤销。调整后不会重新验收已完成阶段，需要时用 back 或 goto 回到对应阶段复测。
3. 验证时优先用 `run_input` 操作并用 `run_eval` 或 `run_observe` 核对状态。有可模拟的规则时，用 `sim_run` 传 targets。手动检查项要有实测证据并遵守确认流程。

| 能力 | 何时开启 |
|---|---|
| tables | 要求至少一张配表 |
| navigation | 使用导航网格，需要覆盖率检查 |
| startPath | 启动场景有导航网格，要求出生点到终点连通 |
| procedural | 关卡链按种子生成，需检查复现性 |
| models | 以模型替换白盒，要求模型占可见实体至少 80% |
| timedClear | 明确要求 Bot 在 120 秒内通关一个单元 |
| mortality | 明确采用 100 局死亡率目标 |

例：回合制卡牌使用卡牌表，无移动和地图。在没启用其他专项能力时传以下参数。

```json
{"action":"configure","features":["tables"],"reason":"卡牌依赖配表，测试出牌费用与回合结算"}
```

- 卡牌：出牌后手牌和费用各扣一次。费用不足时拒绝操作且两者不变。
- 解谜：完成合法路径后上报 solved。重试后盘面恢复，计步归零。
- 经营：结算一个周期，校验收入扣除支出后的余额。若每局用 metrics.set 上报 cash，验证 values 的均值。
- 叙事：按两个不同选项各走一次，核对剧情标记、下一节点及读档后的分支。没有模拟输入时记录实机路径。

例如项目已注册名为 solver 的 Bot 且能上报 solved，传给 `sim_run`：

```json
{"bot":{"name":"solver"},"runs":20,"seed":1,"targets":[{"source":"outcomes","name":"solved","min":0.8},{"source":"outcomes","name":"timeout","max":0}]}
```

提交前逐项检查：

- 查询 Bot 列表是独立调用，仅传 `{"action":"bots"}`。执行测试时用 `"action":"run"` 或省略 action。
- source 对照：metrics.finish → outcomes，metrics.count 和 metrics.sum → totals，metrics.set → values，metrics.observe → samples。以脚本上报方法为准。

- `workflow_update` 必须带 `"action":"configure"`、features 和 reason。不要省略 action。
- 脚本已用 metrics.set / count / sum / observe 上报时，直接传 targets。不要再传 metrics。仅在需要从事件派生指标时才传 metrics 对象数组，禁止传字符串数组。
- 无需玩家输入的项目可以省略 bot。以下是自动结算项目两个独立的工具调用。

```json
{"action":"configure","features":["tables"],"reason":"商品数据由配表维护"}
```

```json
{"runs":12,"targets":[{"source":"values","name":"cash","min":40,"max":80},{"source":"outcomes","name":"timeout","max":0}]}
```

先用 `sim_run(action="bots")` 核对 Bot 名称。检查 job.result.assessment.pass 和每条 checks 的 actual、reason。job 完成只代表模拟结束。未达到目标时先查错误、上报和输入，再调参。验收结果不会自动确认工作流人工项。
