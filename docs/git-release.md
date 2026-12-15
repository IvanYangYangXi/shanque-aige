# 山雀 Git 分支与发布规范

山雀采用稳定主线、短期功能分支、按需维护的版本线和不可变标签。main 已承担集成角色，额外的长期 develop 会多一次同步和冲突处理。

| 名称 | 起点和用途 | 如何结束 | Hub |
|---|---|---|---|
| main | 当前主版本，随时可构建、可验收 | 长期保留，只合入通过检查的 PR | Git 稳定主线 |
| feat/主题、fix/主题、chore/主题 | 最新 origin/main；一次只处理一个主题 | PR 合入 main，确认无独有工作及开放 PR 后按需清理 | 不列出 |
| release/X.Y | 从通过验收的 main 提交切出，或从已有 vX.Y.Z 恢复该维护线 | 只收修复、版本号及发布说明；停止维护后保留标签 | Git 版本维护 |
| hotfix/X.Y-主题 | 从 release/X.Y 创建 | 先经 PR 合入维护线，按旧到新顺序向前移植修复，最后进 main | 不列出 |
| vX.Y.Z | 维护线的已验收提交，使用附注标签 | 不移动、不覆盖，修复发布新的补丁号 | 固定 Git 源码与正式 Release ZIP |

例如 0.2 发布后 main 开发 0.3，0.2.1 的问题从 release/0.2 修复，发布 v0.2.2；用单独 PR 将修复 cherry-pick -x 到 main，不把旧版本号或整条维护线合回主线。跨次版本升级由用户显式选择。旧工程继续绑定原构建。

## 日常操作

- 新工作区确认 origin 是预期的 GitHub 仓库，再运行 `git config --local core.hooksPath .githooks` 和 `git config --local shanque.autoPush true`。后者仅控制本机 post-commit。Node 不在 PATH 时可用 `git config --local shanque.nodePath "<node 绝对路径>"` 指定提交前检查的运行时。未启用 hook 的 Agent 也必须按 [AGENTS.md](../AGENTS.md) 主动推送并核对 SHA。
- 钩子只推同名约定分支；detached HEAD、变基及连续拣选途中不自动推送。完成这些操作后由开发者核对分支再推送。关闭本机钩子的推送：`git config --local shanque.autoPush false`。Git 的 post-commit 失败不会撤销提交，不能只看 commit 返回码。
- 推荐 GitHub 分支规则：main、release/* 要求 PR、构建与测试通过，禁止强推和删除；v* 限制创建者并禁止改写。仓库内规范不代表远端保护已生效。
- 只清理已合并且不再使用的短分支。压缩合并后须核验 PR 和内容，不仅按时间或祖先判断。

## 版本发布

1. 发布负责人确认维护线、补丁号、更新说明和回退版本。根 package.json、packages/core/src/index.ts 的 ENGINE_VERSION 和桌面版版本应一致，更新模板兼容范围并核对锁文件。Skills 使用独立版本。
2. 在干净检出上运行构建、检查、端到端测试与本地制包。开发包位于 build/releases/local，release=false，不可作为正式包上传。正式发布经批准才创建并单独推送 vX.Y.Z 标签。
3. Windows x64 工作流验证标签、版本及维护线归属，按锁文件构建并测试便携包。GitHub Release 只使用配对的 shanque-engine-win32-x64.zip 与同名 .json 清单；不要使用 GitHub 自动生成的 Source code (zip)。正式包包含运行时、原生依赖、模板、Skills、编辑器和启动器。
4. 在发布页核对标签与提交，检查 [Hub](hub.md) 的 ZIP 列表、安装、创建工程、升级及回退。失败时先停止推广，有问题的版本用新补丁替代；已安装用户切回旧构建，已升级工程从备份恢复。
