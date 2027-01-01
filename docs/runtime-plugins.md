# 山雀引擎插件规范 · API 1

适用对象：引擎自带的 modules/mod-* 与工程内本地模块。这是项目编译期的可选契约。旧模块仍按原规则解析。WorkBuddy 连接器、外部工具和本机 DCC 插件另有协议。

## 先复用现有能力，面板按需添加

1. 用 `module_manage(action="list")` 按能力查内置插件。打开工程后，用 `editor_command(list=true)` 核对已注册的命令。能组合现有能力时，优先复用。
2. 新插件默认不加面板。运行时能力可以只提供 SDK 函数或系统。供 Agent 操作的编辑工具优先用 `registerCommand`，说明输入、返回结果和失败原因。场景写入用 `ctx.edit`，让用户能在山雀视口看到变化并撤销。仅提供编辑器命令时也需要打开工程页面。
3. 确认用户需要手动选点、连续调参或比较预览等交互后，再按需加手柄、检视器或面板。交互界面和 Agent 命令共用同一套逻辑。已有面板继续保留。

## 提交到哪里

|变更|归属|验收|
|---|---|---|
|改变实体生命周期、序列化、能力发现、版本兼容、资源释放、跨平台运行语义|引擎包，按层放置|提供不含游戏名的最小复现、兼容测试和迁移说明|
|能通过 SDK、事件、数据与已有生命周期独立启停的功能|modules/mod-名称，或工程本地插件|可单独构建、可移除、依赖可列举；至少一个可运行示例|
|关卡种子、具体角色、剧情、数值平衡、UI 皮肤、镜头参数|游戏工程|校验场景、资产、存档和实际手感|

不要为一个游戏往 core 加全局战斗状态。若两个可独立维护的插件需要同一缺失的引擎原语，先写最小接口提案，明确无头环境、编辑器、播放器、热重载的行为，再在引擎中实现。下层不反向引用插件。不得为某个项目跨层读取内部对象。

## 清单与兼容性

每个包自带 package.json、src/index.ts、test/ 和 README.md。按需提供独立 editor/index.ts。参考：

```json
{
  "name": "@aige/mod-response",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "aige": {
    "entry": "src/index.ts",
    "plugin": {
      "api": 1,
      "kind": "gameplay",
      "provides": ["combat.response"],
      "requires": [],
      "conflicts": [],
      "tags": ["action", "counter"]
    }
  }
}
```

- 内置包名必须与目录一致，采用 @aige/mod-小写短名。工程自有包使用 @组织/mod-短名，由 project.json 的 "./modules/mod-短名": "local" 引入。不要与内置包重名。入口必须是包内真实存在的相对 .ts 文件。
- 包版本精确到三段数字。API 版本代表宿主契约，与包版本独立。破坏公开函数、事件结构、持久化语义时升 major；兼容新增升 minor；修复升 patch。预览分支不替换已有发布件。正式项目锁定内置包确切版本。旧项目无 plugin 的条目继续可用，无能力声明。
- kind 取 gameplay、presentation、tools、integration。能力名按 领域.功能[.子能力] 分段，每段小写字母开头，可带数字和短横线。一项能力在一个启用集合内只能由一个包提供。tags 是不含空格、逗号的短词，每项最长 32 字符。
- 依赖包写入 package.json 的 dependencies，内置模块由现有解析器拓扑排序。例如以 "@aige/mod-response": "0.1.0" 声明版本，同时在 requires 写 "combat.response"。仅填写 requires 不会自动选择供应方；必须直接声明依赖。conflicts 指不可共存的能力。禁止循环、重复包名、缺失或一对多的能力供应。不要使用路径深导入。
- 清单校验覆盖类型、版本、入口和组合冲突，不能隔离任意代码。只接入已审查的本地源码；v1 不下载远程包、不做动态代码卸载，也不提供签名市场。

## 开发与运行

纯规则优先使用显式输入和返回值，调用方决定何时落盘。运行时仅用 SDK 和显式声明的玩法依赖。带状态系统使用 world.runtimeData，以 包名:系统:版本 作键，init 幂等，dispose 解除事件和句柄。不得跨项目、跨世界保存可变单例。随机性使用 SDK 或调用方种子，不从系统时钟取值。渲染、音频和输入交给宿主服务，无头模拟不依赖 DOM。编辑器扩展只在 editor/ 注册，命令和面板 ID 使用包名前缀。存档命名空间、旧档迁移函数、失败回退和移除后数据处置必须在包说明写明；不得默认删除玩家数据。

## 查找、启用与退出

1. 编辑器 → 模块 → 标准插件。可按能力、标签、描述、包名、依赖组合检索；只看启用项时切换“已启用”。本地扫描按目录排序，清单异常的包单项报错。MCP 使用 module_manage(action=list)，读取 available[].plugin 和 byCapability；列表是本机目录，不表示已启用。
2. 使用 preview 传入 add/remove 包名数组，检查依赖、版本、能力冲突和脚本引用；停止播放后用相同参数及 token 执行 apply。配置或契约变化后重新预览。撤销、重做由项目历史提供。模块管理器编辑内置包声明；工程本地包由项目维护。
3. 运行 script_check 和 project_validate，验证无头构建和真实浏览器；对比启用前后帧时间、内存、包体与加载时间。移除前清理项目对该模块的脚本引用、场景组件、表和存档消费方。卸载清单不会自动迁移或删除这些文件。
4. 库维护者执行 pnpm build、pnpm check 及相关端到端用例，提交说明包含负责人、版本、能力、使用例、兼容范围、失败样例、性能变化和回退方法。每个包至少测试正常路径、边界和异常；新增宿主能力还要覆盖老项目。遵守 AGENTS.md 和 git-release.md。

## 本轮落地

- [mod-response](../modules/mod-response/README.md)：格挡累积、反击窗口及属性倍率。
- [mod-expedition](../modules/mod-expedition/README.md)：撤离与阵亡结算。
- [mod-levelkit](../modules/mod-levelkit/README.md)：0.2 增加多层分区、楼层连接和回路检查；保留单层布局、净宽和路径检查、三维白模生成；[配套 Skill](../skills/aige-levelkit/SKILL.md)。以现有编辑器事务和命令接口接入，移除后保留生成的标准场景实体。
- [mod-storykit](../modules/mod-storykit/README.md)：剧情轨道、对白与相机关键帧、表演及补光。使用现有面板和只读命令，统一时间采样；[导演 Skill](../skills/aige-storykit/SKILL.md)。角色绑定、播放控制和剧情结算留在游戏内。
- [mod-particlekit](../modules/mod-particlekit/README.md)：系统、发射器、粒子与渲染七阶段模块栈。只在宿主源码注册扩展模块，数据文件不携带脚本。模拟与编辑器分离，播放预算由游戏限制；卸载保留导出的 JSON。
- 输入失焦时的按键释放属于所有项目共用的生命周期约束，放在运行时；具体长按阈值、动作队列、定位和演出由游戏维护。
- 宿主实现：packages/scripting/src/plugin.ts 与 modules.ts；目录和变更预览在 packages/editor-core/src/module-manager.ts；筛选在 packages/editor-ui/src/module-dialog.tsx。运行时与编辑器构建共用解析器。
- 当前限制：目录按需扫描本机模块；大规模远程分发还需要签名、锁文件、维护人、弃用迁移与缓存失效治理。
