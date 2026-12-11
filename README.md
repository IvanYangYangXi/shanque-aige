# 山雀-AI游戏编辑器（AIGE）

> 品牌名“山雀”，项目代号 AIGE（AI Game Editor）。目前在内网试用阶段。

山雀是一个**不内置 AI 对话**的 3D 游戏编辑器和引擎（Web 技术栈：three.js + Rapier + recast + Electron）。对话、模型和计费都留在外部 agent（首期是 WorkBuddy）里，山雀通过 MCP 和 Skills 提供“做游戏”的能力：创作流程引导、策划和配表、资产管理、3D 场景编辑（2.5D 俯视角优先）、运行调试、无头模拟，以及性能分档。

## 目录

| 目录 | 内容 |
|---|---|
| `docs/` | 开发文档，入口是 [docs/README.md](docs/README.md) |
| `skills/` | Skills 源码（唯一来源），带版本清单 `skills.json` |
| `tools/skills/` | Skills 的校验、版本号、安装和会话启动校验脚本 |
| `packages/` | 引擎和编辑器源码（core、sdk、runtime、editor-core、editor-ui、mcp、cli） |
| `templates/` | 预置模板（M1 只有 blank-3d） |
| `plugin-workbuddy/` | WorkBuddy 插件源码 |
| `tools/` | 构建、分层检查、自测（e2e-m1、e2e-assets、ui-smoke）、MCP 调试（mcp-call）、插件同步、开发期命令行注册 |
| `poc/` | 概念验证代码（不进入产品） |

游戏项目**不放在**这个仓库里（见 docs/03 和决策 D10）。

## 快速开始

```bash
# 安装依赖并构建（需要 Node ≥ 22、pnpm）
pnpm install
pnpm build
pnpm check            # 类型检查 + 分层检查 + 测试 + Skills 校验

# 开发期把 aige 命令行注册到 ~/.local/bin，然后新建并打开项目
node tools/dev-link.mjs
aige new my-game --dir ../projects
aige open ../projects/my-game   # 打印编辑器地址，在浏览器或 WorkBuddy 预览面板打开

# 同步并注册 WorkBuddy 插件（之后在插件市场的本地插件里启用）
node tools/plugin-sync.mjs

# M1 验收自测（第 2 段需要先打开第 1 段输出的编辑器地址）
node tools/e2e-m1.mjs setup --root ../projects --name m1-demo
node tools/e2e-m1.mjs play --project ../projects/m1-demo

# 资产/材质/天光自测（真实 MCP）和编辑器界面测试（Playwright + 本机 Edge；加 &backend=webgl2 测 WebGL2）
node tools/e2e-assets.mjs --project ../projects/m1-demo --sources <放 glb/fbx 的目录>
node tools/ui-smoke.mjs --url "<编辑器地址>" --project ../projects/m1-demo --shots ../projects/m1-demo/.aige

# 开启提交前检查（克隆后执行一次）
git config core.hooksPath .githooks

# 把 Skills 安装到 WorkBuddy，并配置新对话自动做版本校验
node tools/skills/aige-skills.mjs install --platform workbuddy
node tools/skills/aige-skills.mjs status --platform workbuddy

# 运行预览面板 PoC（默认 http://localhost:5199）
cd poc/preview-panel && npm install && node make-test-assets.js && node server.js
```

PoC 默认读写 `../projects/poc-sandbox`（也就是和 engine 目录同级的 projects 目录），可以用 `PROJECT_DIR` 环境变量指定其他项目。

## 当前进度

- 方案和开发文档 v0.2
- PoC-1：预览面板承载编辑器，自动测试项已通过，还有已知问题（见 docs/11）
- Skills v0.1.0 已安装到 WorkBuddy
- M1 骨架：Core、最小编辑器、运行时（ECS + three + Rapier）、MCP 12 个工具、WorkBuddy 插件初版，验收自测 18 项通过（见 docs/10 第 1.1 节）
- M1 追加：UE 式视口操作、选中描边、资产管理与拖放导入、材质系统（菲涅尔描边/闪烁、dither 半透、贴图槽）、天光（6 方向颜色或 HDR），MCP 18 个工具，Skills 0.2.0
- 下一步：在 WorkBuddy 对话里走一遍验收；PoC-2 / PoC-3；M2 能力补全