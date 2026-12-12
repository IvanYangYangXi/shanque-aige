// mod-ability 的编辑器扩展：技能时间轴检视器（docs/09 第 4 节）。
// 选中带 Abilities 组件的实体时，Details 里每个槽显示一条时间轴：前摇（黄）→ 判定（红）→ 后摇（灰），下面写伤害、冷却、范围；
// 有连段时把后面几段接着画出来。数值来自 abilities 表（改表后重新选中即可刷新）。
import { registerInspector } from '@aige/editor-sdk';

const SLOT_LABEL: Readonly<Record<string, string>> = Object.freeze({ attack: '攻击', special: '特殊', cast: '施法', dashAttack: '冲刺攻击' });

registerInspector({
  component: 'Abilities',
  title: '技能时间轴（abilities 表）',
  render(host, ctx) {
    host.style.cssText = 'font-size:12px;display:flex;flex-direction:column;gap:6px;margin-top:4px';
    let alive = true;
    void (async () => {
      const rows = await ctx.tables.rows('abilities').catch(() => []);
      if (!alive) return;
      const byId = new Map(rows.map((r) => [String(r.id), r]));
      const scale = 120; // 像素 / 秒
      for (const slot of ['attack', 'special', 'cast', 'dashAttack']) {
        const id = ctx.value[slot] as string | null;
        const box = document.createElement('div');
        const chain: Record<string, any>[] = [];
        for (let cur = id ? byId.get(id) : undefined, n = 0; cur && n < 5; cur = cur.combo ? byId.get(String(cur.combo)) : undefined, n++) chain.push(cur);
        box.innerHTML = '<div style="opacity:.75">' + (SLOT_LABEL[slot] ?? slot) + '：' + (id ?? '（空）') + (id && !chain.length ? ' <span style="color:#ff6b6b">表里没有这一行</span>' : '') + '</div>';
        const bar = document.createElement('div');
        bar.style.cssText = 'display:flex;align-items:center;height:14px;margin:2px 0';
        for (const r of chain) {
          const seg = (sec: number, color: string, tip: string) => { const s = document.createElement('div'); s.title = tip + ' ' + sec.toFixed(2) + 's'; s.style.cssText = 'height:12px;background:' + color + ';width:' + Math.max(2, sec * scale) + 'px'; bar.appendChild(s); };
          seg(Number(r.windup ?? 0.08), '#e9c46a', r.name + ' 前摇');
          seg(Number(r.active ?? 0.06), '#e63946', r.name + ' 判定');
          seg(Number(r.recovery ?? 0.18), '#6c757d', r.name + ' 后摇');
          if (r.combo) { const gap = document.createElement('div'); gap.title = '连段窗口 ' + (r.comboWindow ?? 0.45) + 's'; gap.style.cssText = 'width:' + Math.max(4, Number(r.comboWindow ?? 0.45) * scale * 0.3) + 'px;border-top:1px dashed #888;height:0'; bar.appendChild(gap); }
        }
        box.appendChild(bar);
        if (chain.length) {
          const info = document.createElement('div');
          info.style.cssText = 'opacity:.7';
          info.textContent = chain.map((r) => r.name + '：伤害 ' + r.damage + '，' + r.shape + (r.range ? ' ' + r.range + 'm' : '') + (r.cooldown ? '，冷却 ' + r.cooldown + 's' : '') + (r.status ? '，附加 ' + r.status : '')).join(' → ');
          box.appendChild(info);
        }
        host.appendChild(box);
      }
    })();
    return () => { alive = false; };
  },
});
