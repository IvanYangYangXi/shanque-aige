// 存档（docs/04 第 9 节）：统一的 save API。Web 版存 IndexedDB（库名 aige-save，按项目分 store 前缀），
// 桌面版由宿主注入文件实现（product 车道），IndexedDB 不可用时退回内存。值必须能 JSON 序列化。
import type { SaveApi } from '@aige/core';

const DB = 'aige-save';
const STORE = 'kv';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** IndexedDB 存档；namespace 一般用项目名，避免不同项目互相覆盖 */
export class IndexedDbSave implements SaveApi {
  private db: Promise<IDBDatabase> | null = null;
  private mem = new Map<string, string>();
  readonly backend: 'indexeddb' | 'memory';

  constructor(readonly namespace: string) {
    this.backend = typeof indexedDB !== 'undefined' ? 'indexeddb' : 'memory';
    if (this.backend === 'indexeddb') { this.db = openDb(); this.db.catch(() => { this.db = null; }); }
  }

  private k(key: string): string { return this.namespace + '/' + key; }

  private async tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.db!;
    return new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const r = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(r.result);
      t.onerror = () => reject(t.error);
    });
  }

  async get<T = unknown>(key: string): Promise<T | undefined> {
    const raw = this.db ? await this.tx('readonly', (s) => s.get(this.k(key)) as IDBRequest<string | undefined>) : this.mem.get(this.k(key));
    return raw === undefined ? undefined : (JSON.parse(raw) as T);
  }

  async set(key: string, value: unknown): Promise<void> {
    const raw = JSON.stringify(value);
    if (raw === undefined) throw new Error('save.set：值不能序列化成 JSON（' + key + '）');
    if (this.db) await this.tx('readwrite', (s) => s.put(raw, this.k(key)));
    else this.mem.set(this.k(key), raw);
  }

  async delete(key: string): Promise<void> {
    if (this.db) await this.tx('readwrite', (s) => s.delete(this.k(key)));
    else this.mem.delete(this.k(key));
  }

  async list(): Promise<string[]> {
    const prefix = this.namespace + '/';
    const keys = this.db ? ((await this.tx('readonly', (s) => s.getAllKeys())) as string[]) : [...this.mem.keys()];
    return keys.filter((k) => typeof k === 'string' && k.startsWith(prefix)).map((k) => k.slice(prefix.length)).sort();
  }
}
