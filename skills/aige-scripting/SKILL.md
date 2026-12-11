---
name: aige-scripting
description: 山雀-AI游戏编辑器（AIGE）的 TypeScript 玩法脚本规范和热更新自测流程。在山雀项目里新增或修改组件、系统、玩法逻辑、编辑器扩展，或者修复脚本报错时使用。不适用于 Unreal/UE、Unity 或其他引擎的脚本。
agent_created: true
---

# 山雀 · 脚本规范

如果当前会话里没有山雀的 MCP 工具（工具名包含 `project_status`），说明山雀编辑器未安装或未启动。处理方式：告诉用户“山雀编辑器尚未连接”，请用户先启动山雀（或安装后在 WorkBuddy 启用山雀插件），然后停止。**禁止**用手写项目文件来模拟编辑器操作。

## 规则（会被 lint 拦截）

1. 只能从 `@aige/sdk` 导入引擎 API。逻辑脚本**禁止**导入 three、Rapier 或使用 DOM；渲染相关的扩展只能写在 `clientOnly` 系统里，并通过 `@aige/sdk/render` 访问。
2. **禁止**使用 `Math.random` 和 `Date.now`，改用 `rng` 和 `time`，这样同一个种子能复现，无头模拟也能跑。
3. 数值放进配表，脚本里只引用配表。
4. 脚本放在 `scripts/` 下；编辑器扩展放在 `scripts/editor/` 下。**禁止**修改引擎目录。
5. 用到不熟悉的 API 前，先调用 `sdk_docs` 查询，不要凭印象写。

## 写法示例

```ts
import { defineComponent, defineSystem, t } from '@aige/sdk';

export const Frozen = defineComponent('Frozen', {
  slow: t.number(0.5, { min: 0, max: 1, label: '减速比例' }),
  remain: t.number(3, { min: 0, label: '剩余秒数' }),
});

export const FrozenTick = defineSystem({
  name: 'FrozenTick', phase: 'logic', query: [Frozen],
  update({ entities, dt }) {
    for (const e of entities) { const f = e.get(Frozen); f.remain -= dt; if (f.remain <= 0) e.remove(Frozen); }
  },
});
```

## 改完之后的闭环

1. 调用 `script_check`，类型错误和 lint 错误清零。
2. 运行中的游戏会自动热更新；如果组件结构变了，按提示重启当前场景。
3. 按 aige-debug-loop 技能验证行为。
