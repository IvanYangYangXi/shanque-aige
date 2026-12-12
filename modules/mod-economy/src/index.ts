// mod-economy：资源、收入、花费、奖励（docs/09 第 11 节）。
// 钱包 Wallet 放在场景里的一个实体上（一般是 Game），整局只有一个；没有钱包时所有花费都失败、收入被忽略。
// API（都是纯逻辑，可以在系统、Bot 里调用）：
//   walletOf(world)、balance(world)、canAfford(world, cost)、spend(world, cost, reason)、earn(world, amount, reason)
// 收入来源：
//   1. 事件 reward.gold { amount }（mod-encounter 的敌人掉落），乘 Wallet.rewardScale 后入账，原因 bounty；
//   2. 事件 economy.earn { amount, reason }（任意模块或项目脚本发出）；
//   3. 被动收入 Wallet.income（每秒，按 incomeInterval 秒结算一次，0 = 关闭）。
// 事件：economy.earned { amount, reason, gold }、economy.spent { amount, reason, gold }。
// 指标：economy.earned / economy.spent（by 原因）、economy.gold（当前值）。
import { defineComponent, defineSystem, events, metrics, t, type Entity, type World } from '@aige/sdk';

export const Wallet = defineComponent('Wallet', {
  gold: t.number(100, { label: '金币', min: 0 }),
  income: t.number(0, { label: '被动收入（每秒）', min: 0 }),
  incomeInterval: t.number(1, { label: '收入结算间隔（秒）', min: 0.1 }),
  rewardScale: t.number(1, { label: '击杀奖励倍率', min: 0, step: 0.05, description: 'reward.gold 事件的金币乘这个倍率' }),
  earned: t.number(0, { label: '累计收入（只读）' }),
  spent: t.number(0, { label: '累计花费（只读）' }),
}, { label: '钱包', category: '经济', description: '整局的资源（金币）。花费和收入统一走 mod-economy 的 spend / earn，奖励来自 reward.gold 和 economy.earn 事件。' });

type WalletData = { gold: number; income: number; incomeInterval: number; rewardScale: number; earned: number; spent: number; acc?: number };

/** 场景里的钱包实体（第一个带 Wallet 的实体） */
export function walletOf(world: World): Entity | undefined {
  return world.query([Wallet])[0];
}

const dataOf = (world: World): WalletData | undefined => walletOf(world)?.get<WalletData>('Wallet');

export function balance(world: World): number {
  return dataOf(world)?.gold ?? 0;
}

export function canAfford(world: World, cost: number): boolean {
  const d = dataOf(world);
  return !!d && d.gold >= cost;
}

/** 花费：余额不足（或没有钱包）时返回 false，不扣钱 */
export function spend(world: World, cost: number, reason = 'other'): boolean {
  const d = dataOf(world);
  if (!d || cost < 0 || d.gold < cost) return false;
  d.gold -= cost;
  d.spent += cost;
  events.emit('economy.spent', { amount: cost, reason, gold: d.gold });
  metrics.sum('economy.spent', cost, reason);
  return true;
}

/** 收入：返回实际入账的金额 */
export function earn(world: World, amount: number, reason = 'other'): number {
  const d = dataOf(world);
  if (!d || !(amount > 0)) return 0;
  const a = Math.round(amount * 100) / 100;
  d.gold += a;
  d.earned += a;
  events.emit('economy.earned', { amount: a, reason, gold: d.gold });
  metrics.sum('economy.earned', a, reason);
  return a;
}

defineSystem({
  name: 'Economy.Run',
  phase: 'logic',
  update({ world, dt }) {
    const drops = events.read<{ amount: number }>('reward.gold');
    const asks = events.read<{ amount: number; reason?: string }>('economy.earn');
    const d = dataOf(world);
    if (!d) return;
    for (const g of drops) earn(world, g.amount * d.rewardScale, 'bounty');
    for (const a of asks) earn(world, a.amount, a.reason ?? 'other');
    if (d.income > 0) {
      d.acc = (d.acc ?? 0) + dt;
      if (d.acc >= d.incomeInterval) { d.acc -= d.incomeInterval; earn(world, d.income * d.incomeInterval, 'income'); }
    }
    metrics.set('economy.gold', d.gold);
  },
});
