import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: { include: ['packages/*/test/**/*.test.ts', 'modules/*/test/**/*.test.ts'], testTimeout: 20000 },
  // 玩法模块（modules/）不是 pnpm 工作区的包：单测里按项目编译时的方式解析 @aige/sdk 和 @aige/mod-*
  resolve: {
    alias: [
      { find: /^@aige\/mod-([a-z]+)$/, replacement: path.join(root, 'modules/mod-$1/src/index.ts') },
      { find: /^@aige\/editor-sdk$/, replacement: path.join(root, 'packages/editor-sdk/src/index.ts') },
      { find: /^@aige\/sdk$/, replacement: path.join(root, 'packages/sdk/src/index.ts') },
      { find: /^@aige\/(runtime|sdk|sim)\/(logic|robotics|host|bot|strategies|drive)$/, replacement: path.join(root, 'packages/$1/src/$2.ts') },
      { find: /^@aige\/([a-z-]+)$/, replacement: path.join(root, 'packages/$1/src/index.ts') },
    ],
  },
});
