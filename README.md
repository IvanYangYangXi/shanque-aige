<p align="center"><img src="brand/shanque-128.png" width="76" alt="山雀"></p>
<h1 align="center">山雀 Shanque · AI Game Editor</h1>
<p align="center"><strong>简体中文</strong> · <a href="README.en.md">English</a></p>

**在同一个 2D / 3D 编辑器里，和你的 AI 助手一起做游戏。** 在视口里搭关卡，用 TypeScript 写玩法，让助手通过 MCP 改数值、跑模拟，再亲手试玩。编辑器可以独立使用，接入 AI 时沿用你自己的助手和模型。

[运行示例](#start) · [复现实验](#experiment) · [接入助手](#agent) · [开发文档](docs/README.md) · [报告问题](https://github.com/IvanYangYangXi/shanque-aige/issues)

![山雀编辑器中暂停在半空的 Sky Hop 角色，右侧是精灵属性，下方是关卡资源](docs/images/sky-hop-zh.png)

**跳得更高，能多吃一枚金币吗？** 我们把图中角色的起跳速度从 14 调到 16，让同一个机器人各跑 20 局。两组都全部通关，跳得更高的那组平均少拿了一枚金币。[查看脚本](templates/platformer-2d/scripts/game.ts) · [查看机器人](templates/platformer-2d/scripts/bot.ts)

<a id="start"></a>
## 先玩一局

需要 Git、Node.js 24+ 和 pnpm 12.29.0。游戏工程会建在仓库外的同级目录，运行示例无需 AI 账号。

```sh
git clone https://github.com/IvanYangYangXi/shanque-aige.git
cd shanque-aige
pnpm install --frozen-lockfile
pnpm build
node packages/cli/dist/aige.mjs new sky-hop --dir ../Projects --template platformer-2d --display-name "Sky Hop"
node packages/cli/dist/aige.mjs open ../Projects/sky-hop --browser
```

点 **▶ 运行** 或按 **Ctrl+P**。用 **A / D** 移动，按住 **空格** 跳得更高，按 **R** 重来。停止后，选中大纲里的 `Player` 查看组件。

**中英切换**　Hub、编辑器和机器人实验室都可用 **EN / 中文** 切换语言。试玩和仿真会继续运行，工程名称和游戏文字保持原样。

<a id="experiment"></a>
## 复现这次跳跃实验

1. 在仓库根目录运行下面的命令。它通过本地 MCP 调用 `sim_run`，无需打开聊天客户端。
2. 打开编辑器底部的 **配表 → tuning**，把 `default` 行的 `jumpSpeed` 从 `14` 改到 `16`，提交输入并保存。
3. 再跑一次命令，对比 `summary.outcomes` 和 `summary.totals.coins.mean`。想找到漏掉的金币，可以在试玩时暂停并单步观察。

```sh
node tools/mcp-call.mjs --project ../Projects/sky-hop sim_run '{"runs":20,"duration":90,"bot":{"name":"runner"},"wait_ms":30000}'
```

| 起跳速度 | 通关 | 平均金币 | 平均跳跃次数 |
| --- | ---: | ---: | ---: |
| 14（模板默认值） | 20 / 20 | 13 | 7 |
| 16 | 20 / 20 | 12 | 7 |

这是内置关卡和固定机器人策略的一次本地回归测试。每组的 20 局结果一致，不能据此推断真人玩家的表现。

<a id="agent"></a>
## 让助手接手下一次实验

运行 `node tools/mcp-install.mjs print --hub`，把输出合并到支持本地 stdio 的 MCP 客户端。TOML 配置加 `--format toml`，VS Code 加 `--format vscode`。[完整接入说明](docs/08-Agent接入与创作流程.md)

连接山雀 MCP 即可使用技能库，无需向 Agent 安装副本。可直接描述任务，例如「用山雀分析当前游戏为什么单调，给出两个可验证的调整建议」。在「帮助 → AI 技能库」复制指定技能的调用提示词。老连接器升级后重启 MCP 服务并刷新工具列表。

> 打开 sky-hop，保持关卡和机器人脚本不变。分别测试 jumpSpeed 为 14、15、16 时的通关率和平均金币数，每组 20 局。用表格比较结果，最后恢复原值。

需要给朋友试玩时，运行 `node packages/cli/dist/aige.mjs build web ../Projects/sky-hop --serve`，打开终端打印的本机地址。Web 文件在工程的 `build/web/` 目录里。

## 换一个起点

| 想做什么 | 从哪里开始 |
| --- | --- |
| 设计塔防波次，比较不同炮塔的表现 | [塔防模板](templates/tower-defense/) · [玩法模块](modules/) |
| 做 3D 场景，调镜头和动画 | [空白 3D](templates/blank-3d/) · [第三人称示例](examples/third-person-demo/) · [动作肉鸽](templates/roguelike-hades/) |
| 加账号、云存档和排行榜 | [牧场模板](templates/farm-3d/) · [山雀云](packages/shanque-cloud/) |
| 开发编辑器工具或游戏插件 | [React 编辑器](packages/editor-ui/src/) · [运行时](packages/runtime/src/) · [插件规范](docs/runtime-plugins.md) |
| 试验物理控制和仿真 | [MuJoCo 机器人实验室](docs/机器人实验室.md) |

## 一起改进山雀

**如果你想把这套玩法测试用到自己的游戏里，欢迎点右上角的 Star ⭐ 收藏山雀。** 也欢迎[提交 Issue](https://github.com/IvanYangYangXi/shanque-aige/issues)，告诉我们用了哪个模板、改了什么、期待看到什么结果。

开发前请读 [AGENTS.md](AGENTS.md) 和[分支规范](docs/git-release.md)，改完运行 `pnpm build` 和 `pnpm check`。欢迎补充[英文界面翻译](docs/i18n.md)、示例和回归测试。

[山雀 Hub](docs/hub.md) · [架构](docs/02-总体架构.md) · [MCP 接口](docs/07-MCP接口.md) · [开发命令与历史记录](docs/development-notes.md)
