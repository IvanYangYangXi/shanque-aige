// mod-encounter：遭遇和波次、刷怪点、刷怪区、清场判定（docs/09 第 4 节）。
// 配表：
//   enemies：id、name、model（可选）、color、size（[宽, 高, 深]）、hp、armor、speed、behavior（mod-ai 的行为）、
//            attack / special / cast（abilities 表的 id）、perception、attackRange、preferredDistance、gold（掉落）、boss（是否 Boss）
//   encounters：id、waves（[{ enemies: [{ enemy, count }], delay }]）、roomTypes（适用房间类型）、minDepth / maxDepth、weight
// 用法：发出 encounter.start { anchor, encounter }（anchor 是房间根实体或 SpawnArea 实体），敌人生成在 anchor 下的 EnemySpawn 上
//   （没有时在 anchor 周围随机）；全部波次打完且没有活着的敌人时发出 encounter.cleared { anchor, encounter }。
// 刷怪区 SpawnArea：玩家进入 activateDistance 时开始遭遇，离开 despawnDistance 后回收还活着的敌人（野外区域用，docs/09 第 7 节）。
//   和大场景流式加载联动（streamed = true）：刷怪区所在区块还没加载（scene.chunkLoaded 为 false）时不激活；区块被卸载时立即回收。
import { defineComponent, defineSystem, events, rng, scene, tables, t, debug, type Entity, type World, type Vec3 } from '@aige/sdk';
import { Health, worldPos } from '@aige/mod-combat';

export interface EnemyRow { id: string; name?: string; model?: string | null; color?: string; size?: number[]; hp: number; armor?: number; speed?: number; behavior?: string; attack?: string | null; special?: string | null; cast?: string | null; perception?: number; attackRange?: number; preferredDistance?: number; gold?: number; boss?: boolean; status?: string }
export interface WaveDef { enemies: { enemy: string; count: number }[]; delay?: number }
export interface EncounterRow { id: string; waves: WaveDef[]; roomTypes?: string[]; minDepth?: number; maxDepth?: number; weight?: number }

export const EnemySpawn = defineComponent('EnemySpawn', {
  radius: t.number(1, { label: '随机半径（米）', min: 0 }),
  only: t.string('', { label: '只刷这些敌人', description: '逗号分隔的 enemies id；为空表示不限' }),
}, { label: '刷怪点', category: '遭遇', description: '遭遇的敌人生成在所属房间（或刷怪区）下的刷怪点上；编辑器里用“扩展 ▾ → 刷怪点工具”点击地面放置' });

export const SpawnArea = defineComponent('SpawnArea', {
  encounter: t.rowRef('encounters', { label: '遭遇（encounters 表）' }),
  size: t.vec3([12, 2, 12], { label: '范围（米）' }),
  activateDistance: t.number(22, { label: '激活距离', min: 0 }),
  despawnDistance: t.number(45, { label: '回收距离', min: 0 }),
  respawn: t.bool(false, { label: '清完后可以重刷' }),
  streamed: t.bool(true, { label: '跟随区块加载', description: '大场景里所在区块加载后才激活，区块卸载时回收' }),
}, { label: '刷怪区', category: '遭遇', description: '野外区域里按玩家距离激活的遭遇；离开足够远后回收' });

/** 敌人实体上的标记 */
export const EnemyTag = defineComponent('EnemyTag', {
  enemy: t.rowRef('enemies', { label: '敌人（enemies 表）' }),
  anchor: t.entityRef({ label: '所属遭遇' }),
  gold: t.number(0, { label: '掉落金币' }),
}, { label: '敌人', category: '遭遇' });

type EncState = { encounter: string; wave: number; delay: number; spawned: number; done: boolean; cleared: boolean };
type AreaData = { encounter: string | null; size: Vec3; activateDistance: number; despawnDistance: number; respawn: boolean; streamed?: boolean; active?: boolean; cleared?: boolean };

/** 刷怪区所在区块是否已加载（普通场景、无头模拟、旧版 SDK 都视为已加载） */
function areaLoaded(p: Vec3): boolean {
  try { return (scene as { chunkLoaded?(p: Vec3): boolean }).chunkLoaded?.(p) ?? true; } catch { return true; }
}

export const enemyRow = (id: string) => tables.get<EnemyRow>('enemies', id);

/** 按 enemies 表生成一个敌人 */
export function spawnEnemy(world: World, id: string, pos: Vec3, anchor?: string | null): Entity | null {
  const row = enemyRow(id);
  if (!row) { debug.error('enemies 表里没有 ' + id); return null; }
  const size = row.size ?? [0.9, 1.6, 0.9];
  const comps: Record<string, Record<string, unknown>> = {
    Transform: { pos: [pos[0], size[1]! / 2, pos[2]], rot: [0, 0, 0], scale: [1, 1, 1] },
    StatusEffects: {},
    Stats: {},
    Health: { max: row.hp, current: row.hp, armor: row.armor ?? 0, team: 'enemy' },
    Hurtbox: { radius: Math.max(size[0]!, size[2]!) / 2, height: size[1]! },
    CharacterMotor: { speed: row.speed ?? 3.5, dashSpeed: 0, radius: Math.max(size[0]!, size[2]!) / 2, autoAim: 0, turnRate: 540 },
    ControlIntent: { driver: 'ai' },
    Abilities: { attack: row.attack ?? null, special: row.special ?? null, cast: row.cast ?? null, dashAttack: null },
    AiBrain: { behavior: row.behavior ?? 'melee', perception: row.perception ?? 18, attackRange: row.attackRange ?? 1.8, preferredDistance: row.preferredDistance ?? 0 },
    EnemyTag: { enemy: id, anchor: anchor ?? null, gold: row.gold ?? 0 },
    Knockback: { resist: row.boss ? 0.9 : 0 },
  };
  if (row.model) comps.Model = { asset: row.model, castShadow: true };
  else comps.Primitive = { shape: row.boss ? 'cylinder' : 'capsule', size: [size[0]!, size[1]!, size[2]!], color: row.color ?? '#e63946', castShadow: true };
  if (row.boss) comps.HudBar = { value: row.hp, max: row.hp, color: '#ff6b6b', width: 120, offset: size[1]! + 0.8, label: row.name ?? 'Boss' };
  const e = world.spawn({ name: row.name ?? id, tags: ['enemy', ...(row.boss ? ['boss'] : [])], components: comps });
  if ((row.gold ?? 0) > 0) goldCacheOf(world).set(e.id, row.gold!);
  return e;
}

/**
 * 掉落金币的缓存（实体 id → EnemyTag.gold）：Encounter.Drops 每步刷新一次。
 * 击杀发生在 Drops 之后的系统里时，下一步读到 combat.death 时实体已经被 Combat.Death 移除，从这里取金币（docs/09 第 11.5 节）。
 */
// 放在 World 的运行时数据上（不是模块级 WeakMap）：热重载只换脚本，World 还在，缓存不丢（aige/no-module-state）
const GOLD_CACHE_KEY = 'mod-encounter:goldCaches';
function goldCacheOf(world: World): Map<string, number> {
  let m = world.runtimeData.get(GOLD_CACHE_KEY) as Map<string, number> | undefined;
  if (!m) { m = new Map(); world.runtimeData.set(GOLD_CACHE_KEY, m); }
  return m;
}

/** 按房间类型和深度挑一个遭遇（权重） */
export function pickEncounter(roomType: string, depth: number, r: () => number): EncounterRow | undefined {
  const list = tables.rows<EncounterRow>('encounters').filter((e) => (!e.roomTypes?.length || e.roomTypes.includes(roomType)) && depth >= (e.minDepth ?? 0) && depth <= (e.maxDepth ?? 999));
  const sum = list.reduce((s, e) => s + (e.weight ?? 1), 0);
  let x = r() * sum;
  for (const e of list) { x -= e.weight ?? 1; if (x < 0) return e; }
  return list[list.length - 1];
}

function spawnPoints(world: World, anchor: Entity): { pos: Vec3; radius: number; only: string[] }[] {
  const out: { pos: Vec3; radius: number; only: string[] }[] = [];
  for (const s of world.query([EnemySpawn])) {
    let p: string | null = s.parent, inside = false;
    for (let g = 0; p && g < 8; g++) { if (p === anchor.id) { inside = true; break; } p = world.find(p)?.parent ?? null; }
    if (!inside) continue;
    const d = s.get(EnemySpawn)!;
    out.push({ pos: worldPos(world, s), radius: d.radius, only: d.only ? d.only.split(',').map((x) => x.trim()).filter(Boolean) : [] });
  }
  return out;
}

/** 开始一个遭遇（anchor 上记录进度） */
export function startEncounter(world: World, anchor: Entity, encounterId: string): void {
  const st: EncState = { encounter: encounterId, wave: 0, delay: 0.6, spawned: 0, done: false, cleared: false };
  anchor.add(EncounterProgress, st);
  debug.log('遭遇开始：' + encounterId + '（' + anchor.name + '）');
}

export const EncounterProgress = defineComponent('EncounterProgress', {
  encounter: t.string('', { label: '遭遇 id' }),
  wave: t.number(0, { label: '下一波序号' }),
  delay: t.number(0, { label: '下一波倒计时' }),
  spawned: t.number(0, { label: '已生成' }),
  done: t.bool(false, { label: '波次全部生成' }),
  cleared: t.bool(false, { label: '已清场' }),
}, { label: '遭遇进度', category: '遭遇', description: '运行时记录在房间根实体或刷怪区上' });

const aliveOf = (world: World, anchorId: string) => world.query([EnemyTag, Health]).filter((e) => e.get(EnemyTag)!.anchor === anchorId && !e.get(Health)!.dead).length;

function spawnWave(world: World, anchor: Entity, wave: WaveDef): number {
  const pts = spawnPoints(world, anchor);
  const center = worldPos(world, anchor);
  const r = rng.fork('encounter');
  let n = 0;
  for (const g of wave.enemies) {
    for (let i = 0; i < g.count; i++) {
      const cands = pts.filter((p) => !p.only.length || p.only.includes(g.enemy));
      const sp = cands.length ? cands[(n + i) % cands.length]! : null;
      const base: Vec3 = sp ? sp.pos : center;
      const rad = sp ? sp.radius : 5;
      const a = r.range(0, Math.PI * 2), d = r.range(0, rad);
      const area = anchor.get<AreaData>('SpawnArea');
      const pos: Vec3 = area && !sp ? [center[0] + r.range(-area.size[0] / 2, area.size[0] / 2), 0, center[2] + r.range(-area.size[2] / 2, area.size[2] / 2)] : [base[0] + Math.cos(a) * d, 0, base[2] + Math.sin(a) * d];
      if (spawnEnemy(world, g.enemy, pos, anchor.id)) n++;
    }
  }
  return n;
}

defineSystem({
  name: 'Encounter.Run',
  phase: 'logic',
  after: ['Ability.Run'],
  update({ world, dt }) {
    for (const ev of events.read<{ anchor: string; encounter: string }>('encounter.start')) {
      const a = world.find(ev.anchor);
      if (a) startEncounter(world, a, ev.encounter);
    }
    // 召唤
    for (const ev of events.read<{ source: string; enemy: string; count: number; pos: Vec3 }>('ability.summon')) {
      const src = world.find(ev.source);
      const anchor = src?.get(EnemyTag)?.anchor ?? null;
      const r = rng.fork('summon');
      const alive = world.query([EnemyTag]).filter((e) => e.get(EnemyTag)!.anchor === anchor).length;
      for (let i = 0; i < ev.count && alive + i < 14; i++) spawnEnemy(world, ev.enemy, [ev.pos[0] + r.range(-2.5, 2.5), 0, ev.pos[2] + r.range(-2.5, 2.5)], anchor);
    }
    for (const a of world.query([EncounterProgress])) {
      const st = a.get(EncounterProgress)!;
      if (st.cleared) continue;
      const row = tables.get<EncounterRow>('encounters', st.encounter);
      const waves = row?.waves ?? [];
      const alive = aliveOf(world, a.id);
      if (!st.done) {
        st.delay -= dt;
        // 下一波：倒计时结束，并且上一波已经打得差不多（≤ 1 个）
        if (st.delay <= 0 && (st.wave === 0 || alive <= 1)) {
          const w = waves[st.wave];
          if (w) { st.spawned += spawnWave(world, a, w); st.wave++; st.delay = waves[st.wave]?.delay ?? 1.5; }
          if (st.wave >= waves.length) st.done = true;
        }
      } else if (alive === 0) {
        st.cleared = true;
        events.emit('encounter.cleared', { anchor: a.id, encounter: st.encounter });
        debug.log('清场：' + st.encounter);
      }
    }
  },
});

/** 刷怪区：按玩家距离激活和回收 */
defineSystem({
  name: 'Encounter.Areas',
  phase: 'logic',
  before: ['Encounter.Run'],
  query: [SpawnArea],
  update({ world, entities }) {
    const player = world.findAll({ tag: 'player' })[0];
    if (!player) return;
    const pp = worldPos(world, player);
    for (const a of entities) {
      const d = a.get<AreaData>('SpawnArea')!;
      const ap = worldPos(world, a);
      const dist = Math.hypot(pp[0] - ap[0], pp[2] - ap[2]);
      const prog = a.get(EncounterProgress);
      if (prog?.cleared && !d.cleared) { d.cleared = true; d.active = false; }
      const loaded = d.streamed === false || areaLoaded(ap);
      if (!d.active && !(d.cleared && !d.respawn) && d.encounter && dist <= d.activateDistance && loaded) {
        d.active = true;
        if (prog) a.remove(EncounterProgress);
        startEncounter(world, a, d.encounter);
      } else if (d.active && (dist > d.despawnDistance || !loaded)) {
        d.active = false;
        for (const e of world.query([EnemyTag])) if (e.get(EnemyTag)!.anchor === a.id) e.destroy();
        a.remove(EncounterProgress);
        debug.log('刷怪区回收：' + a.name + (loaded ? '' : '（区块已卸载）'));
      }
    }
  },
});

/** 敌人死亡掉落金币：发出 reward.gold { amount, pos } */
defineSystem({
  name: 'Encounter.Drops',
  phase: 'logic',
  after: ['Encounter.Run'],
  update({ world }) {
    const cache = goldCacheOf(world);
    for (const ev of events.read<{ id: string; team: string; pos: Vec3 }>('combat.death')) {
      if (ev.team !== 'enemy') continue;
      const tag = world.find(ev.id)?.get(EnemyTag);
      // 实体还在（击杀发生在本系统之前）取当前值；已经被移除（击杀发生在本系统之后的系统里）取上一步缓存的值
      const gold = tag ? tag.gold ?? 0 : cache.get(ev.id) ?? 0;
      cache.delete(ev.id);
      if (gold > 0) events.emit('reward.gold', { amount: gold, pos: ev.pos });
    }
    // 刷新缓存：只保留还活着的敌人（运行中被改过的 gold 也跟着更新）
    cache.clear();
    for (const e of world.query([EnemyTag])) { const g = e.get(EnemyTag)!.gold; if (g > 0) cache.set(e.id, g); }
  },
});