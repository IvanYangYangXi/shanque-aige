import { expect, it } from 'vitest';
import { createRegistry, setActiveSdk, type EditorContext } from '@aige/editor-sdk';

// 保留低推理模型按指引给出的参数，直接走注册后的编辑器命令。
it('工作坊：能量不足不扣费，补充后自动结算，重复激活不重复通知', async () => {
  const { sdk, registry } = createRegistry();
  setActiveSdk(sdk);
  try { await import('../editor/index'); } finally { setActiveSdk(null); }
  const plan = {
    id: 'rules.preview',
    args: {
      book: {
        states: ['idle', 'processing', 'done'], initial: 'idle', values: { energy: 1 },
        rules: [
          { from: 'idle', on: 'add_energy', to: 'idle', add: { energy: 1 } },
          { from: 'idle', on: 'activate', to: 'processing', when: [{ key: 'energy', min: 2 }], add: { energy: -2 }, queue: ['complete'] },
          { from: 'processing', on: 'complete', to: 'done', emit: ['ready'] },
        ],
      },
      events: ['activate', 'add_energy', 'activate', 'activate'],
    },
  };
  const out = await registry.commands.get(plan.id)!.run({} as EditorContext, plan.args);
  expect(out).toMatchObject({
    state: 'done', values: { energy: 0 },
    steps: [
      { values: { energy: 1 }, emitted: [] },
      { values: { energy: 2 }, emitted: [] },
      { values: { energy: 0 }, emitted: ['ready'] },
      { values: { energy: 0 }, emitted: [] },
    ],
  });
});
