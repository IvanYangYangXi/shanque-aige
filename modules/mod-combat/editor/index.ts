// mod-combat 的编辑器扩展：显示受击框（docs/09 第 4 节）。编辑模式和运行中都画；运行中按阵营着色，无敌时变白。
import { registerGizmo } from '@aige/editor-sdk';

registerGizmo({
  id: 'combat.hitboxes',
  component: 'Hurtbox',
  draw(g, e) {
    const hb = e.components.Hurtbox as { radius: number; height: number };
    const h = e.components.Health as { team?: string; invuln?: number; dead?: boolean } | undefined;
    if (h?.dead) return;
    const color = (h?.invuln ?? 0) > 0 ? '#ffffff' : h?.team === 'player' ? '#3ddc97' : h?.team === 'enemy' ? '#ff4d6d' : '#ffd166';
    const base: [number, number, number] = [e.worldPos[0], e.worldPos[1] - hb.height / 2 + 0.02, e.worldPos[2]];
    g.circle(base, hb.radius, color, 20);
    g.circle([base[0], base[1] + hb.height, base[2]], hb.radius, color, 20);
  },
});

registerGizmo({
  id: 'combat.projectiles',
  component: 'Projectile',
  when: 'play',
  draw(g, e) {
    const p = e.components.Projectile as { radius: number; dir: [number, number]; speed: number };
    g.circle(e.worldPos, p.radius, '#ffd166', 12);
    g.line(e.worldPos, [e.worldPos[0] + p.dir[0] * p.speed * 0.15, e.worldPos[1], e.worldPos[2] + p.dir[1] * p.speed * 0.15], '#ffd166');
  },
});
