import { defineComponent, defineSystem, events, t } from '@aige/sdk';
import { createMachine, type RuleBook } from './index';
export * from './index';
export * from './session';

export const RuleFlow = defineComponent('RuleFlow', {
  book: t.string('', { label: '规则定义' }),
  snapshot: t.string('', { label: '当前状态' }),
}, { label: '玩法规则', category: '流程' });

/** 只接受指向一个实体的输入。输出独立封装，避免与其他系统的事件重名。 */
defineSystem({
  name: 'Rules.Dispatch', phase: 'logic', query: [RuleFlow],
  update({ entities }) {
    for (const msg of events.read<{ id: string; event: string }>('rules.send')) {
      const owner = entities.find((e) => e.id === msg.id);
      if (!owner) continue;
      const data = owner.get(RuleFlow)!;
      if (!data.book) continue;
      const machine = createMachine(JSON.parse(data.book) as RuleBook, data.snapshot ? JSON.parse(data.snapshot) : undefined);
      const result = machine.send(msg.event);
      data.snapshot = JSON.stringify(machine.snapshot());
      for (const signal of result.emitted) events.emit('rules.output', { id: owner.id, signal, state: result.state });
    }
  },
});
