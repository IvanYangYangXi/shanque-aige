import { createMachine, type RuleBook, type Rule } from '@aige/mod-rules';

export { createMachine, type RuleBook };

/** 返回普通规则数据，项目可在创建实例之前加入计分、选择和中断等规则。 */
export function turnRules(phases: string[], rounds: number): RuleBook {
  if (!Array.isArray(phases) || !phases.length || phases.length > 127 || phases.includes('done')) {
    throw new Error('phases 需要 1～127 个阶段，done 是保留的终态');
  }
  if (!Number.isSafeInteger(rounds) || rounds < 1) throw new Error('rounds 必须是正整数');
  const rules: Rule[] = phases.slice(1).map((to, i) => ({ from: phases[i]!, on: 'next', to }));
  const from = phases[phases.length - 1]!;
  if (rounds > 1) rules.push({
    from, on: 'next', to: phases[0]!, when: [{ key: 'round', max: rounds - 1 }],
    add: { round: 1 }, emit: ['round.end'],
  });
  rules.push({
    from, on: 'next', to: 'done', when: [{ key: 'round', min: rounds }],
    emit: ['round.end', 'turns.done'],
  });
  const book = { initial: phases[0]!, states: [...phases, 'done'], values: { round: 1 }, rules };
  createMachine(book); // 复用名称、重复状态及边界校验。
  return book;
}
