# LevelKit · 多层关卡设计器

API 1 / tools / 0.2.0。能力：level.design、level.clearance、level.multifloor。运行时为纯函数；编辑面板只依赖宿主编辑器 SDK 和浏览器 DOM。无玩家存档、无全局系统。卸载前先清理工程中的脚本引用；已生成的普通场景实体和导出文件会保留。

在模块管理启用 @aige/mod-levelkit，打开底部「关卡设计器」，拉高面板。下拉可选双层示例潮汐实验港、云湾街区及经典双庭港湾。建议先在空场景试用。换场景需重开面板。面板关闭或切换预设前先导出 JSON，草稿不自动写入工程。

- 2D：左栏选地面、墙体、空洞或锚点，点击或拖动；右键改地面。房间工具拖框铺地；分区工具拖框标记功能区，右侧修改名称和类型。中键或 Alt 拖动平移，滚轮缩放，点击百分比复位。Ctrl+Z / Ctrl+Y 撤销、重做。
- 跨层：先新增空层并画出地面，或复制既有层的地形与玩法锚点（不复制入口、地标、分区及连接）。选楼梯，在一个空地上单击，切楼层点另一空地。传送点也允许在同一层连接。选择连接后可定位另一端、改类型或解除关联。Esc 放弃待连端点。删除层连同相关标注一起撤销。
- 路径：金色主线为 S 到最近出口 E 的最少步数路线；蓝色支线为到选中目标的路线；紫色显示一个检测到的回环。橙框为中心净宽不足，红框为不可达。检查覆盖四邻和双向跨层边；每条连接计一步，非实际步行距离。回环检测优先移除连接再搜索可替代的返回路，单层时尝试切断主路上的窄截面；结果是示例回路，不枚举所有环，0 不代表绝对无环。
- 白模：面板的轴测预览用于快速检查；「生成三维白模」在当前场景内按实际 Y 高度创建地面、墙体和锚点，一次事务，可整批撤销。地面和实墙横向合并并带 Collider；楼梯及传送两端使用 levelkit-link-连接ID 和 levelkit-end-a/b 标签，分区用 levelkit-zone-分区ID。标志和连接是无碰撞占位，不自动驱动宿主的移动或交互。检查不包含场景中原有地板、动态障碍和层间坡面。

## JSON 与命令

旧版 aige.level/1 仍可读写。纯旧版单层布局自动以原格式导出。aige.level/2 使用 1–4 个等尺寸楼层，3–32 行列，标高至少相隔 3.1 米。origin 表示矩形中心的世界 [X,Z]，列向 +X，行向 +Z。每格 # 地面、. 空洞、W 墙体、S 全图唯一入口、E 出口、C 宝箱、M 遭遇、N 居民。地标和连接必须单独放在可通过的 # 上。所有坐标从零开始。最小示例：

```json
{
  "format":"aige.level/2","id":"pier","origin":[0,0],"cell":2.45,"minWidth":2.2,
  "floors":[
    {"id":"f1","name":"码头","y":0,"rows":["S##","##C","###"]},
    {"id":"f2","name":"上街","y":6,"rows":["##E","###","###"]}
  ],
  "links":[{"id":"l1","kind":"stairs","a":["f1",1,1],"b":["f2",1,1]}],
  "zones":[{"id":"z1","name":"街市","kind":"hub","floor":"f2","rect":[0,0,3,3]}],
  "markers":[{"id":"m1","kind":"key","name":"钥匙","at":["f1",2,0]}]
}
```

links 类型 stairs / portal，zones 类型 hub / research / store / power / outdoor / residential，rect 为左上列、行、宽、高；markers 类型 key / power / safe / intel。每类最多 128 项。命名需在 1–36 字内，楼层、连接、分区、标志 ID 全图唯一。未知格式和越界结构拒绝导入；断路草稿仍可保存。

MCP：editor_command 使用 levelkit.inspect，args 传 {sample:0} 或 {sample:1} 取双层示例，传 {plan} 检查自定义图，省略为经典样例；levelkit.place 的 args 为已检查通过的 {scene,plan}。同名、正在播放或场景路径不符时拒绝写入。脚本可从 @aige/mod-levelkit 导入 sampleAtlas、parseAtlas、inspectAtlas、atlasXYZ；旧版 samplePlan、parsePlan、inspectLevel、worldXZ 保持原语义。inspectAtlas 接受两种版本，返回标准化 plan、ok、errors、narrow、unreachable、goals、zones、main、loop、loopZones、reachable 和 floor，路径使用 [楼层ID,列,行]。
