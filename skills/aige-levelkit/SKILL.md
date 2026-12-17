---
name: aige-levelkit
description: 在山雀 AIGE 内从参考帧、草图或关卡需求设计三维白模，用 LevelKit 核查通路净宽，布置可替换的三维场景锚点并验证体验。用于房间内部设计，不负责房间间的随机图生成。
---

# 从参考帧到可走的场景

1. 用 `project_status` 核对项目、当前场景、编辑器连接和运行状态，用 `scene_query` 查已有布景。查 `module_manage(action=list)` 的 level.design。未启用且任务允许改工程时，preview 添加 @aige/mod-levelkit，核对依赖及冲突后带同一参数和 token 执行 apply。保持目标编辑器页面打开，`editor_command(list=true)` 应列出 levelkit.inspect、levelkit.place。只有检查需求时不要执行 place。
2. 先看用户提供的静帧。视频取入口、岔路、俯视全貌和出口几个角度，记录时间和可见范围。以人物身高或已知尺寸校准地面，区分能走的前景、实体遮挡、远处轮廓；缺失的背面和高度标注为推测。已有授权的自有场景可按量测复建；其他作品参考节奏和空间比例，设计新的地标、轮廓和路线。
3. 输出单层平面 plan。origin 是整个矩形中心的世界 [X,Z]，首行朝 -Z，列向 +X，行向 +Z，地面 Y=0，长度以米计。3–32 行列、等宽。# 地面、. 空洞、W 实墙、S 唯一出生、E 出口、C 宝箱、M 遭遇点、N 居民；后五种是可走格。保持 ID 独立，先用空场景或无重叠区域。示例为 `editor_command` 参数：

```json
{"id":"levelkit.inspect","args":{"plan":{"format":"aige.level/1","id":"ferry","origin":[0,0],"cell":2.45,"minWidth":2.2,"rows":[".##E##.","#######","##WW#M#","#C#####","###N###",".##S##."]}}}
```

4. minWidth 取最大控制器直径加两侧余量，需要并排时按双人计算。先保证主要动线有绕行空间，再布置支线；入口能看到第一个地标，宝箱留交互及退出空间。核对 ok、narrow、unreachable 和每个 goals.path。格坐标从 [0,0] 起，world 是世界 XZ。缩回墙角、加宽桥面或移动锚点后重查，别靠缩小控制器过检。净宽检查基于四邻格中心线，可能保守；不包含已有场景实体、动态障碍和多层坡道。
5. 写入前核对目标 scene 路径与当前项目，确保已停止播放。执行 `editor_command`，id 为 levelkit.place，args 使用检查返回的 {scene, plan}。一次只创建一批，记录 tag 和 txn。超时后先按 tag 查询；同名冲突先检查旧实体，勿覆盖。若本次白模需要重画且仍是最新事务，用 `editor_undo` 回退。
6. 用 `scene_query` 按返回的 tag 找回实体。通过 `asset_import` 获取已批准的 GLB、材质，按资产实际包围盒和地面枢轴匹配白模，借 `scene_edit` 替换渲染组件，保留墙和地面碰撞。锚点仅是有色占位，按工程逻辑接入交互和出生。先固定主光与地标，再补近景材质、纵深和装饰。每次替换后从俯视和肩后两个角度复查比例、墙后遮挡与通路。用 `script_check`、`project_validate` 检查工程，实走出生至每个目标并走回，记录未验证项与对应截图。
