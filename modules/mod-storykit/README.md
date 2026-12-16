# StoryKit · 剧情分镜

API 1 / tools / 0.1.0。能力 story.timeline、story.direction。编辑器使用内置 editor-sdk；运行时无第三方依赖，无 DOM、计时器或存档。开启 @aige/mod-storykit 后在底部「剧情分镜」打开示例。选择轨道中的镜头，修改对白、时长、演员、灯色、亮度及机位；「复制镜头」新增，前移或后移调整次序。拖动时间轴查看当前台词、焦点、机位轨迹和朝向。预览为俯视调度图，实际人物、场景和灯光由宿主映射。

**导出后再切换面板。** 项目文件和场景不会被自动更改。草稿只在面板内保留，撤销/重做最多 64 步，JSON 文件可跨工程再次导入。文件上限 500 KiB，拒绝未知版本与越界参数。卸载后导出的文件和已有场景保留；先移除工程脚本引用。无玩家数据迁移。

运行时示例：

```ts
import { parseStory, sampleStory, storyDuration } from '@aige/mod-storykit';
const seq = parseStory(data); // data 是 JSON 解析结果，只需校验一次
const frame = sampleStory(seq, Math.min(1.5, storyDuration(seq)));
// frame.offset 是相对演员一点的 XYZ；加上演员位置、按演员朝向绕 Y 轴旋转。
// frame.aim 是相对焦点高度。frame.shot.line 要按纯文本显示。
```

坐标、格式和 MCP 例见 [aige-storykit](../../skills/aige-storykit/SKILL.md)。时间区间左闭右开；最后一帧包含终点。曲线 hold 固定在起始值。事件、存档和发奖由宿主负责，禁止把每帧采样当作剧情触发。插件不嵌入具体项目角色和文案。
