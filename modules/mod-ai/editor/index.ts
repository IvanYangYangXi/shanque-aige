// mod-ai 的编辑器扩展：运行中显示 AI 状态（docs/09 第 4 节）。
// 每个敌人脚下一个按状态着色的圈，外圈是感知距离（淡色），有目标时画一条线指向目标。
import { registerGizmo } from '@aige/editor-sdk';

const STATE_COLOR: Readonly<Record<string, string>> = Object.freeze({ idle: '#6c757d', chase: '#ffd166', attack: '#ff4d6d', shoot: '#ff4d6d', retreat: '#7cc7ff', strafe: '#9bf6ff', charge: '#ff7a59', summon: '#c77dff', special: '#ff006e', cast: '#c77dff' });

registerGizmo({
  id: 'ai.state',
  component: 'AiBrain',
  when: 'play',
  draw(g, e, ctx) {
    const b = e.components.AiBrain as { state: string; target: string | null; perception: number; attackRange: number };
    if ((e.components.Health as { dead?: boolean } | undefined)?.dead) return;
    const c = STATE_COLOR[b.state] ?? '#ffffff';
    const p: [number, number, number] = [e.worldPos[0], 0.05, e.worldPos[2]];
    g.circle(p, 0.9, c, 16);
    g.circle(p, b.attackRange, c, 24);
    if (b.target) {
      const t = ctx.runtimeEntities()?.find((x) => x.id === b.target);
      if (t) g.line([p[0], 0.3, p[2]], [t.worldPos[0], 0.3, t.worldPos[2]], c);
    }
  },
});

registerGizmo({
  id: 'ai.perception',
  component: 'AiBrain',
  selectedOnly: true,
  draw(g, e) {
    const b = e.components.AiBrain as { perception: number };
    g.circle([e.worldPos[0], 0.05, e.worldPos[2]], b.perception, '#495057', 48);
  },
});
