# mobile 车道开发报告：手机屏幕预览、触屏操作、手机网页适配（2026-12-13）

分支 `wp-mobile`（从 main 8569e1d 分出）。目标：视口能切手机 / 平板 / 各种屏幕比例看画面，游戏分享给好友后在手机浏览器里能直接玩。

## 1. 完成项

| 项 | 实现 | 文档 |
|---|---|---|
| 设备表（一份数据） | `packages/core/src/devices.ts`：自由、16:9、4:3、21:9、iPhone 15 / 15 Pro、15 Pro Max（19.5:9，灵动岛）、iPhone SE（16:9）、安卓 20:9（挖孔）、折叠屏展开（约 6:5）、iPad（4:3）、iPad Pro 12.9；逻辑像素、DPR、竖屏 / 横屏安全区、圆角、刘海 / 灵动岛 / 挖孔位置；`deviceView`、`fitDevice`、`uiPreviewPresets`（界面编辑器预览分辨率由它生成，旧的 phone-landscape / phone-portrait 是 iPhone 15 的别名） | 05 第 3.2 节 |
| 编辑器设备预览 | 工具栏“📱 设备 ▾”（场景模式）：选设备、⟲ 横竖屏、圆角和刘海遮罩、安全区虚线、模拟触屏；舞台按比例留黑边居中（手机 / 平板 = 逻辑像素 + transform 缩放，比例预设 = 最大矩形不缩放）；分辨率 = 逻辑像素 × 设备 DPR，运行中再受档位 DPR 上限约束，软件渲染时守 16 万像素预算（运行中也守）；编辑和运行中都能切；Shift+P 开关、Shift+O 横竖屏；localStorage 记住上次选择；截图按设备比例并叠加遮罩 | 05 第 3.2、5 节 |
| 游戏 UI 按设备安全区排版 | 舞台写 CSS 变量 `--aige-safe-*`，GameUI 的安全区探针取 max(env(safe-area-inset-*), 变量)；设备模式下游戏 UI 不再留 48 像素给运行工具栏（设备框已在它下面）；`GameUI.safeInsets() / setSafeTop()` | 04 第 9.3 节、05 第 3.2 节 |
| 触屏操作 | `settings/input.json` 的 `touch` 段（enabled auto / always / off、hand 左右手、autoHide、opacity、scale、controls）；不写 controls 时自动生成（move → 左下摇杆，按钮动作按常用度 → 右下按钮排，只绑数字键的不生成）；`InputState.setTouch` 和键盘合并（按钮锁存不丢、axis2 叠加归一化、run_input 注入时屏蔽）；`TouchControls` DOM 控件，多点触控（每控件一个 pointerId），按安全区摆放，截图里可见；触屏设备上自动显示，编辑器“模拟触屏”和播放器 `?touch=1` 可强制（鼠标可操作） | 04 第 9.4、13.2.6 节 |
| 模板 | 四个模板 project.json 加 `orientation`（类哈迪斯、塔防、2D 平台 landscape，空白 3D any）；前三个 input.json 加触屏配置（中文按钮名），生成器 *.gen.mjs 同步；空白 3D 用自动生成 | 03 第 4.1 节、04 第 9.4 节 |
| 手机网页适配（播放器 / Web 构建） | viewport meta（禁止缩放、viewport-fit=cover）、100dvh、touch-action none、禁止双击缩放 / 双指缩放 / 长按菜单 / 选中文字、全屏按钮（触屏设备，进全屏后锁推荐方向）、横竖屏提示（方向不符时“请把手机横过来玩”，可继续）、后台暂停（静态模式，含音频挂起）、首次触摸解锁音频（加 touchend / click）、DPR 上限按档位（T0 = 1）、T0 自动检测在手机上生效；`?device=&orientation=` 设备模拟（桌面浏览器按手机比例看）。game.json 带 orientation | 04 第 12.2 节 |
| MCP | editor_view、run_start 新增 device / orientation / touch（editor_view 另有 mask）；截图按设备比例；run_start window / browser 把设备带进播放器地址，窗口按设备比例开；editor_view 的 ui.preset 改为字符串（可写 `iphone-15:portrait`）；sdk_docs(topic=sdk) 加触屏说明；工具数不变（41） | 07 第 15 节 |
| Web 构建修复 | JSON 资产（图块集等）里引用的贴图也带上——之前 2D 平台模板的网页版缺图块贴图、报错 | 04 第 12.2 节 |
| Skills 0.11.0 → 0.12.0 | aige-guide 分工表加“手机适配”一行；aige-scripting 的 SDK 表加触屏一行（未 install） | — |

## 2. 测试结果

| 测试 | 结果 |
|---|---|
| pnpm check | 通过：TS7 类型检查、分层检查、vitest 41 个文件 263 项（新增 `packages/core/test/mobile.test.ts` 11 项：设备尺寸 / 安全区 / 灵动岛位置、比例文字、key 和别名、等比居中、界面预览分辨率同源、触屏自动生成和左手、显式 controls 校验、位置换算和摇杆值、模板触屏配置和推荐方向、InputState 触屏合并和注入屏蔽；`packages/player/test/source.test.ts` +1 项：设备参数和旋转判断）、Skills verify、check-skills-tools 41 个工具 0 错误 |
| `node tools/e2e-mobile.mjs`（真实 MCP stdio + Playwright/Edge 设备仿真） | **68 项全部通过，52 秒**：editor_view(iphone-15 竖屏) 截图 590×1280（比例 2.169）且左上角和灵动岛位置是黑的、画布 1179×2556；横屏灵动岛在左；16:9 / 4:3 / 21:9 / iPad 竖屏 / 安卓横屏 / SE / 折叠屏的截图和舞台比例；坏设备名被拒；Shift+P / Shift+O；刷新后记住；run_start(iphone-15 横屏, touch) → 游戏 UI 安全区 [59,0,59,21]、控件在安全区内、鼠标拖摇杆 move=[0.9,0] 角色右移 7 米、松开归零、按住攻击 attack=true、run_input 注入照常（左移 4.4 米）、run_observe 截图 1280×590 带遮罩、运行中切 iPad 画布 2048×1536、切回自由 UI 重新留 48 像素；Web 构建：iPhone 横屏自动显示控件、T0、像素比 1、无旋转提示、100dvh、CDP 多点触控（摇杆 + 攻击同时）角色移动 4.5 米、竖屏提示旋转、转回消失、后台暂停 0 帧推进且音频 suspended；安卓、iPad 0 报错；`?device=` 模拟；塔防摇杆移动光标 9 米、2D 平台触屏“跳”跳起 2.45 米和摇杆跑 4 米；四个模板手机横屏 0 报错 |
| 回归 e2e-ui | 50 项全部通过 |
| 回归 e2e-2d | 39 项全部通过 |
| 回归 e2e-product | 39 项全部通过 |

截图（本机）：`wt/projects-mobile/_shots-1213043024/`：editor-iphone15-portrait.png、editor-iphone15-landscape.png、editor-run-iphone15-landscape.png（运行中，摇杆和按钮、安全区虚线）、web-iphone-landscape.png、web-iphone-portrait-rotate.png、web-android.png、web-ipad.png、web-tower-defense.png、web-platformer-2d.png、web-blank-3d.png。

## 3. 未完成和已知问题

| 项 | 说明 |
|---|---|
| 触屏控件用 UI 编辑器可视化编辑 | 没做（改动面大：UI 文档格式、ScreenView 和输入层都要动）。现在只在 input.json 的 touch 段配置位置 / 大小 / 文字；编辑器里用设备预览 + 模拟触屏看效果 |
| 真机测试 | 只做了 Playwright 设备仿真（iPhone / 安卓 / iPad 的视口、DPR、触摸、UA），没有在真 iPhone / 安卓上打开过；iOS Safari 的 100dvh、音频解锁、全屏行为按规范实现但未实测。真机上要通过局域网地址或发布后的链接打开（本车道禁止对外发布） |
| 设备预览不改档位 | 选手机预设不会自动把编辑器里的运行切到 T0（编辑器在桌面显卡上，自动检测仍是桌面档位）；需要看手机画质时在调试栏选 T0 或地址加 `&tier=T0` |
| 手柄 / 右摇杆瞄准 | 04 第 9 节的“右摇杆瞄准”没做；触屏只有一个摇杆（可以在 controls 里加第二个 stick 绑别的 axis2 动作，但游戏要自己读） |
| 界面编辑器的预设菜单变长 | 预览分辨率从 5 个变成 19 个（比例 3 + 7 个设备 × 横竖屏 + 2 个旧别名）；UI 编辑器和视口的设备选择仍是两个独立选项（各自记忆），没有联动 |
| 自动隐藏 | auto 模式下按键盘会隐藏触屏控件、触摸后出现；带触摸屏的笔记本（主指针是鼠标）不自动显示，第一次触摸后显示 |
| 横屏提示只覆盖不暂停 | 方向不符时只盖提示层，游戏在后面继续跑（点“继续”可以竖着玩） |

## 4. 修改的共享文件（合并注意）

- core：`index.ts`（2 行 export）、`input.ts`（InputConfig.touch、parseInputConfig 校验 touch、setTouch / clearTouch / touchValues、computeFromKeys 合并触屏）、`scene.ts`（ProjectManifest.orientation）、`game.ts`（GameManifest.orientation）；新文件 `devices.ts`、`touch.ts`
- runtime：`game-ui.ts`（安全区探针读 --aige-safe-*、safeInsets、setSafeTop）、`play-runtime.ts`（TouchControls、devicePixelRatio / pixelBudget / simulateTouch 选项、refreshPixelRatio、debugState.touch）、`audio.ts`（touchend / click 解锁、setBackground）、`index.ts`；新文件 `touch-controls.ts`、`device-frame.ts`
- editor-core：`server.ts`（projectInfo 加 orientation，一处）、`handlers/scripts.ts`（run.start 透传 device / orientation / touch）、`handlers/product.ts`（播放器地址带设备参数、窗口按设备比例、coreManifest 带 orientation）、`product/web-build.ts`（game.json 带 orientation；JSON 资产里的 GUID 也收集）、`index.ts`（导出 DEVICES、deviceView 给 mcp）
- mcp：`server.ts`（DEVICE_PARAMS、editor_view / run_start 参数和描述、ui.preset 改字符串）、`tools/scripts.ts`（SDK_DOC 一行）
- editor-ui：`App.tsx`（DeviceMenu、视口舞台 .vp-stage + 遮罩画布 + DeviceInfo、快捷键一行）、`viewport.ts`（deviceChanged、deviceDpr、resize 像素比、startPlay 选项、截图遮罩）、`main.tsx`（ui.run / ui.view 的设备参数、__aige.device）、`ui-editor.tsx`（UI_PRESETS 改由 uiPreviewPresets 生成）、`store.ts`（ProjectInfo.orientation）、`editor.css`（末尾追加）；新文件 `device-preview.tsx`
- player：`index.html`（meta、#stage、全屏按钮、旋转提示）、`main.ts`（容器改 #stage、设备 DPR、截图遮罩、resize 刷新像素比、__aigePlayer.mobile）、`source.ts`（device / orientation / touch 参数、needsRotate）；新文件 `mobile.ts`
- 模板：四个 `project.json`、三个 `settings/input.json`、三个 `*.gen.mjs`
- Skills：`aige-guide/SKILL.md`、`aige-scripting/SKILL.md`、`skills.json`（0.12.0）
- 文档：03 第 4.1 节，04 第 9、9.4、12.2、13.2.6 节，05 第 3.2、5 节，07 第 3、15 节，验收清单 2.17
- 测试：新增 `tools/e2e-mobile.mjs`、`packages/core/test/mobile.test.ts`，`packages/player/test/source.test.ts` 加 1 项

注意：GameUI 的视口容器从 `.viewport` 改成里面的 `.vp-stage`（Viewport.container）；其他车道如果往视口容器里挂 DOM，挂在 stage 里会跟着设备缩放。

## 5. 给用户的验收步骤

1. `pnpm install && pnpm build`，`pnpm check` 通过；`node tools/e2e-mobile.mjs` 期望“通过 68 项，失败 0 项”。
2. 编辑器：打开类哈迪斯项目 → 工具栏“📱 自由 ▾”选 iPhone 15 / 15 Pro → 视口变成手机比例，有圆角、灵动岛、Home 条、黄色安全区虚线 → 点 ⟲ 切竖屏 → 试 16:9、iPad、安卓 → Shift+P 关掉再打开、Shift+O 横竖屏 → 刷新页面还是上次的设备。
3. 运行：设备选 iPhone 15 横屏、勾“模拟触屏”，点“▶ 运行” → 左下摇杆、右下“攻击 / 冲刺 / 特殊 / 释放 / 互动” → 鼠标按住摇杆拖动角色移动，点“攻击”出招；HUD 避开灵动岛；运行中切到 iPad 或自由，画面和 HUD 立即重排。
4. 对话（WorkBuddy 新对话）：“用 iPhone 竖屏截一张编辑器画面给我看，再用安卓横屏运行并截图。” → agent 调 editor_view(device=iphone-15, orientation=portrait)、run_start(device=android, orientation=landscape, touch=true)、run_observe，截图是手机比例。
5. 手机：说“把游戏构建成网页版”，命令行 `aige serve <项目>/build/web`（手机和电脑同一局域网时用电脑的局域网 IP 打开；或自行发布）→ 手机上自动出现摇杆和按钮，竖着拿提示横过来，不能双指缩放，安卓右上角有全屏按钮，切到后台再回来游戏先暂停后继续。
