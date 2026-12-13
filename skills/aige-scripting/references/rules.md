# 声明式玩法规则

先写一句话描述初态、输入、允许条件、期望状态和输出。只有状态切换或多阶段流程才需要这些模块。简单计分继续用普通脚本。

## 新建与预演

新项目的 `project_create` 传 `modules: ["@aige/mod-rules"]`。如果需要固定轮数和阶段，只传 `modules: ["@aige/mod-turns"]`，它自动带上规则模块。已有项目用下方模块管理流程，勿重复新建。传给 `workflow_update` 的 features 只管验收，与模块安装无关。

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


## 已有项目添加或移除模块

先停止运行。在工具栏点「模块」，或依次向 module_manage 传以下参数。list 返回 available 和 current。preview 不写文件。仅在 conflicts 为空、已核对 added、updated 和 removed 后，保持 add/remove 原样，将 data.token 的实际值带入 apply。过期就重新预览。可用 editor_undo 撤销。

```json
{"action":"list"}
{"action":"preview","add":["@aige/mod-kit"]}
{"action":"apply","add":["@aige/mod-kit"],"token":"<data.token>"}
```

用 remove 数组移除。先检查脚本、场景和预制件的引用。工具检查模块依赖及脚本中的包名字符串，不会清理组件。版本不符时用 add 显式选择本机版本。只管理内置包，保留本地包声明。

## 可视化编辑与会话

有 mod-rules 后，底部「规则图」选择实体，编辑规则图，按事件按钮检查条件和通知，保存到实体会写入 RuleFlow 并重置其状态。运行时在 Rules.Dispatch 前调用 `events.emit('rules.send',{id:entity.id,event:'buy'})`，之后用 `events.read<{id:string;signal:string;state:string}>('rules.output')`。组件保留当前状态。不要再用脚本重复结算。

需要延迟、随机和回放时，改由项目持有独立会话。时间单位为固定步，调用方推进。将 save() 结果序列化存入组件或经 SDK save.set 存档。读取后用 createSession(book, 1, saved) 恢复。旧 snapshot 可直接传入，新增计数器取初值，改名或删除要先映射。相同规则和起点才可重放。

```ts
import { createSession, replay } from '@aige/mod-rules';
const s = createSession(book, 7);
s.dispatch({kind:'send',event:'earn',cooldown:2});
s.dispatch({kind:'after',id:'order',delay:3,event:'buy'});
s.checkpoint(); // 保留当前状态，清空之前的录制，长局定期调用
s.dispatch({kind:'advance',ticks:3}); // 同一时刻按登记顺序执行
const result = replay(book,s.recording()); // result.snapshot 与 s.save() 一致
```

取消用 {kind:'cancel',id:'order'}，随机挑输入用 {kind:'choose',events:['earn','buy']}。冷却期间同名外部输入被忽略，内部 queue 不受限制。不要把 save() 与基础 RuleFlow.snapshot 混用。

## 组合玩法

先把用户需求列成一行「初始库存 → 每次扣除和发放 → 最终余额、分数与结局」，逐项替换示例里的数字、牌名和资源名。若初始只有 2 币且票价为 2，交易后必须断言 coin === 0。发放 fruit 就检查 fruit，读错字段会得到 undefined。不要用默认值掩盖漏发。模拟同时检查余额、手牌、奖励和结局，只看胜利会放过初始库存错误。

从 @aige/mod-kit 按需导入纯函数。每次使用返回的新值，失败会抛错。先用局部变量算完再一起写回组件。资源数量是非负安全整数，货币用最小单位。

```ts
import { exchange, draw, shuffle, play, place, attribute, choose, options, tally } from '@aige/mod-kit';
const bag = exchange({coin:3},{coin:2},{ticket:1},{ticket:4}); // 成本、奖励、容量
const deal = draw(shuffle(['red','blue'], 7), 1);
const result = play(deal, 0, bag, {ticket:1}, {key:1}); // 下标从 0 开始，返回 card、deck、bag
const board = place({width:2,height:1,cells:{}},result.card,1,0); // 左上角 (0,0)，同 id 移动
const story = {gate:[{id:'open',text:'开门',cost:{key:1},tags:['open'],complete:'first',to:'end'}],end:[]};
const start = {node:'gate',tags:[],bag:result.bag,completed:[]};
const next = choose(story,start,options(story,start)[0]!.id); // 实际项目先检查可用选项
const score = attribute(1,next.tags,[{id:'bonus',tags:['open'],add:1,factor:2}]); // 全部标签匹配，先加后乘
const end = tally(0,score,4,0); // 旧分、增量、目标、剩余步数。最后一步达标优先 win
```

手牌用完从弃牌堆重洗。格子被其他对象占用时不能落子。选项 requires 为必需标签数组，complete 已完成时隐藏该选项。没有可选项时自行区分结局和资源不足。