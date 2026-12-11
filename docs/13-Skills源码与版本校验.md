# 13 Skills 源码与版本校验

## 1. 原则

- **唯一来源**：Skills 的源码只放在引擎仓库的 `engine/skills/` 下，和引擎代码一起做版本管理。各 agent 平台上装的都是副本，**禁止**直接修改副本。
- **版本号必须跟着内容走**：技能内容一改就必须升版本号，CI 和 pre-commit 会拦截“内容变了但版本号没动”的提交。
- **新对话自动校验**：支持 SessionStart hook 的平台，每次新对话开始时自动比对已装副本和引擎源码；一致就什么也不输出（不占上下文），不一致就提示用户更新。

## 2. 目录

```
engine/
├── skills/
│   ├── skills.json                 清单：版本号、技能列表、内容哈希
│   ├── aige-guide/                 SKILL.md + references/stages.md
│   ├── aige-assets/
│   ├── aige-scripting/
│   ├── aige-debug-loop/
│   └── aige-render-perf/           SKILL.md + references/tiers.md
├── tools/skills/aige-skills.mjs    管理脚本（Node ≥ 18，没有第三方依赖）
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
  "skills": ["aige-guide", "aige-assets", "aige-scripting", "aige-debug-loop", "aige-render-perf"],
  "hashes": { "aige-guide": "sha256:…" }
}
```

- 每个技能的哈希：对技能目录里所有文件（按相对路径排序）计算 SHA-256；文本文件先把 CRLF 统一成 LF，避免 Windows 换行导致误报。
- 总哈希 `contentHash`：由各技能的“名称:哈希”拼接后再算一次 SHA-256。
- `contentHash` 和 `hashes` 都由 `bump` 命令写入，**禁止**手工编辑。

## 4. 命令

| 命令 | 作用 |
|---|---|
| `verify` | 检查源码内容和清单是否一致；不一致时退出码为 1（pre-commit 和 CI 用这个） |
| `bump [patch\|minor\|major\|x.y.z]` | 升级版本号，并写入新的哈希 |
| `install --platform <平台> [--no-hook]` | 安装或更新到指定平台，同时配置 SessionStart hook |
| `uninstall --platform <平台>` | 卸载由山雀安装的技能，并移除 hook |
| `status --platform <平台>` | 用人能读的格式列出各技能状态 |
| `check --platform <平台> --hook` | 给 hook 用：一致时没有输出，不一致时输出 SessionStart JSON |
| `hash` | 打印各技能哈希 |

所有命令都在 `engine/` 目录下执行：`node tools/skills/aige-skills.mjs <命令>`。

**版本号规则**：只改措辞或修正错误用 patch；新增或删除步骤、规则、技能用 minor；对应的 MCP 接口有不兼容变更时用 major。

## 5. 安装位置和状态

| 平台 | 技能目录 | hook 配置文件 | 状态 |
|---|---|---|---|
| WorkBuddy | `~/.workbuddy/skills/` | `~/.workbuddy/settings.json` | **已实现并已安装**（2026-12-11） |
| CodeBuddy Code | `~/.codebuddy/skills/` | `~/.codebuddy/settings.json` | 已实现，还没验证 |
| Codex / Cursor / OpenCode | — | — | 以后再说（Q6） |

- 安装时，每个技能目录里都会写一个 `.aige-install.json`，记录产品标识、技能名、版本、哈希、引擎路径、安装时间。只有带这个标记的目录才会被覆盖或卸载；如果遇到没有标记的同名目录，安装会**停止**，不会覆盖用户自己的技能。
- 每个技能都是先复制到临时目录，再替换原目录，中途失败不会留下装了一半的技能。
- 引擎里已经删掉的技能，如果之前装过（带标记），重新安装时会自动卸载。
- 修改 `settings.json` 之前会先备份成 `settings.json.bak-aige`；只增删包含 `aige-skills.mjs` 的 hook 项，其他 hook（比如 longmemory）不动。

## 6. 新对话自动校验

hook 配置（安装脚本会自动写入）：

```json
{ "matcher": "startup", "hooks": [{ "type": "command", "command": "node \"<engine>/tools/skills/aige-skills.mjs\" check --platform workbuddy --hook", "timeout": 10 }] }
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
3. 提交（pre-commit 会自动执行 verify）。
4. 本机执行 `install --platform workbuddy`；其他机器拉取代码后，下一次新对话会自动收到更新提示。

## 8. 已验证的场景（2026-12-11，WorkBuddy 5.13.1）

| 场景 | 结果 |
|---|---|
| 全部一致时运行 hook | 没有输出，退出码 0 ✓ |
| 已装副本被修改 | 输出提示 JSON，判定为 modified ✓ |
| 引擎版本升级但没有重新安装 | 5 项判定为 outdated ✓ |
| 源码改了但没有 bump | verify 失败，退出码 1 ✓ |
| 重新安装后 | 全部恢复为 ok ✓ |
| 在真实的新 WorkBuddy 对话中触发 hook | **待用户验证**（WorkBuddy 可能需要先在 hooks 面板里确认新增的 hook） |
