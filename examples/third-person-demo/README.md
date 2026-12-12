# 第三人称小 demo（examples/third-person-demo）

docs/02 第 3 节第 3 条的验收用例：从 blank-3d 空白项目出发，**只写项目脚本、不改引擎代码**，做一个模板里没有的玩法。
这个目录里的文件全部由 `tools/e2e-thirdperson.mjs` 扮演 agent 通过真实 MCP 工具生成（`--export` 导出），没有手改。

## 玩法

| 内容 | 实现 |
|---|---|
| 第三人称相机 | MainCamera 上的 `CameraFollow`（mode = thirdPerson，距离 7 米、俯仰 22°、防穿墙、遮挡物淡出） |
| 转视角 | 按住鼠标右键拖动（CameraFollow.mouseOrbit）；Q / E 键（`settings/input.json` 的 turn 动作 → `camera.orbit`） |
| 移动 | WASD 按相机朝向移动（`camera.yaw()` 换算前方 / 右方），地面加减速、空中保持惯性；`CharacterController` + `physics.move`（沿墙滑动、上台阶、贴地、重力） |
| 跳跃 | 空格；`physics.jump(id, √(2·重力·跳跃高度))`，带跳跃缓冲 0.15 秒和土狼时间 0.1 秒 |
| 关卡 | 4 个逐级升高 0.8 米的平台、5 个旋转的收集物、终点圈；掉出关卡回到复活点 |
| 计时 | 第一次操作开始计时；吃完全部收集物走进终点圈停止，发 `course.finished` 事件并弹提示 |
| HUD | `ui.text`：左上角“用时 / 完成 x.x 秒”和“收集 n / 5”；没吃完就进终点时提示“还差 n 个” |
| 配表 | `tables/player`：moveSpeed、jumpHeight、turnSpeed、groundAccel、airAccel、jumpBuffer、coyoteTime。运行中改表立即生效 |

| 文件 | 内容 |
|---|---|
| scripts/player.ts | 组件 ThirdPersonPlayer、PlayerState；系统 PlayerControl（输入、转视角、移动、跳跃、掉落复活） |
| scripts/course.ts | 组件 Collectible、Goal、RunStats；系统 Collect（拾取）、Course（计时、终点、HUD） |
| scenes/main.scene.json | blank-3d 的地面、太阳、天光、相机 + 角色、平台、收集物、终点 |
| tables/player.* | 角色参数表结构和数据 |
| settings/input.json | blank-3d 的动作 + turn（Q / E） |

## 怎么打开

1. 把整个目录复制到你的项目目录下（例如 `%USERPROFILE%/AIGE Projects/third-person-demo`）。不要直接在仓库里打开，Core 会在项目里生成 `.aige/`。
2. 打开方式任选一种：
   - 命令行：`node packages/cli/bin/aige.mjs open <复制后的目录>`，浏览器打开输出的编辑器地址；
   - 桌面版：起始页“打开项目”选择这个目录；
   - WorkBuddy 对话：“用山雀打开项目 <目录>，运行起来给我截图”（MCP `project_open`）。
3. 点工具栏的“运行”（或 MCP `run_start`），在视口里点一下让它获得键盘焦点：WASD 移动、空格跳、右键拖动或 Q / E 转视角。
4. 配表面板里改 player 表的 moveSpeed、jumpHeight，运行中立即生效。

用 MCP 自动验证一遍：`node tools/e2e-thirdperson.mjs`（会新建一个项目重做一遍，43 项检查）。
