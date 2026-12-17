import { schema, pgStatement } from './schema';
export { pgStatement } from './schema';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { databaseTls } from './supabase-tls';

type Param = string | number;
export type Row = Record<string,unknown>;
export interface Store {
  query(sql: string, params?: Param[]): Promise<Row[]>;
  close(): Promise<void>;
}
export async function initialize(db: Store) {
  for (const fields of schema) await db.query('CREATE TABLE IF NOT EXISTS ' + fields);
  await db.query('CREATE INDEX IF NOT EXISTS scores_by_game ON scores(game,board,score DESC,uid)');
  await db.query('CREATE INDEX IF NOT EXISTS sessions_by_expiry ON sessions(expires)');
  return db;
}

// Only this private schema is used, including when connected through Supabase's transaction pool.
export async function postgresStore(execute: Store['query'], close: Store['close']) {
  await execute('CREATE SCHEMA IF NOT EXISTS shanque');
  await execute('REVOKE ALL ON SCHEMA shanque FROM PUBLIC');
  return initialize({query: (sql, params) => execute(pgStatement(sql),params), close});
}
export async function openDatabase(dir: string, connection?: string): Promise<Store> {
  if (connection) {
    let sql;
    try {
      sql = postgres(connection, { ...databaseTls(connection), prepare:false, max:4, connect_timeout:10, onnotice:()=>{} });
    } catch { throw new Error('山雀云 PostgreSQL 连接格式无效'); }
    try {
      return await postgresStore(async (text, params=[]) => Array.from(await sql.unsafe(text,params)),
        () => sql.end({timeout:3}));
    } catch {
      await sql.end({timeout:1});
      throw new Error('山雀云 PostgreSQL 初始化失败，请检查服务端连接、TLS 与建表权限');
    }
  }
  mkdirSync(dir, {recursive:true});
  const {DatabaseSync} = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  const db = new DatabaseSync(path.join(dir,'players.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;');
  return initialize({query: async (text, params=[]) => db.prepare(text).all(...params), close: async () => db.close()});
}
