// 项目自己的脚本：玩法来自 project.json 引用的模块（@aige/mod-*），这里放这个游戏特有的小逻辑。
// 例子：HUD。界面的样子在 ui/hud.ui.json（编辑器“界面”模式或 ui_edit 修改）：血条绑定玩家的 Health，魂晶绑定 MetaProgress；
// 这里只把需要查表或拼接的文字（角色名、本局深度和金币）设置成界面变量。可以直接改这个文件，保存后运行中的游戏会热重载。
import { defineSystem, tables, ui } from '@aige/sdk';

defineSystem({
  name: 'Game.Hud',
  phase: 'post-logic',
  update({ world }) {
    const p = world.findAll({ tag: 'player' })[0];
    if (!p) return;
    const run = p.get<{ active: boolean; gold: number; depth: number }>('RunState');
    const hero = tables.get<{ name: string }>('characters', p.get<{ character: string }>('PlayerCharacter')?.character ?? '');
    ui.screen('hud').set({ hero: hero?.name ?? '', run: run?.active ? '深度 ' + (run.depth + 1) + '  金币 ' + run.gold : 'Hub' });
  },
});
