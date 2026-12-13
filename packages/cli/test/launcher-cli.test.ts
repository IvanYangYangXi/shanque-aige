import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseAigeUrl, protocolCommand } from '../src/launcher-cli';

describe('aige:// 链接', () => {
  it('解析 aige://open?project=', () => {
    expect(parseAigeUrl('aige://open?project=' + encodeURIComponent('C:\\游戏\\a b'))).toEqual({ action: 'open', project: 'C:\\游戏\\a b' });
    expect(parseAigeUrl('aige://open/?project=x')).toEqual({ action: 'open', project: 'x' });
    expect(parseAigeUrl('aige://delete?project=x')).toBeNull();
    expect(parseAigeUrl('http://open?project=x')).toBeNull();
    expect(parseAigeUrl('aige://open')).toBeNull();
    expect(parseAigeUrl('不是链接')).toBeNull();
  });
});

describe('aige protocol', () => {
  it('注册的命令：node + aige.mjs open --url "%1"', () => {
    const cli = path.resolve('C:/aige/packages/cli/dist/aige.mjs');
    expect(protocolCommand(cli, 'C:\\\\node\\\\node.exe')).toBe('"C:\\\\node\\\\node.exe" "' + cli + '" open --url "%1"');
  });
});
