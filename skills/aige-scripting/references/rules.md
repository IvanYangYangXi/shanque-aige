# 声明式玩法规则

先写一句话描述初态、输入、允许条件、期望状态和输出。只有状态切换或多阶段流程才需要这些模块。简单计分继续用普通脚本。

## 新建与预演

新项目的 `project_create` 传 `modules: ["@aige/mod-rules"]`。如果需要固定轮数和阶段，只传 `modules: ["@aige/mod-turns"]`，它自动带上规则模块。已有项目先检查声明，缺少时按脚本指引第 5 节添加并重新打开，禁止重复新建。传给 `workflow_update` 的 features 只管验收，与模块安装无关。

打开编辑器页面，确认 `editor_command(list=true)` 包含 rules.preview。下面是完整的 `editor_command` 参数，预演不会改动项目。

```json
{"id":"rules.preview","args":{"book":{"states":["open","paid"],"initial":"open","values":{"cash":1},"rules":[{"from":"open","on":"earn","to":"open","add":{"cash":1}},{"from":"open","on":"buy","to":"paid","when":[{"key":"cash","min":2}],"add":{"cash":-2},"emit":["receipt"]}]},"events":["buy","earn","buy","buy"]}}
```

核对 data.result.steps。第一次 buy 条件不满足，cash 仍为 1。第三步扣款成功，只有这一步的 emitted 含 receipt。第四步已经是 paid，不重复扣款。最终 values.cash 为 0。检查每一步 trace 的 rule（从 0 开始，null 表示没命中）与 blocked（条件不满足的规则下标）。未命中不会自动报错。没有编辑器页面时可在项目测试中调用 previewRules(book, events)。

## 写规则时

- states 是不重复的字符串数组，initial 必须在里面。values 声明全部安全整数计数器。每一条规则都要写 from、on、to。即使状态不变也要写 to。
- when 是数组，所有条件都要满足，min 和 max 均含等号。同一计数器的上下限放在同一项。add 是增量对象，扣除时用负数并用 when 防止透支。没有隐含的非负限制。
- queue 是内部事件名数组。提交当前规则的状态和数值后，在新状态下按先进先出顺序处理。emit 是对外通知名数组，只返回给调用方，不会自动触发下一条规则。每次 send 连同输入最多处理 64 个事件。冲突、溢出或超过上限时整个输入回滚。预演最多传 64 次外部输入。
- 用相同状态、相同输入做分支时，整数区间不要重叠。例如线索至少两条用 min:2，另一条用 max:1。用边界两侧分别预演。只有实际命中冲突时才报错。

## 接入运行时

预演通过后，把同一个 book 交给 createMachine。每个独立对象或每局各建一个实例，在系统中对每次输入调用一次 send。按需将返回的 emitted 通过 SDK 的 events.emit 发给其他系统。不要把每帧按住当作一次点击。snapshot() 返回副本。脚本热重载会重建模块级实例，持久化另行处理。

固定轮数示例，项目声明 mod-turns 后：

```ts
import { createMachine, turnRules } from '@aige/mod-turns';
const book = turnRules(['plan', 'settle'], 3);
const flow = createMachine(book);
// 每次推进调用 flow.send('next')，共六次。每轮结束输出 round.end，末轮同时输出 turns.done。
```

round 从 1 起，done 为保留终态。自定义操作可在创建实例前追加到 book.rules 并声明所需 values。预演命令接收展开的规则对象，不接收脚本或表达式。用 `script_check` 检查后再用 `sim_run` 断言实际结局和结算次数。
