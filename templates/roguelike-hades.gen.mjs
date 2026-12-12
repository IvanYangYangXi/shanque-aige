// 生成 templates/roguelike-hades（类哈迪斯肉鸽模板，docs/09）的场景、预制体、配表。改内容时改这里再运行：
//   node templates/roguelike-hades.gen.mjs
// 生成的文件可以直接手改；这个脚本只是方便批量调整白盒布局和数值。
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'roguelike-hades');
const ENC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
let seq = 0;
const id = (k) => { let n = ++seq, s = ''; for (let i = 0; i < 26; i++) { s = ENC[n % 32] + s; n = Math.floor(n / 32); } return k + '_' + s; };
const write = (rel, data) => { const f = path.join(OUT, rel); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n'); };
const T = (pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1]) => ({ pos, rot, scale });
const box = (size, color, extra = {}) => ({ shape: 'box', size, color, roughness: 0.9, metallic: 0, castShadow: true, material: null, ...extra });

// ---------------- 项目 ----------------
for (const d of ['scenes', 'prefabs', 'tables', 'scripts']) if (existsSync(path.join(OUT, d))) rmSync(path.join(OUT, d), { recursive: true });
write('project.json', {
  format: 'aige.project/1', name: 'roguelike-hades', displayName: '类哈迪斯肉鸽',
  engine: { version: '^0.1.0' }, template: { id: 'roguelike-hades', version: '0.1.0' },
  startScene: 'scenes/hub.scene.json',
  modules: Object.fromEntries(['mod-combat', 'mod-status', 'mod-character', 'mod-ability', 'mod-ai', 'mod-encounter', 'mod-roomgraph', 'mod-reward', 'mod-meta', 'mod-bot'].map((m) => ['@aige/' + m, '0.1.0'])),
  units: { meter: 1, up: '+Y', forward: '-Z' },
});
write('tsconfig.json', { extends: './.aige/tsconfig.base.json' });
write('gitignore.txt', '.aige/\n');
write('settings/physics.json', { format: 'aige.settings.physics/1', gravity: [0, -9.81, 0] });
write('settings/rendering.json', { format: 'aige.settings.rendering/1', tier: 'auto', toneMapping: 'aces', exposure: 1 });
write('settings/input.json', {
  format: 'aige.input/1',
  actions: {
    move: { type: 'axis2', keys: [{ up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD' }, { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' }] },
    attack: { type: 'button', keys: ['Mouse0', 'KeyJ'] },
    special: { type: 'button', keys: ['Mouse2', 'KeyK'] },
    cast: { type: 'button', keys: ['KeyQ'] },
    dash: { type: 'button', keys: ['Space'] },
    interact: { type: 'button', keys: ['KeyE'] },
    choose1: { type: 'button', keys: ['Digit1'] },
    choose2: { type: 'button', keys: ['Digit2'] },
    choose3: { type: 'button', keys: ['Digit3'] },
  },
});
write('design/workflow.json', { format: 'aige.workflow/1', stage: 'core', stages: { concept: { status: 'done' }, core: { status: 'active' } } });

// ---------------- 配表 ----------------
const schema = (title, properties, required) => ({ format: 'aige.table-schema/1', title, properties: { id: { type: 'string' }, ...properties }, required });
const S = (type, o = {}) => ({ type, ...o });
const tables = {};
tables.characters = [schema('角色', {
  name: S('string', { title: '名字' }), model: S('assetRef', { assetType: 'model', nullable: true, title: '模型（为空时用白盒胶囊体）' }), color: S('color', { title: '白盒颜色' }),
  height: S('number', { minimum: 0.5, title: '身高' }), hp: S('number', { minimum: 1, title: '生命' }), armor: S('number', { minimum: 0, maximum: 0.9, title: '抗性' }), speed: S('number', { minimum: 0, title: '移速' }),
  dashSpeed: S('number', { minimum: 0 }), dashTime: S('number', { minimum: 0.01 }), dashCooldown: S('number', { minimum: 0 }), dashCharges: S('integer', { minimum: 1 }),
  abilities: S('object', { title: '初始技能', properties: { attack: S('rowRef', { table: 'abilities' }), special: S('rowRef', { table: 'abilities' }), cast: S('rowRef', { table: 'abilities' }), dashAttack: S('rowRef', { table: 'abilities' }) } }),
}, ['name', 'hp', 'speed']), [
  { id: 'hero', name: '影刃', model: null, color: '#4cc9f0', height: 1.8, hp: 100, armor: 0, speed: 7, dashSpeed: 22, dashTime: 0.16, dashCooldown: 0.45, dashCharges: 1, abilities: { attack: 'strike_1', special: 'heavy_slash', cast: 'spirit_bolt', dashAttack: 'dash_strike' } },
]];
const ab = (o) => ({ cooldown: 0, charges: 1, windup: 0.08, active: 0.06, recovery: 0.18, knockback: 1, ...o });
tables.abilities = [schema('技能', {
  name: S('string'), text: S('string'), type: S('enum', { enum: ['attack', 'special', 'cast', 'dash', 'dashAttack'] }), damage: S('number', { minimum: 0 }),
  cooldown: S('number', { minimum: 0 }), charges: S('integer', { minimum: 1 }), shape: S('enum', { enum: ['arc', 'circle', 'line', 'projectile', 'self'], title: '范围形状' }),
  range: S('number', { minimum: 0 }), angle: S('number', { minimum: 0, maximum: 360 }), width: S('number', { minimum: 0 }),
  windup: S('number', { minimum: 0 }), active: S('number', { minimum: 0 }), recovery: S('number', { minimum: 0 }), lunge: S('number', { minimum: 0 }), knockback: S('number', { minimum: 0 }), crit: S('number', { minimum: 0, maximum: 1 }),
  projectileSpeed: S('number', { minimum: 0 }), count: S('integer', { minimum: 1 }), spread: S('number', { minimum: 0 }),
  status: S('rowRef', { table: 'status_effects', nullable: true }), selfStatus: S('rowRef', { table: 'status_effects', nullable: true }),
  combo: S('rowRef', { table: 'abilities', nullable: true }), comboWindow: S('number', { minimum: 0 }),
  summon: S('rowRef', { table: 'enemies', nullable: true }), summonCount: S('integer', { minimum: 1 }),
  anim: S('string', { title: '动画' }), vfx: S('string', { title: '特效' }), sfx: S('assetRef', { assetType: 'audio', nullable: true, title: '音效' }), color: S('color'),
}, ['name', 'type', 'damage', 'shape']), [
  ab({ id: 'strike_1', name: '斩击·一', text: '三段连击的第一段', type: 'attack', damage: 12, shape: 'arc', range: 2.3, angle: 110, combo: 'strike_2', comboWindow: 0.45, anim: 'attack1', vfx: 'slash' }),
  ab({ id: 'strike_2', name: '斩击·二', text: '连击第二段', type: 'attack', damage: 14, shape: 'arc', range: 2.3, angle: 110, combo: 'strike_3', comboWindow: 0.45, anim: 'attack2', vfx: 'slash' }),
  ab({ id: 'strike_3', name: '斩击·终', text: '连击终结：大范围、强击退', type: 'attack', damage: 22, shape: 'arc', range: 2.7, angle: 170, windup: 0.12, recovery: 0.3, knockback: 2.5, lunge: 0.8, anim: 'attack3', vfx: 'slash_big' }),
  ab({ id: 'heavy_slash', name: '重劈', text: '右键：蓄力重劈，前方大扇形', type: 'special', damage: 30, shape: 'arc', range: 3.3, angle: 140, cooldown: 1.2, windup: 0.22, recovery: 0.3, knockback: 3, anim: 'special', vfx: 'cleave' }),
  ab({ id: 'spirit_bolt', name: '魂弹', text: 'Q：发射魂弹，命中后目标虚弱', type: 'cast', damage: 18, shape: 'projectile', range: 15, projectileSpeed: 18, cooldown: 2, charges: 2, windup: 0.1, recovery: 0.15, status: 'weak', color: '#7cc7ff', anim: 'cast', vfx: 'bolt' }),
  ab({ id: 'dash_strike', name: '冲刺斩', text: '冲刺中按攻击：沿冲刺方向贯穿', type: 'dashAttack', damage: 16, shape: 'line', range: 3.6, width: 1.5, windup: 0.04, recovery: 0.2, lunge: 1.5, anim: 'dash_attack', vfx: 'thrust' }),
  ab({ id: 'nova', name: '炎爆', text: '以自身为中心爆炸并点燃（奖励解锁）', type: 'special', damage: 26, shape: 'circle', range: 4, cooldown: 2.4, windup: 0.25, recovery: 0.3, knockback: 2.5, status: 'burn', color: '#ff7a59', anim: 'special', vfx: 'nova' }),
  ab({ id: 'volley', name: '扇形魂弹', text: '一次发射 3 枚魂弹（奖励解锁）', type: 'cast', damage: 14, shape: 'projectile', range: 14, projectileSpeed: 17, count: 3, spread: 36, cooldown: 2.2, charges: 2, status: 'weak', color: '#a0e7ff', anim: 'cast', vfx: 'bolt' }),
  // 敌人技能
  ab({ id: 'e_bite', name: '撕咬', type: 'attack', damage: 10, shape: 'arc', range: 1.7, angle: 90, cooldown: 1.1, windup: 0.4, recovery: 0.35 }),
  ab({ id: 'e_shot', name: '骨箭', type: 'attack', damage: 11, shape: 'projectile', range: 15, projectileSpeed: 11, cooldown: 1.8, windup: 0.45, recovery: 0.3, color: '#ff7a59' }),
  ab({ id: 'e_charge', name: '冲撞', type: 'special', damage: 14, shape: 'line', range: 1.6, width: 1.6, lunge: 6, cooldown: 3.2, windup: 0.65, active: 0.35, recovery: 0.5, knockback: 3 }),
  ab({ id: 'e_summon', name: '唤尸', type: 'cast', damage: 0, shape: 'self', summon: 'husk', summonCount: 2, cooldown: 7, windup: 0.9, recovery: 0.4 }),
  ab({ id: 'e_slam', name: '震地', type: 'special', damage: 18, shape: 'circle', range: 3, cooldown: 3.5, windup: 0.75, recovery: 0.5, knockback: 3, status: 'chill' }),
  ab({ id: 'b_sweep', name: '横扫', type: 'attack', damage: 16, shape: 'arc', range: 3.6, angle: 200, cooldown: 1.4, windup: 0.5, recovery: 0.45, knockback: 3 }),
  ab({ id: 'b_volley', name: '骨雨', type: 'special', damage: 8, shape: 'projectile', range: 16, projectileSpeed: 10, count: 7, spread: 120, cooldown: 3.2, windup: 0.6, recovery: 0.4, color: '#ff4d6d' }),
  ab({ id: 'b_summon', name: '亡者召集', type: 'cast', damage: 0, shape: 'self', summon: 'husk', summonCount: 3, cooldown: 8, windup: 1, recovery: 0.5, selfStatus: 'rage' }),
]];
tables.status_effects = [schema('状态', {
  name: S('string'), text: S('string'), duration: S('number', { minimum: 0, title: '持续（秒，0 = 永久）' }), maxStacks: S('integer', { minimum: 1 }),
  stackRule: S('enum', { enum: ['refresh', 'add', 'independent'] }), tags: S('array', { items: S('string') }), excludeTags: S('array', { items: S('string') }),
  modifiers: S('object', { properties: { damageMul: S('number'), damageTakenMul: S('number'), speedMul: S('number'), critChance: S('number'), critMult: S('number'), attackSpeedMul: S('number'), maxHpBonus: S('number') } }),
  tickDamage: S('number', { minimum: 0 }), color: S('color'),
}, ['name', 'duration']), [
  { id: 'burn', name: '灼烧', text: '每秒受到火焰伤害，可叠 3 层', duration: 3, maxStacks: 3, stackRule: 'add', tags: ['debuff', 'fire'], excludeTags: ['ice'], tickDamage: 4, color: '#ff7a59' },
  { id: 'chill', name: '冰缓', text: '移速降低 40%（和灼烧互斥）', duration: 2.5, maxStacks: 1, stackRule: 'refresh', tags: ['debuff', 'ice'], excludeTags: ['fire'], modifiers: { speedMul: -0.4, attackSpeedMul: -0.2 }, color: '#7cc7ff' },
  { id: 'weak', name: '虚弱', text: '造成的伤害降低 25%', duration: 4, maxStacks: 1, stackRule: 'refresh', tags: ['debuff'], modifiers: { damageMul: -0.25 }, color: '#b8b8b8' },
  { id: 'vulnerable', name: '易伤', text: '受到的伤害提高 30%，可叠 2 层', duration: 4, maxStacks: 2, stackRule: 'independent', tags: ['debuff'], modifiers: { damageTakenMul: 0.3 }, color: '#ffd166' },
  { id: 'haste', name: '迅捷', text: '移速 +20%、攻速 +15%（本局永久）', duration: 0, maxStacks: 3, stackRule: 'add', tags: ['buff'], modifiers: { speedMul: 0.2, attackSpeedMul: 0.15 }, color: '#3ddc97' },
  { id: 'rage', name: '狂怒', text: '伤害 +12%，每层叠加（本局永久）', duration: 0, maxStacks: 5, stackRule: 'add', tags: ['buff'], modifiers: { damageMul: 0.12 }, color: '#ff4d6d' },
]];
tables.enemies = [schema('敌人', {
  name: S('string'), model: S('assetRef', { assetType: 'model', nullable: true }), color: S('color'), size: S('vec3', { title: '白盒尺寸' }),
  hp: S('number', { minimum: 1 }), armor: S('number', { minimum: 0, maximum: 0.9 }), speed: S('number', { minimum: 0 }),
  behavior: S('enum', { enum: ['melee', 'ranged', 'charger', 'summoner', 'elite', 'boss'], title: 'AI 行为' }),
  attack: S('rowRef', { table: 'abilities', nullable: true }), special: S('rowRef', { table: 'abilities', nullable: true }), cast: S('rowRef', { table: 'abilities', nullable: true }),
  perception: S('number', { minimum: 0 }), attackRange: S('number', { minimum: 0 }), preferredDistance: S('number', { minimum: 0 }),
  gold: S('integer', { minimum: 0, title: '掉落金币' }), boss: S('boolean'),
}, ['name', 'hp', 'behavior']), [
  { id: 'husk', name: '行尸', color: '#9a8c98', size: [0.9, 1.6, 0.9], hp: 30, armor: 0, speed: 3.6, behavior: 'melee', attack: 'e_bite', special: null, cast: null, perception: 18, attackRange: 1.6, preferredDistance: 0, gold: 3, boss: false },
  { id: 'archer', name: '骨弓手', color: '#e9c46a', size: [0.8, 1.7, 0.8], hp: 26, armor: 0, speed: 3.2, behavior: 'ranged', attack: 'e_shot', special: null, cast: null, perception: 20, attackRange: 9, preferredDistance: 7, gold: 4, boss: false },
  { id: 'brute', name: '蛮兵', color: '#e76f51', size: [1.3, 1.9, 1.3], hp: 60, armor: 0.1, speed: 2.8, behavior: 'charger', attack: 'e_bite', special: 'e_charge', cast: null, perception: 18, attackRange: 1.9, preferredDistance: 0, gold: 6, boss: false },
  { id: 'cultist', name: '唤灵者', color: '#8338ec', size: [0.9, 1.8, 0.9], hp: 40, armor: 0, speed: 3, behavior: 'summoner', attack: 'e_bite', special: null, cast: 'e_summon', perception: 20, attackRange: 1.6, preferredDistance: 8, gold: 6, boss: false },
  { id: 'knight', name: '冥铠骑士', color: '#457b9d', size: [1.2, 2.1, 1.2], hp: 110, armor: 0.25, speed: 3.2, behavior: 'elite', attack: 'e_bite', special: 'e_slam', cast: null, perception: 20, attackRange: 2, preferredDistance: 0, gold: 12, boss: false },
  { id: 'warden', name: '守墓者', color: '#d00000', size: [2.2, 3.2, 2.2], hp: 600, armor: 0.2, speed: 3, behavior: 'boss', attack: 'b_sweep', special: 'b_volley', cast: 'b_summon', perception: 40, attackRange: 3.2, preferredDistance: 0, gold: 50, boss: true },
]];
const wave = (list, delay) => ({ enemies: list.map(([enemy, count]) => ({ enemy, count })), ...(delay !== undefined ? { delay } : {}) });
tables.encounters = [schema('遭遇', {
  waves: S('array', { minItems: 1, items: S('object', { properties: { enemies: S('array', { minItems: 1, items: S('object', { properties: { enemy: S('rowRef', { table: 'enemies' }), count: S('integer', { minimum: 1 }) }, required: ['enemy', 'count'] }) }), delay: S('number', { minimum: 0 }) }, required: ['enemies'] }) }),
  roomTypes: S('array', { items: S('enum', { enum: ['combat', 'elite', 'boss', 'reward', 'shop'] }) }), minDepth: S('integer', { minimum: 0 }), maxDepth: S('integer', { minimum: 0 }), weight: S('number', { minimum: 0 }),
}, ['waves']), [
  { id: 'enc_intro', waves: [wave([['husk', 2]])], roomTypes: ['combat'], minDepth: 0, maxDepth: 0, weight: 1 },
  { id: 'enc_husks', waves: [wave([['husk', 3]]), wave([['husk', 2], ['archer', 1]], 1.5)], roomTypes: ['combat'], minDepth: 1, maxDepth: 6, weight: 3 },
  { id: 'enc_archers', waves: [wave([['archer', 2], ['husk', 1]]), wave([['archer', 2]], 1.5)], roomTypes: ['combat'], minDepth: 1, maxDepth: 6, weight: 2 },
  { id: 'enc_brutes', waves: [wave([['brute', 1], ['husk', 2]]), wave([['brute', 1], ['archer', 1]], 2)], roomTypes: ['combat'], minDepth: 2, maxDepth: 6, weight: 2 },
  { id: 'enc_cult', waves: [wave([['cultist', 1], ['husk', 2]]), wave([['cultist', 1], ['archer', 1]], 2)], roomTypes: ['combat'], minDepth: 2, maxDepth: 6, weight: 2 },
  { id: 'enc_knight', waves: [wave([['husk', 2], ['archer', 1]]), wave([['knight', 1]], 1.5)], roomTypes: ['combat'], minDepth: 3, maxDepth: 6, weight: 1.5 },
  { id: 'enc_boss', waves: [wave([['warden', 1]])], roomTypes: ['boss'], minDepth: 0, maxDepth: 99, weight: 1 },
  { id: 'wild_pack', waves: [wave([['husk', 3]]), wave([['archer', 2]], 2)], roomTypes: [], minDepth: 0, maxDepth: 99, weight: 0 },
  { id: 'wild_elite', waves: [wave([['brute', 1], ['husk', 2]]), wave([['knight', 1]], 2)], roomTypes: [], minDepth: 0, maxDepth: 99, weight: 0 },
]];
const rooms = [
  ['r_hall', 'combat', '石柱大厅'], ['r_crossing', 'combat', '十字回廊'], ['r_pit', 'combat', '深坑'], ['r_crypt', 'combat', '墓室'], ['r_court', 'combat', '庭院'],
  ['r_shrine', 'reward', '祝福神龛'], ['r_shop', 'shop', '冥河商人'], ['r_throne', 'boss', '守墓者王座'],
];
tables.rooms = [schema('房间', {
  name: S('string'), prefab: S('string', { title: '预制体路径' }), type: S('enum', { enum: ['combat', 'elite', 'reward', 'shop', 'boss'], title: '房间类型' }),
  biome: S('rowRef', { table: 'biomes', nullable: true, title: '生物群系（为空表示通用）' }), weight: S('number', { minimum: 0 }), exits: S('integer', { minimum: 1, maximum: 4, title: '出口数量' }),
}, ['prefab', 'type']), rooms.map(([rid, type, name]) => ({ id: rid, name, prefab: 'prefabs/rooms/' + rid + '.prefab.json', type, biome: 'crypt', weight: 1, exits: type === 'boss' ? 1 : 2 }))];
tables.biomes = [schema('生物群系', {
  name: S('string'), length: S('integer', { minimum: 2, title: '房间链长度' }),
  typeWeights: S('object', { properties: { combat: S('number'), elite: S('number'), reward: S('number'), shop: S('number') }, title: '房间类型权重' }),
  required: S('array', { title: '必出房间', items: S('object', { properties: { type: S('enum', { enum: ['combat', 'elite', 'reward', 'shop', 'boss'] }), minDepth: S('integer', { minimum: 0 }), maxDepth: S('integer', { minimum: 0 }) }, required: ['type', 'minDepth', 'maxDepth'] }) }),
  branchChance: S('number', { minimum: 0, maximum: 1 }), wildScene: S('string', { title: '野外场景' }),
}, ['name', 'length']), [
  { id: 'crypt', name: '墓窟', length: 7, typeWeights: { combat: 6, reward: 1.5, shop: 0.5 }, required: [{ type: 'reward', minDepth: 2, maxDepth: 2 }, { type: 'shop', minDepth: 4, maxDepth: 5 }, { type: 'boss', minDepth: 6, maxDepth: 6 }], branchChance: 0.35, wildScene: 'scenes/wilds.scene.json' },
]];
const rw = (o) => ({ weight: 1, maxPicks: 1, ...o });
tables.rewards = [schema('奖励', {
  name: S('string'), text: S('string'), rarity: S('enum', { enum: ['common', 'rare', 'epic', 'legendary'] }), weight: S('number', { minimum: 0 }), maxPicks: S('integer', { minimum: 1 }),
  requires: S('array', { items: S('rowRef', { table: 'rewards' }) }), excludes: S('array', { items: S('rowRef', { table: 'rewards' }) }), minDepth: S('integer', { minimum: 0 }), price: S('integer', { minimum: 0 }),
  kind: S('enum', { enum: ['stat', 'status', 'ability', 'abilityMod', 'heal', 'gold'], title: '效果类型' }),
  stat: S('enum', { enum: ['damageMul', 'damageTakenMul', 'speedMul', 'critChance', 'critMult', 'attackSpeedMul', 'maxHpBonus'] }), value: S('number'),
  status: S('rowRef', { table: 'status_effects', nullable: true }), slot: S('enum', { enum: ['attack', 'special', 'cast', 'dashAttack'] }), ability: S('rowRef', { table: 'abilities', nullable: true }), color: S('color'),
}, ['name', 'rarity', 'kind']), [
  rw({ id: 'rw_might', name: '力量之印', text: '伤害 +10%', rarity: 'common', kind: 'stat', stat: 'damageMul', value: 0.1, maxPicks: 3 }),
  rw({ id: 'rw_vigor', name: '活力之印', text: '生命上限 +20', rarity: 'common', kind: 'stat', stat: 'maxHpBonus', value: 20, maxPicks: 3 }),
  rw({ id: 'rw_swift', name: '疾行之印', text: '移速 +10%', rarity: 'common', kind: 'stat', stat: 'speedMul', value: 0.1, maxPicks: 2 }),
  rw({ id: 'rw_keen', name: '锐利之印', text: '暴击率 +8%', rarity: 'common', kind: 'stat', stat: 'critChance', value: 0.08, maxPicks: 3 }),
  rw({ id: 'rw_guard', name: '坚韧之印', text: '受到伤害 -10%', rarity: 'common', kind: 'stat', stat: 'damageTakenMul', value: -0.1, maxPicks: 2 }),
  rw({ id: 'rw_flurry', name: '连舞', text: '攻速 +15%', rarity: 'rare', kind: 'stat', stat: 'attackSpeedMul', value: 0.15, maxPicks: 2 }),
  rw({ id: 'rw_brutal', name: '残暴', text: '暴击伤害 +50%', rarity: 'rare', kind: 'stat', stat: 'critMult', value: 0.5, requires: ['rw_keen'] }),
  rw({ id: 'rw_haste', name: '迅捷祝福', text: '获得迅捷：移速和攻速提升', rarity: 'rare', kind: 'status', status: 'haste', maxPicks: 2 }),
  rw({ id: 'rw_rage', name: '狂怒祝福', text: '获得一层狂怒：伤害 +12%', rarity: 'rare', kind: 'status', status: 'rage', maxPicks: 3 }),
  rw({ id: 'rw_fire_blade', name: '炎刃', text: '普通攻击附带灼烧', rarity: 'rare', kind: 'abilityMod', slot: 'attack', status: 'burn', excludes: ['rw_frost_blade'] }),
  rw({ id: 'rw_frost_blade', name: '霜刃', text: '普通攻击附带冰缓', rarity: 'rare', kind: 'abilityMod', slot: 'attack', status: 'chill', excludes: ['rw_fire_blade'] }),
  rw({ id: 'rw_heavy_edge', name: '重刃', text: '重劈伤害 +12', rarity: 'common', kind: 'abilityMod', slot: 'special', value: 12, maxPicks: 2 }),
  rw({ id: 'rw_sharp_bolt', name: '锋锐魂弹', text: '施法伤害 +10，并附带易伤', rarity: 'rare', kind: 'abilityMod', slot: 'cast', status: 'vulnerable', value: 10 }),
  rw({ id: 'rw_dash_edge', name: '影袭', text: '冲刺斩伤害 +14', rarity: 'common', kind: 'abilityMod', slot: 'dashAttack', value: 14 }),
  rw({ id: 'rw_nova', name: '炎爆术', text: '右键换成炎爆：周身爆炸并点燃', rarity: 'epic', kind: 'ability', slot: 'special', ability: 'nova', minDepth: 1 }),
  rw({ id: 'rw_volley', name: '扇形魂弹', text: 'Q 换成一次发射 3 枚魂弹', rarity: 'epic', kind: 'ability', slot: 'cast', ability: 'volley', minDepth: 1 }),
  rw({ id: 'rw_inferno', name: '业火', text: '炎爆伤害 +20', rarity: 'legendary', kind: 'abilityMod', slot: 'special', value: 20, requires: ['rw_nova'] }),
  rw({ id: 'rw_heal', name: '生命泉', text: '回复 40 生命', rarity: 'common', kind: 'heal', value: 40, maxPicks: 9 }),
  rw({ id: 'rw_big_heal', name: '圣泉', text: '回复 100 生命', rarity: 'rare', kind: 'heal', value: 100, maxPicks: 9 }),
  rw({ id: 'rw_gold', name: '冥币袋', text: '获得 40 金币', rarity: 'common', kind: 'gold', value: 40, maxPicks: 9 }),
]];
tables.meta_upgrades = [schema('局外成长', {
  name: S('string'), text: S('string'), cost: S('integer', { minimum: 0, title: '基础价格（第 n 级 = 价格 × n）' }),
  stat: S('enum', { enum: ['damageMul', 'damageTakenMul', 'speedMul', 'critChance', 'critMult', 'attackSpeedMul', 'maxHpBonus'] }), value: S('number', { title: '每级加成' }), max: S('integer', { minimum: 1, title: '等级上限' }),
}, ['name', 'cost', 'stat', 'value', 'max']), [
  { id: 'mu_vitality', name: '坚毅', text: '生命上限 +10 / 级', cost: 20, stat: 'maxHpBonus', value: 10, max: 5 },
  { id: 'mu_might', name: '杀意', text: '伤害 +5% / 级', cost: 30, stat: 'damageMul', value: 0.05, max: 5 },
  { id: 'mu_swift', name: '轻身', text: '移速 +4% / 级', cost: 25, stat: 'speedMul', value: 0.04, max: 3 },
  { id: 'mu_luck', name: '天眷', text: '暴击率 +3% / 级', cost: 35, stat: 'critChance', value: 0.03, max: 3 },
  { id: 'mu_guard', name: '石肤', text: '受到伤害 -4% / 级', cost: 40, stat: 'damageTakenMul', value: -0.04, max: 3 },
]];
for (const [name, [sch, rows]] of Object.entries(tables)) {
  write('tables/' + name + '.schema.json', sch);
  write('tables/' + name + '.table.json', '[\n' + [...rows].sort((a, b) => (a.id < b.id ? -1 : 1)).map((r) => JSON.stringify(r)).join(',\n') + '\n]\n');
}

// ---------------- 房间预制体（白盒） ----------------
const ROOM = 24;
// 地面、墙、柱子带静态 Collider：参与导航网格烘焙（navmesh_bake，docs/09 第 6 节）；角色移动仍用 solid 标签的圆-盒推出
const COL = { Collider: { shape: 'auto', size: [1, 1, 1], offset: [0, 0, 0], friction: 0.8, restitution: 0, sensor: false } };
const prefabIds = {};
function roomPrefab(rid, type, name, layout) {
  const ents = [];
  const add = (nm, comps, tags) => { const e = { id: 'l' + (ents.length + 1), name: nm, parent: ents.length ? 'l1' : null, components: comps }; if (tags) e.tags = tags; ents.push(e); return e; };
  const floorColor = { combat: '#3d3a4b', reward: '#2f4858', shop: '#4a3f2a', boss: '#4a1f24' }[type];
  add(name, { Transform: T(), RoomBounds: { room: rid, size: [ROOM - 1, 4, ROOM - 1] } });
  add('Floor', { Transform: T([0, -0.05, 0]), Primitive: box([ROOM, 0.1, ROOM], floorColor, { castShadow: false }), ...COL });
  const H = ROOM / 2;
  // 墙：北墙留两个门洞（x = ±4），南墙留进门口
  const wall = (nm, pos, size) => add(nm, { Transform: T(pos), Primitive: box(size, '#24232b'), ...COL }, ['solid']);
  wall('Wall_W', [-H, 1, 0], [0.6, 2, ROOM]); wall('Wall_E', [H, 1, 0], [0.6, 2, ROOM]);
  wall('Wall_S', [0, 1, H], [ROOM, 2, 0.6]);
  wall('Wall_N1', [-8.5, 1, -H], [7, 2, 0.6]); wall('Wall_N2', [0, 1, -H], [5, 2, 0.6]); wall('Wall_N3', [8.5, 1, -H], [7, 2, 0.6]);
  add('PlayerSpawn', { Transform: T([0, 0.9, H - 2.5]), PlayerSpawn: { note: '进门的位置' } });
  const exits = type === 'boss' ? [0] : [-4, 4];
  if (type === 'boss') { /* boss 房：北墙中间开一个出口 */ ents.find((e) => e.name === 'Wall_N2').components.Primitive.size = [1, 2, 0.6]; ents.find((e) => e.name === 'Wall_N2').components.Transform.pos = [-3, 1, -H]; }
  exits.forEach((x, i) => add('Door_' + (i + 1), { Transform: T([x, 0.15, -H + 0.6]), Primitive: box([2.6, 0.3, 1.2], '#5c5f66', { castShadow: false }), RoomDoor: { dir: 'north', kind: 'exit', radius: 1.5 }, Highlight: { enabled: false, color: '#ffd166', thickness: 2, pulse: 1.5 } }));
  for (const [k, p] of (layout.pillars ?? []).entries()) add('Pillar_' + (k + 1), { Transform: T([p[0], 1, p[1]]), Primitive: box([p[2] ?? 1.6, 2, p[3] ?? 1.6], '#56536a'), ...COL }, ['solid']);
  for (const [k, p] of (layout.spawns ?? []).entries()) add('EnemySpawn_' + (k + 1), { Transform: T([p[0], 0, p[1]]), EnemySpawn: { radius: 1.2, only: p[2] ?? '' } });
  for (const [k, p] of (layout.props ?? []).entries()) add(p.name ?? 'Prop_' + (k + 1), { Transform: T(p.pos), Primitive: box(p.size, p.color, { shape: p.shape ?? 'box' }), ...(p.solid ? COL : {}) }, p.solid ? ['solid'] : undefined);
  const pid = id('a');
  prefabIds[rid] = pid;
  write('prefabs/rooms/' + rid + '.prefab.json', { format: 'aige.prefab/1', id: pid, name, entities: ents });
}
const S4 = [[-6, -5], [6, -5], [-6, 2], [6, 2]];
roomPrefab('r_hall', 'combat', '石柱大厅', { pillars: [[-5, -1], [5, -1], [-5, 5], [5, 5]], spawns: S4 });
roomPrefab('r_crossing', 'combat', '十字回廊', { pillars: [[-7, -6, 4, 1], [7, -6, 4, 1], [-7, 4, 4, 1], [7, 4, 4, 1]], spawns: [[0, -6], [-8, -1], [8, -1], [0, 2]] });
roomPrefab('r_pit', 'combat', '深坑', { pillars: [[0, -1, 5, 5]], spawns: [[-7, -7], [7, -7], [-7, 4], [7, 4]], props: [{ name: 'Pit', pos: [0, 0.02, -1], size: [5.2, 0.04, 5.2], color: '#0b0b10' }] });
roomPrefab('r_crypt', 'combat', '墓室', { pillars: [[-4, -3, 1.2, 3], [4, -3, 1.2, 3], [0, 4, 4, 1.2]], spawns: [[-8, -7], [8, -7], [0, -2], [-8, 3], [8, 3]] });
roomPrefab('r_court', 'combat', '庭院', { pillars: [[-8, -8], [8, -8], [-8, 6], [8, 6]], spawns: [[-3, -6], [3, -6], [-6, 0], [6, 0]], props: [{ name: 'Fountain', pos: [0, 0.4, -1], size: [3, 0.8, 3], color: '#5a7d9a', shape: 'cylinder', solid: true }] });
roomPrefab('r_shrine', 'reward', '祝福神龛', { props: [{ name: 'Shrine', pos: [0, 0.8, -3], size: [1.6, 1.6, 1.6], color: '#7cc7ff', shape: 'sphere', solid: true }] });
roomPrefab('r_shop', 'shop', '冥河商人', { props: [{ name: 'Merchant', pos: [0, 1, -4], size: [1, 2, 1], color: '#ffd166', shape: 'capsule', solid: true }, { name: 'Counter', pos: [0, 0.5, -2.5], size: [5, 1, 0.8], color: '#6b4f2a', solid: true }] });
roomPrefab('r_throne', 'boss', '守墓者王座', { pillars: [[-7, -6], [7, -6], [-7, 5], [7, 5]], spawns: [[0, -5], [-6, 0], [6, 0]], props: [{ name: 'Throne', pos: [-7, 1.25, -9], size: [3, 2.5, 1.5], color: '#6a040f', solid: true }] });

// ---------------- 场景 ----------------
const scene = (sid, settings, entities) => ({ format: 'aige.scene/1', id: sid, settings, entities });
const ent = (name, comps, o = {}) => ({ id: id('e'), name, parent: null, ...(o.tags ? { tags: o.tags } : {}), ...(o.folder ? { folder: o.folder } : {}), components: comps });
const env = (size, ground = '#3a3f37') => [
  ent('Ground', { Transform: T([0, -0.1, 0]), Primitive: box([size, 0.2, size], ground, { castShadow: false }), RigidBody: { type: 'fixed', mass: 0, linearDamping: 0, angularDamping: 0.05, gravityScale: 1, lockRotation: false }, Collider: { shape: 'auto', size: [1, 1, 1], offset: [0, 0, 0], friction: 0.8, restitution: 0, sensor: false } }, { tags: ['static'] }),
  ent('Sun', { Transform: T([0, 20, 0], [50, 30, 20]), Light: { type: 'directional', color: '#fff1dc', intensity: 2.6, range: 0, angle: 45, castShadow: true } }),
  ent('SkyLight', { Transform: T([0, 8, 0]), SkyLight: { mode: 'colors', up: '#9fb3d9', down: '#3b3532', east: '#9aa59a', west: '#8f8a9e', south: '#b09a8a', north: '#8a8fb0', texture: null, intensity: 1, background: false, backgroundBlur: 0 } }),
  ent('GameCamera', { Transform: T([0, 14, 12], [-55, 0, 0]), Camera: { fov: 50, near: 0.1, far: 600, main: true }, CameraFollow: { target: 'Player', mode: 'topdown', distance: 20, pitch: 55, yaw: 0, height: 1, lookAhead: 2, smoothing: 8, mouseOrbit: false, collide: false, fadeOccluders: true, fadeOpacity: 0.25 } }),
];
// Hub
const hub = [
  ...env(36, '#3b3a46'),
  ent('PlayerStart', { Transform: T([0, 0.9, 6]), PlayerStart: { character: 'hero' }, SpawnPoint: { name: 'hub' } }),
  ent('DungeonGate', { Transform: T([0, 0.1, -10]), Primitive: box([3, 0.2, 3], '#ff4d6d', { castShadow: false }), RunGate: { biome: 'crypt', scene: 'scenes/dungeon.scene.json', returnSpawn: '', radius: 1.8, label: '进入墓窟' }, Highlight: { enabled: true, color: '#ff4d6d', thickness: 2, pulse: 1 } }),
  ent('GateArch', { Transform: T([0, 2, -11.8]), Primitive: box([5, 4, 0.8], '#2b2233') }, { tags: ['solid'] }),
  ent('WildsPortal', { Transform: T([12, 0.1, 0]), Primitive: box([2.4, 0.2, 2.4], '#3ddc97', { castShadow: false }), Portal: { targetScene: 'scenes/wilds.scene.json', spawn: 'wild_start', radius: 1.4, triggerTag: 'player' } }),
  ...['mu_vitality', 'mu_might', 'mu_swift', 'mu_luck', 'mu_guard'].map((u, i) => ent('Shrine_' + u.slice(3), { Transform: T([-12, 0.75, -6 + i * 3.2]), Primitive: box([1, 1.5, 1], ['#3ddc97', '#ff4d6d', '#7cc7ff', '#ffd166', '#b8b8b8'][i], { shape: 'cylinder' }), MetaShrine: { upgrade: u, radius: 1.8 } }, { tags: ['solid'] })),
  ent('Hub_Wall_N', { Transform: T([-10, 1.5, -12]), Primitive: box([12, 3, 0.8], '#2b2233') }, { tags: ['solid'] }),
  ent('Hub_Wall_N2', { Transform: T([10, 1.5, -12]), Primitive: box([12, 3, 0.8], '#2b2233') }, { tags: ['solid'] }),
];
write('scenes/hub.scene.json', scene(id('s'), { camera: 'topdown', background: '#15131c' }, hub));
// 地牢：8 个房间实例沿 X 摆开，间隔 40m
const dungeon = [...env(10, '#15131c'), ent('PlayerStart', { Transform: T([0, 0.9, 10]), PlayerStart: { character: 'hero' } })];
dungeon[0].components.Primitive.size = [8, 0.2, 8];
rooms.forEach(([rid, , name], i) => dungeon.push({ id: id('e'), name: 'Room_' + rid.slice(2), parent: null, prefab: prefabIds[rid], folder: '房间', components: { Transform: T([i * 40, 0, 0]) } }));
dungeon.find((e) => e.name === 'Sun').components.Light.castShadow = true;
write('scenes/dungeon.scene.json', scene(id('s'), { camera: 'topdown', background: '#0d0b12' }, dungeon));
// 野外：256m × 256m，两个地牢入口，刷怪区、地点、路径
const W2 = [...env(256, '#3f5a3a')];
W2.push(ent('WildStart', { Transform: T([0, 0.9, 100]), SpawnPoint: { name: 'wild_start' }, PlayerStart: { character: 'hero' } }));
W2.push(ent('HubPortal', { Transform: T([0, 0.1, 110]), Primitive: box([2.4, 0.2, 2.4], '#c77dff', { castShadow: false }), Portal: { targetScene: 'scenes/hub.scene.json', spawn: 'hub', radius: 1.4, triggerTag: 'player' } }));
const gates = [['A', [-80, 0, -60]], ['B', [90, 0, -40]]];
for (const [g, p] of gates) {
  W2.push(ent('CryptEntrance_' + g, { Transform: T([p[0], 0.1, p[2]]), Primitive: box([3, 0.2, 3], '#ff4d6d', { castShadow: false }), RunGate: { biome: 'crypt', scene: 'scenes/dungeon.scene.json', returnSpawn: 'gate_' + g + '_exit', radius: 1.8, label: '墓窟入口 ' + g }, Highlight: { enabled: true, color: '#ff4d6d', thickness: 2, pulse: 1 } }));
  W2.push(ent('CryptArch_' + g, { Transform: T([p[0], 2, p[2] - 2]), Primitive: box([5, 4, 0.8], '#2b2233') }, { tags: ['solid'] }));
  W2.push(ent('Gate' + g + 'Exit', { Transform: T([p[0], 0.9, p[2] + 5]), SpawnPoint: { name: 'gate_' + g + '_exit' } }));
}
const areas = [['Area_Ruins', [-40, 0, 20], 'wild_pack'], ['Area_Bridge', [40, 0, 30], 'wild_pack'], ['Area_Barrow', [-60, 0, -20], 'wild_elite'], ['Area_Grove', [60, 0, -10], 'wild_elite']];
for (const [n, p, enc] of areas) W2.push(ent(n, { Transform: T(p), SpawnArea: { encounter: enc, size: [14, 2, 14], activateDistance: 20, despawnDistance: 45, respawn: false }, RegionVolume: { shape: 'box', size: [14, 4, 14], points: [], kind: 'spawn', label: n, filterTag: 'player', color: '#ff7a59' } }, { folder: '刷怪区' }));
for (const [n, p, s] of [['Loc_Ruins', [-40, 0, 20], 30], ['Loc_Barrow', [-70, 0, -45], 40], ['Loc_Grove', [70, 0, -25], 40]]) W2.push(ent(n, { Transform: T(p), RegionVolume: { shape: 'box', size: [s, 6, s], points: [], kind: 'location', label: n.slice(4), filterTag: 'player', color: '#7cc7ff' } }, { folder: '地点' }));
W2.push(ent('Road', { Transform: T(), Spline: { points: [[0, 0.05, 100], [0, 0.05, 60], [-40, 0.05, 20], [-80, 0.05, -55]], closed: false, tension: 0.5, width: 4, color: '#a68a64' } }, { folder: '路径' }));
W2.push(ent('Road_B', { Transform: T(), Spline: { points: [[0, 0.05, 60], [40, 0.05, 30], [90, 0.05, -35]], closed: false, tension: 0.5, width: 4, color: '#a68a64' } }, { folder: '路径' }));
// 白盒树和石头（确定性的伪随机摆放，避开路和入口）
let r = 12345; const rnd = () => { r = (r * 1103515245 + 12345) & 0x7fffffff; return r / 0x7fffffff; };
for (let i = 0; i < 90; i++) {
  const x = Math.round((rnd() * 240 - 120) * 10) / 10, z = Math.round((rnd() * 240 - 120) * 10) / 10;
  if (Math.abs(x) < 8 || Math.hypot(x + 80, z + 60) < 12 || Math.hypot(x - 90, z + 40) < 12 || Math.hypot(x + 40, z - 20) < 10 || Math.hypot(x - 40, z - 30) < 10) continue;
  const tree = rnd() < 0.7;
  W2.push(ent(tree ? 'Tree_' + i : 'Rock_' + i, { Transform: T([x, tree ? 2 : 0.6, z], [0, Math.round(rnd() * 360), 0]), Primitive: tree ? box([1.2, 4, 1.2], '#2d6a4f', { shape: 'cone' }) : box([1.6, 1.2, 1.4], '#6c757d') }, { tags: ['solid'], folder: '植被' }));
}
W2.find((e) => e.name === 'GameCamera').components.Camera.far = 800;
write('scenes/wilds.scene.json', scene(id('s'), { camera: 'topdown', background: '#9fb3d9' }, W2));

// ---------------- 项目脚本示例 ----------------
write('scripts/game.ts', [
  "// 项目自己的脚本：玩法来自 project.json 引用的模块（@aige/mod-*），这里放这个游戏特有的小逻辑。",
  "// 例子：HUD（玩家血条、本局金币、局外货币）。可以直接改这个文件，保存后运行中的游戏会热重载。",
  "import { defineSystem, tables } from '@aige/sdk';",
  "import * as sdk from '@aige/sdk';",
  "",
  "defineSystem({",
  "  name: 'Game.Hud',",
  "  phase: 'post-logic',",
  "  update({ world }) {",
  "    const ui = (sdk as unknown as { ui?: { bar(id: string, o: object): void; text(id: string, t: string, o?: object): void } }).ui;",
  "    const p = world.findAll({ tag: 'player' })[0];",
  "    if (!ui || !p) return;",
  "    const h = p.get<{ current: number; max: number }>('Health');",
  "    if (h) ui.bar('hp', { value: h.current, max: h.max, color: '#3ddc97', label: Math.ceil(h.current) + ' / ' + h.max, x: 2, y: 94, width: 220 });",
  "    const run = p.get<{ active: boolean; gold: number; depth: number }>('RunState');",
  "    const meta = p.get<{ currency: number }>('MetaProgress');",
  "    const hero = tables.get<{ name: string }>('characters', p.get<{ character: string }>('PlayerCharacter')?.character ?? '');",
  "    ui.text('info', (hero?.name ?? '') + (run?.active ? '  深度 ' + (run.depth + 1) + '  金币 ' + run.gold : '  Hub') + '  魂晶 ' + (meta?.currency ?? 0), { x: 2, y: 3, size: 16, color: '#e6e6e6' });",
  "  },",
  "});",
  "",
].join('\n'));
write('scripts/editor/README.md', '项目自己的编辑器扩展放这里（*.ts，import 自 @aige/editor-sdk），编辑器会热加载。见 docs/05 第 8 节。\n');
write('README.md', [
  '# 类哈迪斯肉鸽模板（roguelike-hades）', '',
  '俯视角动作肉鸽：Hub 整备 → 地牢房间链（或从野外区域的入口进入）→ 战斗清房 → 三选一奖励 → Boss → 带着局外成长回到 Hub。', '',
  '| 内容 | 位置 |', '|---|---|',
  '| 玩法模块 | project.json 的 modules（引擎自带的 @aige/mod-*，源码在引擎的 modules/ 目录） |',
  '| 场景 | scenes/hub（Hub）、scenes/dungeon（8 个房间实例）、scenes/wilds（256m 野外，2 个地牢入口） |',
  '| 房间预制体 | prefabs/rooms/*.prefab.json（战斗 5、奖励 1、商店 1、Boss 1） |',
  '| 配表 | tables/：characters、abilities、status_effects、enemies、encounters、rooms、biomes、rewards、meta_upgrades |',
  '| 操作 | WASD 移动；左键 / J 攻击；右键 / K 特殊；Q 施法；Space 冲刺；E 交互；1 / 2 / 3 选奖励 |', '',
  '改数值直接改 tables/（或用 table_write），运行中立即生效；加敌人、技能就是在表里加一行。', '',
].join('\n'));
console.log('已生成 ' + OUT);