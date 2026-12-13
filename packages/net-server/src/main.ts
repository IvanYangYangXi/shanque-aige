// server.mjs 的入口（aige build web --multiplayer 输出到 build/web/server.mjs）：
// node server.mjs   端口读 PORT 环境变量（默认 8080），网页、WebSocket、HTTP 降级通道都在这一个端口上。
// 环境变量：PORT、HOST（默认 0.0.0.0）、AIGE_NET_NO_WS=1（关闭 WebSocket，测试降级通道）、AIGE_NET_RECONNECT（重连保留秒数）、AIGE_NET_EMPTY（空对局回收秒数）
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startNetServer } from './server';

const dir = process.env.AIGE_NET_DIR ? path.resolve(process.env.AIGE_NET_DIR) : path.dirname(fileURLToPath(import.meta.url));
const num = (k: string) => (process.env[k] !== undefined && process.env[k] !== '' && Number.isFinite(Number(process.env[k])) ? Number(process.env[k]) : undefined);
const overrides: Record<string, number> = {};
if (num('AIGE_NET_RECONNECT') !== undefined) overrides.reconnectSeconds = num('AIGE_NET_RECONNECT')!;
if (num('AIGE_NET_EMPTY') !== undefined) overrides.emptySeconds = num('AIGE_NET_EMPTY')!;

const h = await startNetServer({ dir, port: num('PORT') ?? 8080, host: process.env.HOST || '0.0.0.0', noWebSocket: process.env.AIGE_NET_NO_WS === '1', overrides });
const stop = async () => { await h.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
