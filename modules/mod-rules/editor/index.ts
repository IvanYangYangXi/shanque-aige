import { renderRules } from './panel';
import { registerCommand, registerPanel } from '@aige/editor-sdk';
import { previewRules, type RuleBook } from '../src/index';

registerCommand({
  id: 'rules.preview',
  label: '预演玩法规则',
  description: '只读。传 book 与 events，最多 64 次输入。例如 {"book":{"states":["idle","done"],"initial":"idle","rules":[{"from":"idle","on":"go","to":"done"}]},"events":["go"]}。steps[].trace 中 rule 为命中的规则下标，null 表示未命中，blocked 列出条件不满足的规则。',
  run(_ctx, args) {
    return previewRules(args?.book as RuleBook, args?.events as string[]);
  },
});

registerPanel({ id: 'rules.flow', title: '规则图', render: renderRules });
