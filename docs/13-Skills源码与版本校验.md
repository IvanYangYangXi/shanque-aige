# 13 Skills 源码与版本校验

## 1. 原则

- **免安装**。连接山雀 MCP 即可按需读取引擎 `skills/` 和已启用插件声明的资料。引擎与插件各自维护源码。宿主中的离线副本不会自动更新或删除。
- **版本号必须跟着内容走**：技能内容一改就必须升版本号，CI 和 pre-commit 会拦截“内容变了但版本号没动”的提交。
- **工程隔离**。没有绑定工程时使用启动 MCP 的引擎。绑定后跟随 Hub 选择，无法解析版本锁时报错。引擎没有对应指引时保留常规编辑工具，禁止跨版本回退。具体接口见 [MCP 接口](07-MCP接口.md)。

## 2. 目录

从编辑器「帮助 → AI 技能库」按岗位筛选、搜索和复制提示词。小窗口先展开「更多」。复制不会执行工具。将提示词粘贴到已连接山雀 MCP 的 Agent 中使用。切换工程或增删插件后重新打开面板。

- 策划含可玩性诊断、20 个可单独调用的机制与剧情分镜。先用 aige-playability 分析当前玩法，也可以调用 `skill_read(name="aige-design-combo")`。
- 美术分模型、场景、地编、材质、灯光与渲染。程序含脚本和云服务，QA 负责试玩与回归，通用含向导和发布。
- 技能保持同级目录。新增时同步登记 skills.json 和 aige-guide/references/catalog.json 的中英文标题、分类及示例指令。分类索引跟随向导安装并计入内容哈希，重复、漏登和未知名称都会阻止校验。更新后 bump 并重新构建编辑器。

```
engine/
├── skills/
│   ├── skills.json                 清单：版本号、技能列表、内容哈希
│   ├── aige-guide/                 SKILL.md + references/stages.md
│   ├── aige-assets/
│   ├── aige-scripting/
│   ├── aige-debug-loop/
│   ├── aige-render-perf/           SKILL.md + references/tiers.md
│   └── aige-share/                 SKILL.md（分享与发布流程）
├── tools/skills/aige-skills.mjs    管理脚本（Node ≥ 18，没有第三方依赖）
├── tools/check-skills-tools.mjs    技能里的工具名、参数和真实 MCP 是否一致（第 9 节）
└── .githooks/pre-commit            提交前执行 verify
```

## 3. 清单格式（skills.json）

```json
{
  "format": "aige.skills/1",
  "product": "山雀-AI游戏编辑器",
  "codename": "AIGE",
  "version": "0.1.0",
  "contentHash": "sha256:…",
  "skills": ["aige-guide", "aige-assets", "aige-scripting", "aige-debug-loop", "aige-render-perf", "aige-share"],
  "hashes": { "aige-guide": "sha256:…" }
}
```

- 每个技能的哈希：对技能目录里所有文件（按相对路径排序）计算 SHA-256；文本文件先把 CRLF 统一成 LF，避免 Windows 换行导致误报。
- 总哈希 `contentHash`：由各技能的“名称:哈希”拼接后再算一次 SHA-256。
- `contentHash`、`hashes` 和参考文件白名单 `references` 由 `bump` 生成。MCP 对外公布的文件摘要使用实际传输字节，保留换行格式。

### 插件携带指引

参考 [LevelKit 示例](../modules/mod-levelkit/package.json)。在含有效 `aige.plugin` 的引擎模块中添加同级 `aige.skills` 数组。每项填写 name 和中英文字段 role、roleEn、category、categoryEn、title、titleEn、prompt、promptEn。可选 references 数组列出支持文件。

- 模块 `@aige/mod-abc` 使用 `mod-abc-` 前缀。正文放在模块内的 `skills/<name>/SKILL.md`，YAML 的 name 必须与目录名一致，description 说明触发条件。参考资料仅允许 `references/<文件名>.md`、.json 或 .txt，文件名用英文、数字、短横线或下划线。
- 仅发布工程中声明且版本匹配的引擎插件，忽略工程本地模块。禁止链接、目录遍历和自动执行文件。每份资料最多 1 MiB，每项含正文最多 512 份、共 16 MiB。更新插件时维护插件自己的版本。
- `node tools/e2e-skills.mjs` 检查标准扩展、普通 MCP 工具及插件增删。编辑器以 Core 当前目录为准，插件指引显示来源包名。

## 4. 命令

| 命令 | 作用 |
|---|---|
| `catalog` | 无需安装，按岗位和分类浏览引擎内置技能 |
| `verify` | 检查源码内容和清单是否一致；不一致时退出码为 1（pre-commit 和 CI 用这个） |
| `bump [patch\|minor\|major\|x.y.z]` | 升级版本号，并写入新的哈希 |
| `export --skills-dir <空目录>` | 可选，向空目录导出内置技能，不改宿主设置 |
| `install --platform <平台> [--with-hook]` | 兼容旧版离线副本，仅显式传 --with-hook 时配置 SessionStart |
| `uninstall --platform <平台>` | 卸载由山雀安装的技能，并移除 hook |
| `status --platform <平台>` | 用人能读的格式列出各技能状态 |
| `check --platform <平台> --hook --offline-copy` | 仅检查显式订阅的离线副本 |
| `hash` | 打印各技能哈希 |

所有命令都在 `engine/` 目录下执行：`node tools/skills/aige-skills.mjs <命令>`。

**版本号规则**：只改措辞或修正错误用 patch；新增或删除步骤、规则、技能用 minor；对应的 MCP 接口有不兼容变更时用 major。

## 5. 旧版副本兼容

| 平台 | 技能目录 | hook 配置文件 | 状态 |
|---|---|---|---|
| WorkBuddy | `~/.workbuddy/skills/` | `~/.workbuddy/settings.json` | **已实现并已安装**（2026-12-11） |
| CodeBuddy Code | `~/.codebuddy/skills/` | `~/.codebuddy/settings.json` | 已实现，还没验证 |
| 通用 Agent | `--skills-dir <宿主技能目录>` | 不写入 | 支持 install / status / check / uninstall，见 08 |

- 安装时，每个技能目录里都会写一个 `.aige-install.json`，记录产品标识、技能名、版本、哈希、引擎路径、安装时间。只有带这个标记的目录才会被覆盖或卸载；如果遇到没有标记的同名目录，安装会**停止**，不会覆盖用户自己的技能。
- 每个技能都是先复制到临时目录，再替换原目录，中途失败不会留下装了一半的技能。
- 引擎里已经删掉的技能，如果之前装过（带标记），重新安装时会自动卸载。
- 修改 `settings.json` 之前会先备份成 `settings.json.bak-aige`；只增删包含 `aige-skills.mjs` 的 hook 项，其他 hook（比如 longmemory）不动。

## 6. 离线副本的可选校验

默认 MCP 接入不写入宿主配置。旧 hook 调用新版脚本时静默退出。需要继续检查离线副本时可使用 --with-hook，示例配置如下。

```json
{ "matcher": "startup", "hooks": [{ "type": "command", "command": "node \"<engine>/tools/skills/aige-skills.mjs\" check --platform workbuddy --hook --offline-copy", "timeout": 10 }] }
```

| 情况 | 判定 | hook 输出 |
|---|---|---|
| 全部一致 | ok | 没有输出 |
| 没装 | missing | 提示更新 |
| 已装版本或哈希和引擎不同 | outdated | 提示更新 |
| 已装副本被手动改过 | modified | 提示更新（会覆盖掉手动改动） |
| 引擎里已删除的技能还装着 | orphan | 提示更新（会自动卸载） |
| 同名目录不是山雀装的 | foreign | 提示，并说明安装会停止 |
| 引擎目录不存在或读取失败 | 出错 | 提示在新位置重新安装 |

不一致时输出：

```json
{ "systemMessage": "山雀 Skills 与引擎版本不一致（N 项），请更新",
  "hookSpecificOutput": { "hookEventName": "SessionStart", "additionalContext": "……要求在第一次回复时提示用户，并给出更新命令；用户同意后才执行……" } }
```

- `systemMessage` 会在界面上提示用户；`additionalContext` 会进入 agent 的上下文，让 agent 在第一次回复时提醒用户，并且要等用户同意后才执行更新。
- hook 命令用的是 PATH 里的 `node`。本机的 node 来自 WorkBuddy 自带的运行时（`~/.workbuddy/binaries/node/`）；如果别的平台的 hook 环境里没有 node，要在安装时改用绝对路径。

## 7. 日常流程

1. 修改 `engine/skills/` 下的技能。
2. `node tools/skills/aige-skills.mjs bump patch`（按第 4 节的规则选 patch、minor 或 major）。
3. `pnpm build && node tools/check-skills-tools.mjs`（`pnpm check` 也会跑），工具名和参数要和 MCP 一致。
4. 提交（pre-commit 会自动执行 verify）。
5. 重启 MCP 服务并刷新客户端工具列表，调用 `skill_list` 核对版本。无需安装副本。

## 8. 已验证的场景（2026-12-11，WorkBuddy 5.13.1）

| 场景 | 结果 |
|---|---|
| 全部一致时运行 hook | 没有输出，退出码 0 ✓ |
| 已装副本被修改 | 输出提示 JSON，判定为 modified ✓ |
| 引擎版本升级但没有重新安装 | 5 项判定为 outdated ✓ |
| 源码改了但没有 bump | verify 失败，退出码 1 ✓ |
| 重新安装后 | 全部恢复为 ok ✓ |
| 在真实的新 WorkBuddy 对话中触发 hook | **待用户验证**（WorkBuddy 可能需要先在 hooks 面板里确认新增的 hook） |

## 9. 技能和 MCP 工具一致性检查（2026-12-13）

`node tools/check-skills-tools.mjs [--strict] [--json]`，已接进 `pnpm check`（`check:skills-tools`）。

| 步骤 | 做法 |
|---|---|
| 取工具清单 | 真实启动 `aige mcp`（stdio，临时项目目录）调用 listTools，得到工具名和 inputSchema；没有构建（`packages/cli/dist/aige.mjs` 不存在）时跳过并提示，`--strict` 时算失败 |
| 扫描 | `skills/**/*.md` 里反引号包住、以 snake_case 工具名开头的片段（前缀和真实工具一致，例如 project_、run_、asset_；真实参数名 job_id、dry_run 等除外）；代码块不扫 |
| 工具名 | 技能引用了但 MCP 没有 → **错误**；只有登记在标题含“还没有提供”的章节、表格第一列里的名字才允许（算“待提供”；0.7.0 起 aige-guide 第 5 节没有登记任何项：tower-defense 模板已合并，写进第 0 节的模板表） |
| 待提供表过期 | 登记了但 MCP 已经提供 → 警告，提示从表里删掉 |
| 参数 | `tool(key=value, …)` 写法：参数名必须在 inputSchema 里，带引号的字符串值必须在枚举里（例如 `asset_manage(action="…")`、`run_control(tier="…")`、`sdk_docs(topic="…")`） |
| 输出 | 工具总数、引用次数、覆盖了多少个工具、待提供列表、技能里没提到的工具、错误和警告；有错误时退出码 1 |

2026-12-13 在 wp-skills 上的结果：MCP 35 个工具；7 个技能文件、213 处工具引用、覆盖全部 35 个工具；待提供 3 个（sim_run、perf_profile、editor_command）；0 错误、0 警告。故意写错的自测（不存在的工具、错误的 action 枚举值、不存在的参数）3 项都报错、退出码 1。

sim、hades 车道合并后的收尾已在 0.6.0（polish 车道）完成：3 个工具从“还没有提供”表删掉并按正式工具写，check-skills-tools 0 错误 0 警告。以后再有工具从分支合并进来时同样处理：重新 `pnpm build` 再跑，按“已经提供”的警告改技能，然后 bump minor。
## 10. 历史清单（2026-12-13 13:40）

Skills **0.13.5，6 个技能**：aige-guide、aige-assets、aige-scripting、aige-debug-loop、aige-render-perf、aige-share（白天新增，覆盖 project_share 和五个分享渠道；见 [16-分享与发布](16-分享与发布.md)）。0.13.3 只改 aige-guide 的编辑器卡顿引导：默认正常画质、画质只有正常 / 低两档（移除自动档）、软件渲染下阴影贴图与 MSAA 按后端适配。0.13.4 更新 aige-render-perf 的 tiers.md：T3 抗锯齿改为已接通的 TRAA（临时关 MSAA），接触阴影注明只在编辑视口渲染设置里用 SSAO 短半径近似提供。0.13.5 再更新 tiers.md：GTAO 接 `DenoiseNode` 空间降噪（修转动视角时斜面噪点）、接触阴影改成与 AO 叠加的独立开关，运行时 T3 按 `shadow.contact` 同步实现。check-skills-tools：MCP 42 个工具、技能文件 9 个、工具引用 307 处、覆盖 42 个工具，0 错误 0 警告。已执行 `node tools/skills/aige-skills.mjs install --platform workbuddy`，装到 `~/.workbuddy/skills`；连接器按 `node tools/mcp-install.mjs install` 重装，42 个工具且已信任。第 9 节里「35 个工具 / 7 个技能文件 / 213 处引用」是 wp-skills 车道当时的历史结果。
