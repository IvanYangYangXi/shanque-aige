import { fileURLToPath } from 'node:url';
import { serveStatic, serveCloud } from './static-server';

const port=Number(process.env.PORT || 8080), host=process.env.HOST || '127.0.0.1';
const dirs=process.argv.slice(2);
const origins = process.env.AIGE_GAME_ORIGINS ? JSON.parse(process.env.AIGE_GAME_ORIGINS) : undefined;
if(process.env.AIGE_REQUIRE_POSTGRES === '1' && !process.env.AIGE_DATABASE_URL)
  throw new Error('未配置 AIGE_DATABASE_URL，已停止启动以免误用临时数据库');
const server = dirs.length ? await serveCloud(dirs,port,host,{origins}) : await serveStatic(fileURLToPath(new URL('.', import.meta.url)),port,host);
console.log('山雀游戏服务：' + server.url);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void server.close(); });
