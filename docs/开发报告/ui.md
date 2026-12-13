# ui 车道开发报告：游戏界面编辑器（2026-12-13）

分支 `wp-ui`（从 main 88b220b 分出）。目标：游戏界面不再只能在脚本里用代码拼，改成 `ui/<名字>.ui.json` + 数据绑定 + 可视化编辑，人和 agent 都能用。

## 1. 完成项

| 项 | 实现 | 文档 |
|---|---|---|
| 格式 `aige.ui/1` | 一个文件一个界面；控件 Panel（none / row / column / grid，gap、padding、align、justify、columns、clip）、Text、Image、Button、ProgressBar、ActionBar、List（数据驱动重复项）、Cards（选择卡片）、Dialog（对话框）；参考分辨率 + 16 种锚点（9 点 + 7 种拉伸）+ 偏移 / 尺寸 / 拉伸边距 + 缩放模式（按高 / 按宽 / 适配）+ 安全区（设备 env 安全区、编辑器运行工具栏、safePadding）；样式（颜色、字号、粗体、对齐、背景色、背景图、圆角、边框、透明度、文字阴影）；可见性。Schema、校验、布局、绑定、批量编辑都在 `packages/core/src/ui-doc.ts` | 03 第 4.8 节 |
| 校验进 project_validate | 校验器 `ui`：格式 / 属性 / 绑定语法 / 贴图引用是 error，绑定的组件或字段不存在是 warning；坏文件进问题列表 | 03 第 4.8、07 第 13.3 节 |
| 数据绑定 | `var:`（脚本变量）、`entity:<名称或 id> <组件>.<字段>`、`tag:<标签> <组件>.<字段>`、`item:` / `index`（List 模板）；格式后缀 int / ceil / floor / fixedN / percent；文字插值 `{var:gold}`；可绑定 visible、opacity、style.color、style.bg 和各类型的内容字段 | 03 第 4.8、04 第 9.3 节 |
| 事件和 SDK | `ui.screen(name)` 句柄：set（单个或对象）/ get / show / hide / toggle / isVisible；按钮、动作栏格子（含快捷键）、卡片、对话框按钮发 `aige.ui.click` { screen, id, index?, item? }，脚本 `events.read` 读；SDK 类型声明加了 UiScreen、UiClickEvent；旧的代码式 ui.* 全部保留 | 04 第 9.3 节 |
| 运行时渲染 | `ScreenView`（`runtime/src/ui-screen.ts`）：按参考分辨率排版后整体缩放，签名不变不动 DOM；GameUI 管理界面（layer 叠放、显示状态、变量、快捷键）；编辑器里保留运行工具栏安全区 | 04 第 9.3 节 |
| 热重载 | ui_edit、撤销重做、直接改文件 → Core 广播 `uidoc.changed` → 视口内运行、独立窗口、浏览器运行都立即换新界面，保留变量和显示状态、不动游戏状态 | 04 第 9.3、07 第 13.2 节 |
| 无头模拟 | `headlessServices().ui.screen` 内存实现，set / get / show / hide 不报错，不发点击事件 | 04 第 9.3 节 |
| 截图包含游戏 UI | `paintDom`（`runtime/src/dom-paint.ts`）把 DOM 覆盖层按计算样式画到截图上；编辑器视口和播放器的 `ui.screenshot` 都叠加（run_observe 截图有 HUD，包括代码式 ui.text） | 04 第 9.3 节 |
| Core 服务 | `editor-core/src/ui-docs.ts`：扫描和监听 ui/，校验后写盘，一次调用一个 custom 事务；外部修改记 external 事务；和文件监听的竞争用“最近自己写过的内容”判断 | 07 第 13.2 节 |
| MCP | 新增 ui_query、ui_edit（create / update / delete / reparent / move / duplicate / screen，ref 引用同批新建的控件，dry_run，delete_screen + confirm）；sdk_docs 新增 topic=ui（属性表从 Schema 生成）；editor_view 新增 `ui` 参数（切模式、开界面、预览分辨率、选中、截界面画布）；工具 38 → 40 | 07 第 3、5、13 节 |
| 编辑器“界面”模式 | 工具栏“场景 / 界面”切换（界面模式隐藏场景专用工具）；画布（预览分辨率 16:9 / 4:3 / 21:9 / 手机横竖屏、安全区虚线、绑定按场景数据预览）；控件面板拖入；层级树（选择、拖动排序和换父、改名、可见）；属性面板按 Schema 自动生成（4×4 锚点选择器、换锚点保持屏幕位置、颜色带透明度、贴图选择、绑定的实体 / 组件 / 字段下拉）；拖动、8 手柄缩放、吸附线（父容器和同级的边与中线，Alt 关闭）、框选和多选、复制粘贴、创建副本、方向键微调、右键菜单；松开才提交一次事务，撤销重做走 Core，历史里 AI / 你 / 外部分色，AI 修改在界面模式里提示；资源浏览器目录树里的“ui（游戏界面）”和“新建界面”按钮 | 05 第 1、6.4 节 |
| 模板和示例迁移 | 类哈迪斯（`ui/hud.ui.json`：血条绑定 tag:player Health，魂晶绑定 MetaProgress；脚本只 set 角色名和本局信息；生成器 roguelike-hades.gen.mjs 同步）、塔防（顶部状态、光标提示、建造栏 ActionBar 绑定 var:build、胜负文字 visible / 颜色绑定；点击和 1～4 快捷键走 aige.ui.click）、第三人称示例（用时和收集数直接绑定 Player 的 RunStats，脚本只 set“用时 / 完成”和终点提示）。模块没有改（check-module-api 通过，mod-reward 的三选一仍用 ui.cards） | — |
| Skills（0.8.1 → 0.9.0） | aige-guide 分工表加“游戏界面用 ui_edit”，新增 `references/ui.md`（分工、步骤、绑定速查、常见问题）；aige-scripting 的 SDK 表加 ui.screen 和点击事件 | — |

## 2. 测试结果

| 测试 | 结果 |
|---|---|
| pnpm check（TS7 类型检查、分层、vitest、Skills verify、check-skills-tools） | 通过；vitest 35 个文件 230 项（新增 `packages/core/test/ui-doc.test.ts` 18 项：格式校验、9 点和拉伸锚点、rectToLayout 逆运算、横排竖排网格、缩放和安全区、不同宽高比下的布局、绑定解析和求值、模板插值、无头 ui.screen、ui_edit 批量和整批回滚、改 id、三个迁移后的界面文件通过校验）；check-skills-tools 覆盖 40 个工具，0 错误 0 警告 |
| `node tools/e2e-ui.mjs`（真实 MCP stdio + Playwright/Edge） | **50 项全部通过**，约 20 秒：ui_edit 建 HUD（7 控件一个事务，血条绑定 entity:Player Health、金币文字、按钮、横排面板、列表）和暂停界面 → 校验失败 VALIDATION_FAILED 且不写盘、NOT_FOUND → ui_query 1920×1080 和 4:3 布局 → project_validate → editor_view(ui) 截图、画布显示预览值 → 改锚点 + 4:3 预览 → editor_undo → 页面里拖动按钮（一个“你”的事务）→ Ctrl+Z → 控件面板拖入 → 锚点选择器改锚点且屏幕位置不变 → 复制粘贴删除 → run_start → 血条随 Health 下降（74% → 56%，和 Health 一致）→ 列表 3 项 → 点按钮和按 H 脚本读到 aige.ui.click → show / hide 暂停界面 → run_observe 截图里取像素确认有按钮和血条 → 运行中 ui_edit 和直接改文件热重载（点击数不变、金币继续涨、暂停界面仍隐藏、记一条外部修改）→ 0 报错 → run_stop 覆盖层移除 → sim_run 2 局完成 |
| e2e-td | 57 项全部通过（建造栏点击改成 aige.ui.click 后，“点建造栏第 2 格选中炮塔”仍通过；HUD 页面文字检查通过；check-module-api 8 个复用模块公开 API 零修改） |
| e2e-thirdperson | 47 项全部通过（新增 ui_edit 搭 HUD 一项；“完成 x.x 秒”“收集 5 / 5”来自绑定） |
| e2e-hades | 86 项全部通过 |
| e2e-render | 86 项全部通过（代码式 ui.* 和 HudBar 没回退） |
| e2e-polish、e2e-scripts | 31 项、58 项全部通过（HUD 安全区规则、脚本闭环没回退） |

截图（本机）：`wt/projects-ui/ui-e2e-*/.aige/e2e-ui-editor.png`（界面画布）、`e2e-ui-editor-4x3.png`、`e2e-ui-run.png`（运行中，暂停界面盖在 HUD 上）。

## 3. 未完成和已知问题

| 项 | 说明 |
|---|---|
| 字体选择 | 样式只有字号和粗体，没有字体资产；用系统字体（system-ui / 微软雅黑） |
| 动画和过渡 | 界面显示 / 隐藏没有淡入淡出，控件没有动画轨道 |
| 九宫格背景图 | bgImage 是整张拉伸，没有九宫格切片 |
| 截图的精度 | paintDom 只覆盖 HUD 常用样式：不画冷却的锥形渐变遮罩、不画 transform 旋转、文字按行近似；肉眼对比和 DOM 基本一致 |
| List 模板的画布编辑 | List 的子控件在画布上按第 1 项的位置显示和拖动；编辑器预览时 items 取 vars 默认值（空数组时看不到项，可以在 vars 里放示例数据） |
| 窄屏布局 | 窄屏（< 900px）下界面模式可用（画布在上，控件和层级 / 属性两个标签在下），但没有专门打磨 |
| 编辑器里拖动和撤销的颜色区分 | 撤销历史里 AI / 你 / 外部分色；画布上没有给 AI 改过的控件单独描色，只弹提示 |
| 代码式 ui.text 的 y 百分比和安全区 | 规则不变（第 9.1 节）：编辑器里比发布后低 48 像素；界面文件的锚点布局不受这个影响 |

## 4. 修改的共享文件（合并注意）

- `packages/core/src/index.ts`（加一行 export）、`services.ts`（UiApi 加 screen、makeUiScreen、无头实现）、`game.ts`（GameManifest.ui）
- `packages/runtime/src/game-ui.ts`、`play-runtime.ts`（uiDocs、componentOf、setUiDocs）、`index.ts`
- `packages/editor-core/src/server.ts`（一行 import + 一行合并 uiHandlers）、`index.ts`、`product/web-build.ts`（game.json 带 ui）
- `packages/mcp/src/server.ts`（一行注册；sdk_docs 加 topic=ui；editor_view 加 ui 参数）、`tools/scripts.ts`（SDK_DOC 一行）
- `packages/editor-ui/src/App.tsx`（模式切换、Center、界面模式的左右面板、快捷键一行）、`main.tsx`（uidoc.changed、ui.run 装入界面、ui.view 的 ui 参数、__aige.ui）、`viewport.ts`（startPlay 的 uiDocs、截图叠加 UI）、`assets-panel.tsx`（ui 目录和新建界面）、`editor.css`（末尾追加；窄屏 .center）
- `packages/player/src/main.ts`（界面装入、热重载、截图叠加）
- `packages/sdk/types/index.d.ts`（UiScreen、UiClickEvent、ui.screen）
- 模板和示例：`templates/roguelike-hades/scripts/game.ts`、`templates/roguelike-hades.gen.mjs`、`templates/tower-defense/scripts/game.ts`、`examples/third-person-demo/scripts/course.ts`，新增三个 `ui/hud.ui.json`
- 测试：`tools/e2e-thirdperson.mjs`（用 ui_edit 搭 HUD、导出时带 ui/）
- Skills：`skills/aige-guide/SKILL.md`、新增 `references/ui.md`、`skills/aige-scripting/SKILL.md`、`skills/skills.json`（0.9.0）
- 文档：03 第 3、4.8 节，04 第 9、9.3 节，05 第 1、6.4 节，07 第 3、5、13 节

## 5. 给用户的验收步骤

1. 构建：`pnpm install && pnpm build`，`pnpm check` 通过。
2. 自动化：`node tools/e2e-ui.mjs`，期望“通过 50 项，失败 0 项”；可选 `node tools/e2e-td.mjs`、`node tools/e2e-thirdperson.mjs`。
3. 手动（编辑器）：从塔防模板新建项目并打开编辑器 → 工具栏点“界面” → 画布显示 HUD（顶部状态、建造栏）→ 预览切 4:3、21:9、手机横屏，看建造栏仍在底部居中、文字贴左上 → 选中建造栏拖动、拉手柄、看粉色吸附线 → 属性面板点锚点格子、改字号、在“数据绑定”里换成“实体字段”选实体和字段 → Ctrl+Z 撤销 → 左侧把“按钮”拖到画布上 → 底部“撤销历史”里每次操作一条。
4. 手动（运行）：点“运行”，HUD 数字随游戏变化；点建造栏或按 1～4 选塔；运行中回到“界面”模式改一个文字，切回场景看游戏里立即变了、金币和波次没重置。
5. 对话验收（WorkBuddy）：“给这个游戏加一个暂停菜单：右上角一个暂停按钮，点了弹出半透明遮罩和‘继续’按钮”——期望 agent 用 ui_edit 建 hud 的按钮和 pause 界面（visible=false），脚本里读 aige.ui.click 调 show / hide，再用 editor_view(ui=…) 截图给你看。