---
name: aige-storykit
description: 在山雀 AIGE 为剧情过场和角色入场编排可回放的 StoryKit 分镜，核对对白阅读时间、相机运动、角色表演、灯光与操控交接；适用于已有三维场景与镜头参考。
---

# 在山雀排演剧情

先用 `project_status` 查看项目、场景和编辑器连接；用 `module_manage(action=list)` 确认 story.timeline。已获项目编辑授权时可通过 preview 核对添加 @aige/mod-storykit 的依赖、冲突，再以相同参数和 token 执行 apply。编辑器页面打开后，`editor_command(list=true)` 应出现 storykit.inspect、storykit.sample 和面板 storykit.sequencer。

**取材与调度。** 查看用户提供的镜头帧或提取视频起止、转向、反应、结束关键帧。记录前后景、角色视线、光向、屏幕占比和交接时的可操作方向。只有静帧时不推断精确原始时长。先交代目标，再按来信、反应、决定等剧情节点分镜；剪到另一位演员时核对视线越轴和对白归属。保留玩家角色与事件结果的一致性。

**创作数据。** 以 `editor_command(id="storykit.inspect")` 无参样例为模板。完整的输入可直接传给 editor_command：

```json
{"id":"storykit.inspect","args":{"story":{"format":"aige.story/1","title":"返程","shots":[{"title":"回望","speaker":"领航员","line":"下一班，往哪里开？","duration":3.4,"actor":0,"motion":"turn","curve":"smooth","from":[-35,2.6,1.7,1.48,35],"to":[20,1.7,1.65,1.55,37],"light":"#f6c696","power":1.3}]}}}
```

- 每段 1–96 镜；每镜 0.25–90 秒。actor 为宿主演员表的零基索引 0–31，不是实体 ID。speaker 是独立字幕署名，画外音可让镜头留在聆听者。motion 可选 idle、turn、nod、signal、ready。灯色为六位十六进制，power 取 0–12。
- from/to 顺序是环绕角（±720°）、水平距离（0.5–80 m）、机位高度（0.05–60 m）、焦点高度（0–12 m）、垂直视场（15–90°）。相机在演员本地 +Z 时为 0°，+90° 到 +X，背后为 180°。角度按有符号差插值，跨零短转请用 350→370。curve 为 linear、smooth 或 hold；hold 保持起点。
- 按检查结果 track.fast 调整阅读时长（每秒约五字，仅作建议）；传 `editor_command(id="storykit.sample")`，args 放 {story,seconds}，依次核对起点、中段、切点前一帧和交还操控时的构图。边界归下一镜，总时长采样仍返回最终帧。

**落地。** 两条命令只检查或采样，不会写场景或改变当前面板。将检查过的 story 对象保存成 UTF-8 的 .story.json，交给「剧情分镜」面板导入预览。运行时用 parseStory 校验一次，sampleStory 按有效播放秒数取帧。用场景演员朝向和位置转换 offset，映射补光和骨骼动作。不要把台词当作 HTML 或脚本。暂停与后台不推进；跳过和播完共用一次性清理，恢复角色显隐、位置、机位、灯光，回看不重复发奖。实测首次进入、连续跳过、后台切回和回看，报告实际镜头时长及未验证的分支。
