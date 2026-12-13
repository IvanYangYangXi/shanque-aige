# 游戏界面（HUD、菜单、对话框）的做法

游戏界面放在项目的 `ui/<名字>.ui.json`，一个文件一个界面（`hud`、`pause`、`upgrade-choice`……），格式 `aige.ui/1`。界面的样子用 MCP 工具搭，脚本只负责数据和事件。完整的属性表：`sdk_docs(topic="ui")`。

## 1. 分工

| 要做的事 | 方式 |
|---|---|
| 新建界面、加控件、改位置和样式、改绑定 | `ui_edit`（一次调用一个可撤销事务，校验后写盘；运行中的游戏立即热重载） |
| 看界面结构、检查某个分辨率下的布局 | `ui_query(screen, resolution=[宽, 高])`（返回每个控件的矩形） |
| 看效果 | `editor_view(ui={ screen, preset })` 截界面画布；运行中用 `run_observe(screenshot=true)`（截图包含游戏 UI） |
| 数值变化、显示隐藏 | 脚本：`ui.screen('hud').set('gold', 120)`、`ui.screen('pause').show() / hide()` |
| 按钮、动作栏、卡片、对话框被点 | 脚本：`events.read<{ screen, id, index? }>('aige.ui.click')` |
| 撤销 | `editor_undo(txn=…)`；用户在编辑器“界面”模式里的修改也在同一个撤销历史里（AI 的单独标出） |

**禁止**在脚本里用 `ui.text / ui.bar` 拼 HUD（旧 API 仍然能用，只留给临时调试和跟随实体的飘字、血条）；**禁止**手写大段界面 JSON（id、绑定、锚点容易错，用 `ui_edit` 有校验）。

## 2. 步骤

1. 想清楚界面清单：常驻 HUD（`visible: true`）、按需出现的（暂停、三选一、结算，`visible: false`，脚本 `show()`）。叠在上面的界面 `layer` 大一些。
2. `ui_edit(screen="hud", create=true, settings={ vars: { gold: 0 } }, ops=[…])` 一次建好。常用控件：
   - 血条：`{ "op": "create", "id": "hpBar", "type": "ProgressBar", "anchor": "bottom-left", "pos": [40, -40], "size": [420, 32], "fill": "#3ddc97", "label": "{value|ceil} / {max}", "bind": { "value": "tag:player Health.current", "max": "tag:player Health.max" } }`
   - 文字：`{ "op": "create", "id": "goldText", "type": "Text", "anchor": "top-right", "pos": [-40, 30], "size": [360, 50], "text": "金币 {var:gold}", "style": { "fontSize": 32, "align": "right", "color": "#ffd166" } }`
   - 按钮：`{ "op": "create", "id": "pauseBtn", "type": "Button", "anchor": "top-left", "pos": [40, 30], "size": [160, 56], "text": "暂停", "key": "Escape" }`
   - 横排的一组：先建 `Panel`（`layout: "row"`、`gap`、`padding`），子控件 `parent` 写 Panel 的 ref；数据驱动的列表用 `List`（`bind.items = "var:bag"`，子控件里写 `{item:name}`）。
   - 动作栏：`ActionBar` + `bind.slots = "var:slots"`（脚本 set 一个 `[{ key, label, icon, cooldown, disabled, count }]` 数组）；三选一：`Cards` + `bind.options`；对话：`Dialog`。
3. 锚点决定适配：贴角的控件用对应的角（`top-left`、`bottom-right` …），居中的用 `center` / `top` / `bottom`，整条横幅用 `top-stretch` + `margin`。参考分辨率默认 1920×1080、按高缩放，宽屏两边多出来的空间留给锚点。
4. 给脚本要用的控件起好读的 `id`（`pauseBtn`、`build`），点击事件里的 `id` 就是它。
5. 写脚本（按 aige-scripting 技能）：每帧或数据变化时 `ui.screen('hud').set({ … })`，在系统里读 `aige.ui.click`。组件字段能直接绑定的（生命、计时、收集数）不要再 set，用 `entity:<实体名> <组件>.<字段>` 或 `tag:<标签> <组件>.<字段>` 绑定。
6. `ui_query(screen, resolution=[1440, 1080])` 和 `[2560, 1080]` 检查 4:3、21:9 下控件不出界、不重叠；`editor_view(ui={ screen, preset: "16:9" })` 截图给用户看。
7. `run_start` → `run_observe(screenshot=true)` 看 HUD 数值在变；`run_eval` 核对绑定的数据；需要点按钮时请用户点，或者让脚本给按钮配 `key`，用 `run_input` 按键。
8. 向用户汇报：改了哪些界面和控件、txn 编号、怎么在编辑器“界面”模式里继续调（左侧拖控件、右侧改属性、画布上拖动和缩放）。

## 3. 绑定速查

| 表达式 | 含义 |
|---|---|
| `var:gold` | 界面变量（脚本 set） |
| `entity:Player Health.current` | 名为 Player 的实体的组件字段 |
| `tag:player Health.max` | 第一个带 player 标签的实体 |
| `item:name` / `index` | List 模板里当前项的字段 / 序号 |

格式后缀 `|int`、`|ceil`、`|fixed1`、`|percent`；文字里直接写 `{var:gold}`；可绑定的属性还有 `visible`（控制显示）、`style.color`、`disabled` 等。绑定的组件或字段写错时 `ui_edit` 和 `ui_query` 会返回 warnings。

## 4. 常见问题

- 编辑器视口里运行时顶部有 48 像素的调试栏，游戏 UI 整体从它下面开始；独立运行和发布后没有，不用为它特意下移。
- 无头模拟（`sim_run`）里界面不显示，`set / show / hide` 照常可用，不会有点击事件——Bot 用输入动作操作，不要依赖点按钮。
- 界面文件被直接改坏时 `project_validate` 会报出来；`ui_edit` 会拒绝在坏文件上继续改，先修好或 `editor_undo`。
