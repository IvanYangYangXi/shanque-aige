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
| `tools/` | 构建、分层检查、自测（e2e-m1、e2e-assets、ui-smoke）、MCP 调试（mcp-call）、MCP 连接器安装（mcp-install）、插件同步、开发期命令行注册 |
| `poc/` | 概念验证代码（不进入产品） |

游戏项目**不放在**这个仓库里（见 docs/03 和决策 D10）。

## 快速开始

```bash
# 安装依赖并构建（需要 Node ≥ 24、pnpm 12；Node 22.23 实测也能构建并通过全部自测，pnpm 会给 engine 警告）
pnpm install
pnpm build
pnpm check            # 类型检查 + 分层检查 + 测试 + Skills 校验

# 开发期把 aige 命令行注册到 ~/.local/bin，然后新建并打开项目
# 插件的 MCP 用 `aige mcp` 启动，aige 必须在 PATH 里；~/.local/bin 不在 PATH 时用 --bin 指到已在 PATH 的目录，
# Windows 上可以用 npm 全局目录：node tools/dev-link.mjs --bin "%APPDATA%/npm"
node tools/dev-link.mjs
aige new my-game --dir ../projects
aige open ../projects/my-game   # 打印编辑器地址，在浏览器或 WorkBuddy 预览面板打开

# 安装 aige MCP 连接器到 WorkBuddy（必做，否则对话里没有山雀的工具）
# 以 shanque-aige 为名写进 ~/.workbuddy/mcp.json；然后在 WorkBuddy 连接器管理页右上角的自定义连接器里对 shanque-aige 点“信任”，再新开对话
# 本地插件的连接器连不上（报“连接器 aige 尚未同步到本机”），不能代替这一步，也不要安装本地插件（见 docs/08 第 1.1 节）
node tools/mcp-install.mjs install --projects-root ../projects
node tools/mcp-install.mjs status      # 按配置真实启动一次，应列出 19 个工具，并显示是否已信任

# （暂不要执行）同步并注册 WorkBuddy 插件，等宿主支持本地插件的连接器后再用
# 注册用 WorkBuddy 内置 plugin-creator 技能的 scripts/validate_plugin.py 和 register_plugin.py，参数是同步后的插件目录
node tools/plugin-sync.mjs

# M1 验收自测（第 2 段需要先打开第 1 段输出的编辑器地址）
node tools/e2e-m1.mjs setup --root ../projects --name m1-demo
node tools/e2e-m1.mjs play --project ../projects/m1-demo

# 资产/材质/天光自测（真实 MCP）和编辑器界面测试（Playwright + 本机 Edge；加 &backend=webgl2 测 WebGL2）
# 两者都需要编辑器页面开着；必须先跑 e2e-assets，界面测试依赖它建的材质、材质球和带贴图的模型
# 测试素材：node poc/preview-panel/make-test-assets.js 生成 poc-cube.glb、poc-textured-cube.glb、poc-checker.png
node tools/e2e-assets.mjs --project ../projects/m1-demo --sources poc/preview-panel/test-assets --checker poc/preview-panel/test-assets/poc-checker.png
# 默认从 `npm root -g`/@playwright/cli 找 playwright-core；装的是 playwright 包时用 --playwright 指过去
node tools/ui-smoke.mjs --url "<编辑器地址>" --project ../projects/m1-demo --shots ../projects/m1-demo/.aige [--playwright <playwright-core 目录>]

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
- M1 追加：UE 式视口操作、选中描边、资产管理与拖放导入、材质系统（菲涅尔描边/闪烁、dither 半透、贴图槽）、天光（6 方向颜色或 HDR）
- 验收反馈修改（文档 v0.5～v0.8）：G 游戏视图、天光 6 方向独立控制、模型材质槽、贴图查看器、模型缩略图、大纲（文件夹/打组/显示隐藏）、资源目录与右键菜单、阴影自适应；MCP 19 个工具，Skills 0.3.1，插件 0.3.0
- 2026-12-12 在新机器上复现环境并重跑全部自测：pnpm check（38 个测试）、e2e-m1 18 项、e2e-assets、ui-smoke（WebGPU 79 项 / WebGL2 80 项）全部通过（见 docs/10 第 1.4 节）
- 2026-12-12 发现本地插件的连接器不会进入对话，新增 `tools/mcp-install.mjs` 改用自定义 MCP 配置安装，连接器名用 shanque-aige 避开和插件同名被顶掉（docs/08 第 1.1 节），aige-guide 技能在缺少工具时按此引导
- 2026-12-12 M1 在 WorkBuddy 对话里验收通过（自定义连接器 shanque-aige）
- 下一步：M2 能力补全（脚本闭环优先）；PoC-2 野外压测；PoC-3 等设备