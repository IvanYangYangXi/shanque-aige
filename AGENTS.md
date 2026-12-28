# 山雀 AIGE · 开发约定

本文件适用于整个仓库。人和 Agent 共用 [分支与发布规范](docs/git-release.md)。旧开发报告是历史记录，不是当前协作指令。

1. 开始前运行 `git status -sb`、`git fetch origin`，确认工作树、上游和基线。保留用户的未提交修改。延续同一任务时复用功能分支；新功能从最新 origin/main 建 feat/<主题>，普通修复用 fix/<主题>。不要在 main 直接开发或额外维护长期 develop。
2. main 是当前稳定开发线。release/X.Y 只接收该系列兼容修复。旧版问题从对应 release/X.Y 建 hotfix/X.Y-<主题>，先修维护线，再向仍受影响的较新维护线及 main 前移修复。正式版本只对应不可移动的 vX.Y.Z 标签。
3. 查看相关实现和测试再修改。运行 Node 24+ 与仓库指定 pnpm。改动 skills/ 后执行 `node tools/skills/aige-skills.mjs bump patch`（新增能力用 minor）。不得提交本机配置、工程、缓存、构建产物、密钥或发布包。
4. 提交前运行 `pnpm build`、`pnpm check`、相关端到端测试和 `git diff --cached --check`。只暂存本任务变更。涉及发布包时在 Windows x64 运行 `pnpm pack:engine`、`pnpm test:engine`。界面变化需真实验证。不要直接预览 dist/player/index.html；调试从工程启动，静态游戏通过 HTTP 服务打开 build/web。
5. **每次提交后自动推送到 GitHub 的同名分支**。检查 `git ls-remote origin refs/heads/<当前分支>` 是否等于本地 HEAD；若 hook 未推送，立即执行 `git push -u origin HEAD:refs/heads/<当前分支>` 并复核。失败时保留提交，说明原因；禁止强推、自动覆盖或发送无关分支和标签。
6. 更新主线和维护线走 PR，列出行为、验证和已知限制。提交后推送不等于批准合并、发布、删除分支或对外发送消息。仅在负责人明确要求时合并、创建正式标签或发布。完成后说明分支、提交、远端状态和验证结果。
7. **每次完成任务后，主动打开山雀编辑器供用户验收。** 在最终回复前，使用本次构建打开与任务相关的工程和场景，确认编辑器可访问，并保留可见窗口。已有窗口时优先复用，保护未保存的修改。若未指定工程，优先打开能展示本次改动的验收工程。仅打开 Hub 或运行无头测试不算完成此步骤。若启动失败，说明具体原因和已尝试的处理方式。
