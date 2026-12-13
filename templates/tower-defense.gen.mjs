// 生成 templates/tower-defense（塔防模板，docs/09 第 11 节）的场景、配表、脚本。改内容时改这里再运行：
//   node templates/tower-defense.gen.mjs
// 生成的文件可以直接手改；这个脚本只是方便批量调整白盒布局和数值。
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'tower-defense');
const ENC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
let seq = 0;
const id = (k) => { let n = ++seq, s = ''; for (let i = 0; i < 26; i++) { s = ENC[n % 32] + s; n = Math.floor(n / 32); } return k + '_' + s; };
const write = (rel, data) => { const f = path.join(OUT, rel); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n'); };
const T = (pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1]) => ({ pos, rot, scale });
const box = (size, color, extra = {}) => ({ shape: 'box', size, color, roughness: 0.9, metallic: 0, castShadow: true, material: null, ...extra });

// ---------------- 项目 ----------------
// scripts/ 下的 game.ts、bot.ts 是手写的（不由这个脚本生成）
for (const d of ['scenes', 'tables']) if (existsSync(path.join(OUT, d))) rmSync(path.join(OUT, d), { recursive: true });
const MODULES = ['mod-combat', 'mod-status', 'mod-character', 'mod-ability', 'mod-ai', 'mod-encounter', 'mod-bot', 'mod-economy', 'mod-build', 'mod-turret'];
write('project.json', {
  format: 'aige.project/1', name: 'tower-defense', displayName: '塔防',
  engine: { version: '^0.1.0' }, template: { id: 'tower-defense', version: '0.1.0' },
  startScene: 'scenes/main.scene.json',
  modules: Object.fromEntries(MODULES.map((m) => ['@aige/' + m, '0.1.0'])),
  units: { meter: 1, up: '+Y', forward: '-Z' },
  orientation: 'landscape',
});
write('tsconfig.json', { extends: './.aige/tsconfig.base.json' });
write('gitignore.txt', '.aige/\n');
write('settings/physics.json', { format: 'aige.settings.physics/1', gravity: [0, -9.81, 0] });
write('settings/rendering.json', { format: 'aige.settings.rendering/1', tier: 'auto', toneMapping: 'aces', exposure: 1 });
write('settings/input.json', {
  format: 'aige.input/1',
  actions: {
    move: { type: 'axis2', keys: [{ up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD' }, { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' }] },
    build1: { type: 'button', keys: ['Digit1'] },
    build2: { type: 'button', keys: ['Digit2'] },
    build3: { type: 'button', keys: ['Digit3'] },
    build4: { type: 'button', keys: ['Digit4'] },
    upgrade: { type: 'button', keys: ['KeyU', 'KeyE'] },
    sell: { type: 'button', keys: ['KeyX'] },
    nextWave: { type: 'button', keys: ['KeyN', 'Space'] },
    // 鼠标左键点地面：空格建造选中的塔、塔上升级（mod-build 的 Builder.pointer）
    place: { type: 'button', keys: ['Mouse0'] },
  },
  // 手机：点地面就是 place（建造 / 升级），建造栏直接点；摇杆移动光标，右下是出怪、升级、出售
  touch: {"enabled":"auto","hand":"right","autoHide":true,"opacity":0.55,"controls":[{"type":"stick","action":"move"},{"type":"button","action":"nextWave","label":"出怪"},{"type":"button","action":"upgrade","label":"升级"},{"type":"button","action":"sell","label":"出售"}]},
});
write('design/workflow.json', { format: 'aige.workflow/1', stage: 'core', stages: { concept: { status: 'done' }, core: { status: 'active' } } });

// ---------------- 地图（放置网格） ----------------
const COLS = 20, ROWS = 12, CELL = 2;
const grid = Array.from({ length: ROWS }, () => Array(COLS).fill('.'));
// 路径拐点（列, 行）：S 在左边，G 在右边
const WAY = [[0, 2], [5, 2], [5, 8], [10, 8], [10, 3], [15, 3], [15, 9], [19, 9]];
const segs = [];
for (let i = 1; i < WAY.length; i++) {
  const [c0, r0] = WAY[i - 1], [c1, r1] = WAY[i];
  for (let c = Math.min(c0, c1); c <= Math.max(c0, c1); c++) for (let r = Math.min(r0, r1); r <= Math.max(r0, r1); r++) grid[r][c] = '#';
  segs.push([[c0, r0], [c1, r1]]);
}
grid[2][0] = 'S';
grid[9][19] = 'G';
const BLOCKS = [[2, 6], [3, 6], [2, 7], [8, 1], [12, 10], [13, 10], [17, 5], [18, 5]];
for (const [c, r] of BLOCKS) grid[r][c] = 'x';
const LAYOUT = grid.map((r) => r.join('')).join('/');
const center = (c, r) => [-(COLS * CELL) / 2 + (c + 0.5) * CELL, -(ROWS * CELL) / 2 + (r + 0.5) * CELL];

// ---------------- 配表 ----------------
const schema = (title, properties, required) => ({ format: 'aige.table-schema/1', title, properties: { id: { type: 'string' }, ...properties }, required });
const S = (type, o = {}) => ({ type, ...o });
const tables = {};
tables.turrets = [schema('炮塔', {
  name: S('string', { title: '名字' }), text: S('string'), cost: S('integer', { minimum: 0, title: '建造价格' }),
  damage: S('number', { minimum: 0 }), range: S('number', { minimum: 0.5, title: '射程（米）' }), fireRate: S('number', { minimum: 0.05, title: '射速（发/秒）' }),
  mode: S('enum', { enum: ['projectile', 'hitscan'], title: '弹道 / 即时命中' }), projectileSpeed: S('number', { minimum: 1 }),
  splash: S('number', { minimum: 0, title: '溅射半径' }), pierce: S('integer', { minimum: 0, title: '穿透个数' }),
  status: S('rowRef', { table: 'status_effects', nullable: true, title: '命中附加状态' }),
  strategy: S('enum', { enum: ['nearest', 'first', 'strongest', 'weakest'], title: '默认索敌' }),
  color: S('color'), projectileColor: S('color'), shape: S('enum', { enum: ['box', 'cylinder', 'cone', 'sphere', 'capsule'] }), size: S('vec3', { title: '白盒尺寸' }),
}, ['name', 'cost', 'damage', 'range', 'fireRate']), [
  { id: 'arrow', name: '箭塔', text: '单体，射速快，优先打最前面的敌人', cost: 50, damage: 8, range: 6, fireRate: 1.6, mode: 'projectile', projectileSpeed: 24, splash: 0, pierce: 0, status: null, strategy: 'first', color: '#8ecae6', projectileColor: '#caf0f8', shape: 'cylinder', size: [1.2, 2.2, 1.2] },
  { id: 'cannon', name: '炮塔', text: '范围伤害（溅射），射速慢', cost: 90, damage: 14, range: 5.5, fireRate: 0.6, mode: 'hitscan', projectileSpeed: 18, splash: 1.8, pierce: 0, status: null, strategy: 'first', color: '#e76f51', projectileColor: '#ffb703', shape: 'box', size: [1.5, 1.6, 1.5] },
  { id: 'frost', name: '冰塔', text: '减速：命中后移速 -45%，伤害低', cost: 70, damage: 3, range: 5, fireRate: 1.2, mode: 'hitscan', projectileSpeed: 18, splash: 0, pierce: 0, status: 'slow', strategy: 'first', color: '#4cc9f0', projectileColor: '#90e0ef', shape: 'cone', size: [1.3, 2.4, 1.3] },
  { id: 'ballista', name: '弩车', text: '穿透：弩箭穿过一条线上的 3 个敌人，射程远，优先打生命最高的', cost: 110, damage: 22, range: 8, fireRate: 0.5, mode: 'projectile', projectileSpeed: 28, splash: 0, pierce: 3, status: null, strategy: 'strongest', color: '#b08968', projectileColor: '#ddb892', shape: 'box', size: [1.7, 1.2, 1.1] },
]];
const up = (turret, level, cost, o) => ({ id: turret + '_' + level, turret, level, cost, ...o });
tables.upgrades = [schema('升级', {
  turret: S('rowRef', { table: 'turrets' }), level: S('integer', { minimum: 2 }), cost: S('integer', { minimum: 0 }), text: S('string'),
  damage: S('number', { minimum: 0 }), range: S('number', { minimum: 0.5 }), fireRate: S('number', { minimum: 0.05 }), splash: S('number', { minimum: 0 }),
  pierce: S('integer', { minimum: 0 }), status: S('rowRef', { table: 'status_effects', nullable: true }), projectileSpeed: S('number', { minimum: 1 }), color: S('color'),
}, ['turret', 'level', 'cost']), [
  up('arrow', 2, 40, { text: '伤害 +50%', damage: 12, fireRate: 1.8, color: '#a9d6e5' }),
  up('arrow', 3, 70, { text: '伤害翻倍、射程 +1', damage: 18, range: 7, fireRate: 2, color: '#caf0f8' }),
  up('cannon', 2, 70, { text: '伤害 +60%、溅射 +0.4', damage: 22, splash: 2.2, color: '#f4a261' }),
  up('cannon', 3, 110, { text: '燃烧弹：命中附加灼烧', damage: 30, splash: 2.5, status: 'burn', color: '#ffb703' }),
  up('frost', 2, 50, { text: '射程 +1、射速 +30%', range: 6, fireRate: 1.6, damage: 4, color: '#90e0ef' }),
  up('frost', 3, 90, { text: '深度冻结：移速 -65%', status: 'freeze', damage: 6, color: '#caf0f8' }),
  up('ballista', 2, 80, { text: '伤害 +50%、穿透 +1', damage: 34, pierce: 4, color: '#c8a97e' }),
  up('ballista', 3, 130, { text: '射程 +2、射速 +40%', damage: 46, range: 10, fireRate: 0.7, color: '#e6ccb2' }),
]];
tables.status_effects = [schema('状态', {
  name: S('string'), text: S('string'), duration: S('number', { minimum: 0, title: '持续（秒，0 = 永久）' }), maxStacks: S('integer', { minimum: 1 }),
  stackRule: S('enum', { enum: ['refresh', 'add', 'independent'] }), tags: S('array', { items: S('string') }), excludeTags: S('array', { items: S('string') }),
  modifiers: S('object', { properties: { damageMul: S('number'), damageTakenMul: S('number'), speedMul: S('number'), critChance: S('number'), critMult: S('number'), attackSpeedMul: S('number'), maxHpBonus: S('number') } }),
  tickDamage: S('number', { minimum: 0 }), color: S('color'),
}, ['name', 'duration']), [
  { id: 'slow', name: '减速', text: '移速 -45%', duration: 1.5, maxStacks: 1, stackRule: 'refresh', tags: ['debuff', 'ice'], excludeTags: [], modifiers: { speedMul: -0.45 }, color: '#4cc9f0' },
  { id: 'freeze', name: '冻结', text: '移速 -65%', duration: 1.5, maxStacks: 1, stackRule: 'refresh', tags: ['debuff', 'ice'], excludeTags: ['ice'], modifiers: { speedMul: -0.65 }, color: '#caf0f8' },
  { id: 'burn', name: '灼烧', text: '每秒 6 点火焰伤害，可叠 3 层', duration: 3, maxStacks: 3, stackRule: 'add', tags: ['debuff', 'fire'], excludeTags: [], tickDamage: 6, color: '#ff7a59' },
]];
tables.enemies = [schema('敌人', {
  name: S('string'), model: S('assetRef', { assetType: 'model', nullable: true }), color: S('color'), size: S('vec3', { title: '白盒尺寸' }),
  hp: S('number', { minimum: 1 }), armor: S('number', { minimum: 0, maximum: 0.9 }), speed: S('number', { minimum: 0 }),
  behavior: S('enum', { enum: ['melee', 'ranged', 'charger', 'summoner', 'elite', 'boss'], title: 'AI 行为（mod-ai）' }),
  attack: S('string', { nullable: true }), special: S('string', { nullable: true }), cast: S('string', { nullable: true }),
  perception: S('number', { minimum: 0 }), attackRange: S('number', { minimum: 0 }), preferredDistance: S('number', { minimum: 0 }),
  gold: S('integer', { minimum: 0, title: '击杀奖励' }), boss: S('boolean'), leak: S('integer', { minimum: 0, title: '漏怪扣的生命' }), text: S('string'),
}, ['name', 'hp', 'speed']), [
  { id: 'grunt', name: '步兵', text: '普通', color: '#9a8c98', size: [0.9, 1.6, 0.9], hp: 65, armor: 0, speed: 2.6, behavior: 'melee', attack: null, special: null, cast: null, perception: 2, attackRange: 1.5, preferredDistance: 0, gold: 5, boss: false, leak: 1 },
  { id: 'runner', name: '疾行者', text: '血少、很快', color: '#e9c46a', size: [0.7, 1.4, 0.7], hp: 44, armor: 0, speed: 4.4, behavior: 'melee', attack: null, special: null, cast: null, perception: 2, attackRange: 1.5, preferredDistance: 0, gold: 5, boss: false, leak: 1 },
  { id: 'brute', name: '重甲兵', text: '抗性 35%', color: '#6c757d', size: [1.3, 1.9, 1.3], hp: 200, armor: 0.35, speed: 2, behavior: 'melee', attack: null, special: null, cast: null, perception: 2, attackRange: 1.5, preferredDistance: 0, gold: 12, boss: false, leak: 2 },
  { id: 'swarm', name: '虫群', text: '成群出现，血很少', color: '#80b918', size: [0.6, 0.8, 0.6], hp: 24, armor: 0, speed: 3.4, behavior: 'melee', attack: null, special: null, cast: null, perception: 2, attackRange: 1.5, preferredDistance: 0, gold: 2, boss: false, leak: 1 },
  { id: 'knight', name: '骑士', text: '血厚、有抗性', color: '#457b9d', size: [1.2, 2.1, 1.2], hp: 800, armor: 0.2, speed: 2.4, behavior: 'elite', attack: null, special: null, cast: null, perception: 2, attackRange: 1.5, preferredDistance: 0, gold: 20, boss: false, leak: 3 },
  { id: 'colossus', name: '巨像', text: 'Boss：最后一波', color: '#d00000', size: [2.2, 3.2, 2.2], hp: 12000, armor: 0.3, speed: 1.5, behavior: 'boss', attack: null, special: null, cast: null, perception: 3, attackRange: 2, preferredDistance: 0, gold: 150, boss: true, leak: 10 },
]];
const g = (enemy, count, interval = 1, delay = 0) => ({ enemy, count, interval, delay });
tables.waves = [schema('波次', {
  name: S('string'), groups: S('array', { minItems: 1, items: S('object', { properties: { enemy: S('rowRef', { table: 'enemies' }), count: S('integer', { minimum: 1 }), interval: S('number', { minimum: 0, title: '间隔（秒）' }), delay: S('number', { minimum: 0, title: '这一组开始的时间（秒）' }) }, required: ['enemy', 'count'] }) }),
  bonus: S('integer', { minimum: 0, title: '清完这波的奖励' }), prep: S('number', { minimum: 0, title: '这波之前的准备时间（秒，空 = economy.wavePrep）' }),
}, ['groups']), [
  // 第 1 波给新手：只建 2 座塔（箭塔 + 冰塔）也能守住（tools/td-balance.mjs 的 newbie Bot：0 漏怪）
  { id: 'w01', name: '第 1 波', groups: [g('grunt', 6, 4)], bonus: 20 },
  { id: 'w02', name: '第 2 波', groups: [g('grunt', 10, 1), g('runner', 4, 0.8, 5)], bonus: 25 },
  { id: 'w03', name: '第 3 波', groups: [g('swarm', 16, 0.4), g('grunt', 6, 1, 3)], bonus: 30 },
  { id: 'w04', name: '第 4 波', groups: [g('brute', 4, 2), g('grunt', 8, 1, 1)], bonus: 35 },
  { id: 'w05', name: '第 5 波', groups: [g('runner', 12, 0.6), g('brute', 3, 2, 4)], bonus: 40 },
  { id: 'w06', name: '第 6 波', groups: [g('knight', 2, 3), g('grunt', 12, 0.8, 1), g('swarm', 12, 0.4, 6)], bonus: 45 },
  { id: 'w07', name: '第 7 波', groups: [g('brute', 6, 1.5), g('runner', 10, 0.6, 3)], bonus: 50 },
  { id: 'w08', name: '第 8 波', groups: [g('knight', 4, 2.5), g('swarm', 20, 0.3, 2)], bonus: 55 },
  { id: 'w09', name: '第 9 波', groups: [g('knight', 5, 2), g('brute', 6, 1.5, 2), g('runner', 12, 0.5, 6)], bonus: 60 },
  { id: 'w10', name: '第 10 波（Boss）', groups: [g('colossus', 1, 1), g('knight', 3, 3, 4), g('grunt', 10, 0.8, 8)], bonus: 0 },
]];
tables.economy = [schema('经济', {
  startGold: S('integer', { minimum: 0, title: '初始金币' }), lives: S('integer', { minimum: 1, title: '生命' }), sellRefund: S('number', { minimum: 0, maximum: 1, title: '出售退款比例' }),
  firstPrep: S('number', { minimum: 0, title: '第一波之前的准备时间（秒）' }), wavePrep: S('number', { minimum: 0, title: '波次之间的准备时间（秒）' }),
  earlyBonus: S('integer', { minimum: 0, title: '提前开波奖励（每剩 1 秒）' }), income: S('number', { minimum: 0, title: '被动收入（每秒）' }), bountyScale: S('number', { minimum: 0, title: '击杀奖励倍率' }),
}, ['startGold', 'lives']), [
  { id: 'default', startGold: 220, lives: 20, sellRefund: 0.7, firstPrep: 10, wavePrep: 8, earlyBonus: 1, income: 0, bountyScale: 1 },
]];
for (const [name, [sch, rows]] of Object.entries(tables)) {
  write('tables/' + name + '.schema.json', sch);
  write('tables/' + name + '.table.json', '[\n' + [...rows].sort((a, b) => (a.id < b.id ? -1 : 1)).map((r) => JSON.stringify(r)).join(',\n') + '\n]\n');
}

// ---------------- 场景 ----------------
const scene = (sid, settings, entities) => ({ format: 'aige.scene/1', id: sid, settings, entities });
const ent = (name, comps, o = {}) => ({ id: id('e'), name, parent: null, ...(o.tags ? { tags: o.tags } : {}), ...(o.folder ? { folder: o.folder } : {}), components: comps });
const W = COLS * CELL, H = ROWS * CELL;
const [sx, sz] = center(0, 2), [gx, gz] = center(19, 9);
const E = [
  ent('Ground', { Transform: T([0, -0.1, 0]), Primitive: box([W + 6, 0.2, H + 6], '#2d4a3e', { castShadow: false }) }, { tags: ['static'] }),
  ent('Sun', { Transform: T([0, 20, 0], [55, 35, 20]), Light: { type: 'directional', color: '#fff1dc', intensity: 2.6, range: 0, angle: 45, castShadow: true } }),
  ent('SkyLight', { Transform: T([0, 8, 0]), SkyLight: { mode: 'colors', up: '#9fb3d9', down: '#3b3532', east: '#9aa59a', west: '#8f8a9e', south: '#b09a8a', north: '#8a8fb0', texture: null, intensity: 1, background: false, backgroundBlur: 0 } }),
  ent('GameCamera', { Transform: T([0, 34, 25], [-54, 0, 0]), Camera: { fov: 50, near: 0.1, far: 400, main: true } }),
  ent('Map', { Transform: T([0, 0, 0]), BuildGrid: { cols: COLS, rows: ROWS, cellSize: CELL, layout: LAYOUT } }),
  ent('Game', { Transform: T([0, 0, 0]), Wallet: { gold: 220, income: 0, incomeInterval: 1, rewardScale: 1, earned: 0, spent: 0 }, TdGame: { economy: 'default', phase: 'setup', wave: 0, waves: 0, timer: 0, pending: 0, alive: 0, kills: 0, leaked: 0 } }),
  ent('Spawn', { Transform: T([sx, 0.15, sz]), Primitive: box([CELL * 0.9, 0.3, CELL * 0.9], '#ff4d6d', { castShadow: false }) }, { tags: ['spawn'] }),
  ent('Base', { Transform: T([gx, 1.2, gz]), Primitive: box([1.8, 2.4, 1.8], '#ffd166'), Health: { max: 20, current: 20, armor: 0, shield: 0, team: 'player', invuln: 0, dead: false, destroyOnDeath: false }, HudBar: { value: 20, max: 20, color: '#3ddc97', width: 90, offset: 3.4, label: '生命', hideWhenFull: false } }, { tags: ['base'] }),
  // 模块组件只写和默认值不同的字段：加载场景时按 Schema 补齐（docs/04 第 13.4 节）
  ent('Builder', { Transform: T([1, 0.3, 1]), Primitive: box([0.5, 0.7, 0.5], '#ffffff', { shape: 'cone', castShadow: false }), CharacterMotor: { speed: 14, dashSpeed: 0, dashTime: 0.1, dashCooldown: 1, dashInvuln: 0, dashCharges: 1, radius: 0.1, turnRate: 0, autoAim: 0 }, ControlIntent: { driver: 'input' }, Builder: { slots: 'arrow,cannon,frost,ballista', component: 'Turret' } }, { tags: ['player'] }),
];
// 路径（白盒）：每段一个扁盒子
for (const [[c0, r0], [c1, r1]] of segs) {
  const [x0, z0] = center(c0, r0), [x1, z1] = center(c1, r1);
  E.push(ent('Path_' + c0 + '_' + r0, { Transform: T([(x0 + x1) / 2, 0.02, (z0 + z1) / 2]), Primitive: box([Math.abs(x1 - x0) + CELL, 0.04, Math.abs(z1 - z0) + CELL], '#c9a66b', { castShadow: false }) }, { tags: ['static'], folder: '路径' }));
}
for (const [c, r] of BLOCKS) { const [x, z] = center(c, r); E.push(ent('Rock_' + c + '_' + r, { Transform: T([x, 0.6, z]), Primitive: box([CELL * 0.8, 1.2, CELL * 0.8], '#6c757d') }, { tags: ['static'], folder: '障碍' })); }
// 可建造区域的边框（四条细线）
for (const [n, p, s] of [['N', [0, 0.03, -H / 2], [W, 0.06, 0.1]], ['S', [0, 0.03, H / 2], [W, 0.06, 0.1]], ['W', [-W / 2, 0.03, 0], [0.1, 0.06, H]], ['E', [W / 2, 0.03, 0], [0.1, 0.06, H]]]) E.push(ent('Edge_' + n, { Transform: T(p), Primitive: box(s, '#95d5b2', { castShadow: false }) }, { tags: ['static'], folder: '边框' }));
write('scenes/main.scene.json', scene(id('s'), { camera: 'topdown', background: '#1b2a24' }, E));

// ---------------- 脚本 ----------------
write('scripts/editor/README.md', '项目自己的编辑器扩展放这里（*.ts，import 自 @aige/editor-sdk），编辑器会热加载。见 docs/05 第 8 节。\n');
write('tests/sim-regress.json', { cases: [{ name: 'td-bot', scene: 'scenes/main.scene.json', seed: 1, runs: 8, duration: 900, bot: { name: 'td' }, check: { 'outcomes.win.rate': { abs: 0.25 } } }] });
write('README.md', [
  '# 塔防模板（tower-defense）', '',
  '一张地图、4 种塔、6 种敌人（含 Boss）、10 波。敌人沿路径走向终点，漏过去扣生命；生命归零失败，打完 10 波胜利。', '',
  '| 内容 | 位置 |', '|---|---|',
  '| 玩法模块 | project.json 的 modules：新增 mod-build（放置网格、建造、网格寻路）、mod-economy（金币）、mod-turret（索敌、开火）；复用 mod-combat、mod-status、mod-character、mod-ai、mod-encounter、mod-bot |',
  '| 场景 | scenes/main：Map（BuildGrid，20×12 格，每格 2 米）、Game（钱包和波次状态）、Builder（建造光标）、Spawn、Base |',
  '| 配表 | tables/：turrets、upgrades、enemies、waves、economy、status_effects |',
  '| 脚本 | scripts/game.ts（开局、波次、漏怪、胜负、HUD）、scripts/bot.ts（塔防 Bot，sim_run 用 bot.name = "td"） |',
  '| 操作 | 鼠标：指着格子移动光标，左键在空格上建造选中的塔（点下方建造栏或按 1～4 选择）、在塔上升级；键盘：WASD 移动建造光标；1～4 建造（箭塔 / 炮塔 / 冰塔 / 弩车）；U 升级；X 出售；N 或空格 提前开始下一波 |', '',
  '改数值直接改 tables/（或用 table_write），运行中立即生效；加敌人就是在 enemies 表里加一行，再在 waves 里引用。', '',
  '编辑器里：选中 Map 能看到网格（绿 = 可建造、土黄 = 路径、灰 = 障碍）和敌人路线；工具栏“扩展 ▾ → 刷格子”点格子改类型；选中塔显示射程。', '',
].join('\n'));
console.log('tower-defense 生成完毕：' + OUT);