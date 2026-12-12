// 项目自己的脚本：玩法来自 project.json 引用的模块（@aige/mod-*），这里放这个游戏特有的小逻辑。
// 例子：HUD（玩家血条、本局金币、局外货币）。可以直接改这个文件，保存后运行中的游戏会热重载。
import { defineSystem, tables } from '@aige/sdk';
import * as sdk from '@aige/sdk';

defineSystem({
  name: 'Game.Hud',
  phase: 'post-logic',
  update({ world }) {
    const ui = (sdk as unknown as { ui?: { bar(id: string, o: object): void; text(id: string, t: string, o?: object): void } }).ui;
    const p = world.findAll({ tag: 'player' })[0];
    if (!ui || !p) return;
    const h = p.get<{ current: number; max: number }>('Health');
    if (h) ui.bar('hp', { value: h.current, max: h.max, color: '#3ddc97', label: Math.ceil(h.current) + ' / ' + h.max, x: 2, y: 94, width: 220 });
    const run = p.get<{ active: boolean; gold: number; depth: number }>('RunState');
    const meta = p.get<{ currency: number }>('MetaProgress');
    const hero = tables.get<{ name: string }>('characters', p.get<{ character: string }>('PlayerCharacter')?.character ?? '');
    ui.text('info', (hero?.name ?? '') + (run?.active ? '  深度 ' + (run.depth + 1) + '  金币 ' + run.gold : '  Hub') + '  魂晶 ' + (meta?.currency ?? 0), { x: 2, y: 3, size: 16, color: '#e6e6e6' });
  },
});
