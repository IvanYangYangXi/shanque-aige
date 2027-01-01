import type { translator } from '../i18n';

// Workers, imported data and the physics engine use the original diagnostic strings.
export function labError(raw: string, tx: ReturnType<typeof translator>): string {
  const message = raw.replace(/^Error: /, '');
  const range = /^(\w+) 超出允许范围 (.+)～(.+)$/.exec(message);
  if (range) return range[1] + ' ' + tx('超出允许范围') + ' ' + range[2] + '–' + range[3];
  if (message.startsWith('参数格式错误 ')) return tx('参数格式错误') + message.slice('参数格式错误'.length);
  return tx.label(message);
}
