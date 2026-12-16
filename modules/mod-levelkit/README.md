# LevelKit · 关卡设计器

API 1 / tools / 0.1.0。能力：level.design、level.clearance。仅依赖宿主编辑器 SDK；运行时不注册系统、不写玩家存档。适用于单层、等距方格的三维白模与路线审查。

在模块管理启用 @aige/mod-levelkit，在底部「关卡设计器」面板选画笔、点击或拖动。拖动画笔算一次撤销。修改右侧 JSON 的 id、origin、cell、minWidth 或 rows 后点「导入文本」。通过检查后点「生成三维白模」，在当前场景一次性新增地面、墙体及锚点，场景撤销可整批回退。建议在空场景试用。换场景需重开面板。草稿不写工程，离开面板前请导出 JSON；重新粘贴可继续编辑。

蓝线是到出口的最短格路径，橙框是中心净宽不足，红框是不可达。存在孤岛、目标不可达、入口数量不为一或无出口会禁止写入。半径检查包含空洞、实墙与边界；地图范围 3–32 行列；沿格中心四向行走，不支持多楼层。它不读取场景中的既有障碍。白模横向合并相邻墙/地面，带静态 Collider；标记有颜色和标签、无碰撞或玩法逻辑。原工程自有地板可能跨越空洞，需单独处理。

MCP：编辑器页面打开后，editor_command 传 id=levelkit.inspect，args 省略时返回内置样例；传 {plan} 验证自定义布局；id=levelkit.place 的 args 为检查过的 {scene,plan}。示例和量测方法见 [AI 建场 Skill](../../skills/aige-levelkit/SKILL.md)。代码可 import { inspectLevel, parsePlan, samplePlan, worldXZ } from '@aige/mod-levelkit'。卸载后普通场景实体和导出文件保留，先清理脚本引用。仅支持 aige.level/1；未知版本拒绝导入，原始文件不变。
