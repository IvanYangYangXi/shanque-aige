# 山雀-AI游戏编辑器（AIGE）

> 品牌名“山雀”，项目代号 AIGE（AI Game Editor）。目前在内网试用阶段。

山雀是一个**不内置 AI 对话**的 3D 游戏编辑器和引擎（Web 技术栈：three.js + Rapier + recast + Electron）。对话、模型和计费都留在外部 agent（首期是 WorkBuddy）里，山雀通过 MCP 和 Skills 提供“做游戏”的能力：创作流程引导、策划和配表、资产管理、3D 场景编辑（2.5D 俯视角优先）、运行调试、无头模拟，以及性能分档。

## 目录

| 目录 | 内容 |
|---|---|
| `docs/` | 开发文档，入口是 [docs/README.md](docs/README.md) |
| `skills/` | Skills 源码（唯一来源），带版本清单 `skills.json` |
| `tools/skills/` | Skills 的校验、版本号、安装和会话启动校验脚本 |
| `poc/` | 概念验证代码（不进入产品） |

游戏项目**不放在**这个仓库里（见 docs/03 和决策 D10）。

## 快速开始

```bash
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
- 下一步：修复 PoC-1 的问题，做 PoC-2（野外压测）和 PoC-3（集显与手机浏览器），然后开始 M1 骨架
