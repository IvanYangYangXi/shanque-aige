import { fileURLToPath } from 'node:url';
import { serveStatic, serveCloud } from './static-server';

const port=Number(process.env.PORT || 8080), host=process.env.HOST || '127.0.0.1';
const dirs=process.argv.slice(2);
const server = dirs.length ? await serveCloud(dirs,port,host) : await serveStatic(fileURLToPath(new URL('.', import.meta.url)),port,host);
console.log('山雀游戏服务：' + server.url);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void server.close(); });
