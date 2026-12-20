# Web UI 模板

适合需要自定义 HTML、CSS 和脚本的界面。普通 HUD、按钮和列表仍可直接使用原生控件。一个项目可同时使用多种模板。

## 试用计数器

将 [示例的 ui 目录](../examples/web-ui/ui) 合并到一个空白工程根目录。在编辑器的「界面」中打开 counter，预览显示 3，运行后点击计数器会递增。用 `aige build web <工程目录>` 打包，通过 HTTP 打开 build/web。

## 文件与配置

每份界面文档在 `vars` 里指定 `viewTemplate`，对应 `ui/views/<名称>/view.json`。名称只用英文字母、数字、下划线和连字符。模板可有多份界面文档，在负责运行的文档里设 `viewRoot: true` 并显示该界面。多个可见根会各自创建一个实例。非根文档可用于编辑不同页面，运行时由根模板决定如何展示。

| 变量 | 用途 |
| --- | --- |
| viewPreset | 可选的编辑器预览预设，如 `phone-portrait`。省略时沿用当前选择 |
| viewHideFullscreen | 在 Web 播放器显示此模板根时隐藏引擎全屏按钮，默认关闭 |
| viewReady | 初始数据需要异步加载时预设为 false，准备好后设置为 true |
| viewInput | 传入模板的可结构化克隆数据，更新时替换整个值 |
| viewTime | 可选模拟时钟，建议用秒，暂停时停止推进 |
| targets | 以控件 ID 为键的映射。对应原生控件保留布局与选取，外观由模板绘制，映射值由模板解释 |
| currentPage | 多页模板可设为当前界面名。切至其他页面时隐藏根的原生控件，模板继续运行 |

清单的 `styles`、`markup`、`scripts` 分别按数组顺序合并 .css、.html 片段、经典 .js 脚本。脚本共享作用域，可以跨文件组织。清单路径以模板目录为根，允许相对的子目录，使用 ASCII 字母、数字、下划线、连字符和文件扩展名。图片在 `images` 中将 `assets/icon.png` 映射为项目资产 GUID，模板文本使用 `./assets/icon.png`。图片会内嵌为数据 URL，大图会增加内存占用。Web 构建只复制已引用模板的清单和声明文件，文件或图片缺失时会报错。

## 消息协议

模板在仅开启 allow-scripts 的沙箱 iframe 中运行。使用本地资源，不依赖父页面 DOM、Cookie、网络请求或 iframe 本地存储。只载入可信模板，不要传入凭据。模板监听消息时检查 `event.source === parent`，宿主按窗口来源和模板名隔离实例。游戏脚本仍需校验事件数据。

1. 模板先注册监听器，再向 parent 发送 `{type: 'template-ready'}`。
2. 引擎发送 `{type: 'init', page, docs, input}`。编辑时 page 为当前文档名，docs 仅含该文档。运行时 page 为空字符串，docs 含同名模板的全部界面文档。预览时应使用样例数据、暂停交互和演出。
3. 引擎通过 `layout` 的 docs、`input` 的 input 和 `step` 的 time 通知变化。模板负责应用文档布局。修改模板源文件后重新打开预览或重启运行。
4. 运行中模板发送 `{type: 'template-event', id, value}`，id 为 1 至 128 个字符。游戏脚本通过 `events.read('aige.ui.click')` 读取 screen、id 和 item，item 对应 value。编辑器忽略模板事件。字符串 phase 事件也会更新 iframe 的 data-phase，便于宿主样式响应。

沙箱依赖浏览器。无头模拟不会执行模板脚本，需模拟的游戏规则应放在游戏系统中。
