# 空白 3D 项目

由山雀-AI游戏编辑器（AIGE）的 `blank-3d` 模板创建：一块地面、太阳光、天光和一台 2.5D 俯视主相机。

- 场景：`scenes/main.scene.json`（请通过编辑器或 MCP 的 scene_edit 修改，不要手写大段 JSON）
- 设置：`settings/`
- 工作流状态：`design/workflow.json`- 脚本：`scripts/**/*.ts`（只能从 `@aige/sdk` 导入；API 用 MCP 的 `sdk_docs(topic="sdk")` 查看，写完用 `script_check` 检查）
- 输入动作：`settings/input.json`（键名用 KeyboardEvent.code，鼠标键为 Mouse0 / Mouse1 / Mouse2）
- `tsconfig.json` 让 VS Code 有 SDK 的补全；`.aige/tsconfig.base.json` 由编辑器自动生成
