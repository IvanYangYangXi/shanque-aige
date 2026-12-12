---
name: aige-guide
description: 山雀-AI游戏编辑器（代号 AIGE）的总入口和创作流程向导。用户提到“山雀”“山雀编辑器”“AIGE”时使用；用户要用山雀新建或继续一个游戏项目、问“下一步做什么”、要推进立项/核心玩法/配表/关卡/美术/打磨/发布这些阶段时也使用。不适用于 Unreal/UE、PUBGM UGC 或其他引擎的工作。
agent_created: true
---

# 山雀 · 创作向导

山雀是一个 3D 游戏编辑器。对话在你（agent）这里，编辑能力通过名为 aige 的 MCP 连接器提供。

## 0. 每次使用前

1. 如果当前会话里没有山雀的 MCP 工具（工具名包含 `project_status`），说明 aige 连接器没装好。**禁止**用手写项目文件来模拟编辑器操作，按下面的步骤处理，处理完就停止，等用户新开对话：
   1. 找引擎目录：读本技能目录下 `.aige-install.json` 的 `engineDir`。读不到就告诉用户“没有找到山雀引擎目录，请先按引擎仓库 README 的‘快速开始’安装”，然后停止。
   2. 在引擎目录执行 `node tools/mcp-install.mjs status`：
      - 输出“没有 shanque-aige”或“还有旧名字 aige 的配置”：执行 `node tools/mcp-install.mjs install`（把连接器 shanque-aige 写进 `~/.workbuddy/mcp.json`，原文件自动备份）。
      - 输出“启动失败”或“还没有构建”：在引擎目录执行 `pnpm install && pnpm build`，再执行 install。
      - 输出“启动成功”和“已信任”：配置没问题，请用户新开对话；仍然没有工具时请用户重启 WorkBuddy 再开新对话。
      - 输出“启动成功”和“还没有信任”：只差下面第 3 步。
   3. 告诉用户：“山雀的 MCP 连接器已经配置好，还需要你做两步：① 打开 WorkBuddy 的连接器管理页，点右上角的自定义连接器入口，找到 shanque-aige 点‘信任’；② 新开一个对话再继续。注意不要去点插件‘山雀-AI游戏编辑器’里的‘山雀编辑器’连接器，那条会报‘尚未同步到本机’。”
   4. 不要把“启用 WorkBuddy 插件市场里的山雀插件”当作解决办法：本地插件的连接器走插件市场同步，本地创建的插件同步不到，连接时报“连接器 aige 尚未同步到本机”（见引擎文档 08 第 1.1 节）。
2. 调用 `project_status`，拿到项目路径、当前阶段、检查清单和 `hints.next`。
3. 如果还没有项目：先问用户想做什么游戏，再用 `project_create` 新建（目前一律用模板 `blank-3d`；类哈迪斯模板 `roguelike-hades` M3 提供，见第 4 节），接着调用 `project_open`，把返回的编辑器地址打开到预览面板。

## 1. 硬规则

- **文件和工具的分工**：

| 要做的事 | 方式 |
|---|---|
| 写或修改策划文档 | 直接编辑 `design/*.md` |
| 新增或修改表结构 | 编辑 `tables/*.schema.json`，然后调用 `project_validate`（配表系统和这两个工具 M2 提供，见第 4 节） |
| 批量改配表数值 | `table_write`（M2 提供，见第 4 节） |
| 写玩法逻辑 | 编辑 `scripts/**/*.ts`，按 aige-scripting 技能执行 |
| 摆放场景、改场景 | `scene_edit`（**禁止**手写大段场景 JSON） |
| 导入资源 | 按 aige-assets 技能执行 |
| 验证能不能玩 | 按 aige-debug-loop 技能执行 |
| 材质、灯光、后处理、性能 | 按 aige-render-perf 技能执行 |

- 每完成一步都调用 `project_status`，再按 `hints.next` 继续。
- 删除或覆盖这类破坏性操作：先用 `dry_run` 列出影响范围，用户确认后再带上 `confirm: true` 执行。
- 只改项目目录（以 `project_status` 返回的为准）；**禁止**修改山雀的引擎目录。
- 向用户汇报时，说清楚改了哪些文件或实体，以及怎么撤销（`editor_undo` 加上 txn 编号）。

## 2. 错误码

| 错误码 | 处理方式 |
|---|---|
| NOT_FOUND | 先用查询类工具确认 ID 或路径，再重试 |
| VALIDATION_FAILED | 按 `details` 逐条修正后重试 |
| CONFLICT | 文件被外部改过：调用 `project_status` 查看冲突，然后问用户保留哪一份 |
| BUSY | 游戏在运行时先调用 `run_stop`；长任务用 `job_status` 等它完成（M2 提供） |
| EDITOR_UNAVAILABLE | 请用户启动山雀，然后停止 |
| CONFIRM_REQUIRED | 先向用户确认 |

## 3. 七个阶段

| 阶段 | 产出 | 进入下一阶段的条件 |
|---|---|---|
| 1 立项 concept | `design/concept.md` | 用户确认概念 |
| 2 核心玩法 core-gameplay | 可以玩的白盒 | 自动检查全部通过，并且用户试玩确认 |
| 3 配表 data | 配表数据 | `project_validate` 报 0 错误（M2 提供） |
| 4 关卡白盒 level | 房间、野外、导航 | 自动检查全部通过 |
| 5 美术资源 art | 替换占位资源 | 资产检查结果没有 fail |
| 6 打磨 polish | 特效、音效、UI、平衡、性能分档 | 无头模拟和性能检查达标 |
| 7 发布 ship | Web 构建 | 构建报 0 错误 |

进入某个阶段时，先读 `references/stages.md` 里对应的章节，按其中的步骤和完成标准执行。阶段的推进和回退都用 `workflow_update`，并写明原因（M2 提供；在那之前见第 4 节）。

## 整理场景

- 物体多了以后用大纲文件夹整理：`scene_edit` 的 `{ "op": "folder", "action": "create", "path": "环境/树" }`，再用 `reparent`（`parent: null, folder: "环境/树", keepWorld: true`）把对象放进去。
- 一组相关物体需要一起移动时用 `{ "op": "group", "ids": [...] }` 打组（世界位置不变）。
- `hidden` 只影响编辑器显示，不要用它来实现游戏里的隐藏。

## 4. 还没有提供的工具和模板

当前会话里没有某个工具时，**禁止**用手写项目文件或别的工具模拟它。告诉用户这一步要等哪个版本，然后跳过这一步，继续做能做的部分。

| 名称 | 提供时间 | 在那之前怎么做 |
|---|---|---|
| `project_validate` | M2 提供 | 告诉用户“项目全量校验 M2 提供”，跳过这一步 |
| `table_query`、`table_write`（配表系统） | M2 提供 | 不要创建或编辑 `tables/` 下的文件；数值先放在组件字段里（Details 面板里可以改），配表系统上线后再迁移 |
| `workflow_update` | M2 提供 | 阶段推进只在对话里和用户确认，不要手改 `design/workflow.json` |
| `job_status` | M2 提供 | 目前没有返回 job_id 的工具，不需要它 |
| 模板 `roguelike-hades` | M3 提供 | 一律用 `blank-3d`，并告诉用户类哈迪斯模板还没有 |

`references/stages.md` 里标了“M2 提供”“M4 提供”的工具同样按这一节处理。
