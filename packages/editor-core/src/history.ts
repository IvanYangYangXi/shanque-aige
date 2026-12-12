import type { EntityChange, SettingsChange } from '@aige/core';
import { CoreError } from './errors';

export type TxnSource = 'ai' | 'user' | 'external';

/** 文件级变化（材质、meta 等）：before/after 为 null 分别表示新建/删除 */
export interface FileChange {
  path: string;
  before: string | null;
  after: string | null;
}

/** 文件系统操作（资源移动、重命名、删除到回收站、新建文件夹），撤销时反向执行 */
export type FsOp = { kind: 'move'; from: string; to: string } | { kind: 'mkdir'; path: string };

export interface Txn {
  id: string;
  label: string;
  source: TxnSource;
  /** 场景事务所属的场景；纯文件事务为空字符串 */
  scene: string;
  changes: EntityChange[];
  settings?: SettingsChange;
  files?: FileChange[];
  fsops?: FsOp[];
  /** 扩展模块自己的撤销/重做（配表、工作流、预制体文件等）；和场景变化同时存在时先执行它 */
  custom?: { undo: () => Promise<void>; redo: () => Promise<void>; count?: number };
  at: string;
}

export interface TxnSummary {
  id: string;
  label: string;
  source: TxnSource;
  scene: string;
  at: string;
  count: number;
  undone: boolean;
}

/** 撤销历史：一次写调用 = 一个事务（docs/02 第 4 节）。 */
export class History {
  private done: Txn[] = [];
  private undone: Txn[] = [];
  private seq = 0;
  constructor(readonly limit = 200) {}

  push(t: Omit<Txn, 'id' | 'at'>): Txn {
    const txn: Txn = { ...t, id: 't_' + ++this.seq, at: new Date().toISOString() };
    this.done.push(txn);
    if (this.done.length > this.limit) this.done.shift();
    this.undone = [];
    return txn;
  }

  /** 撤回刚 push 但执行失败的事务 */
  discard(id: string): void {
    this.done = this.done.filter((t) => t.id !== id);
  }

  /** 撤销到指定事务（含）；不传则撤销最近一个。返回按执行顺序排列的事务。 */
  popUndo(id?: string): Txn[] {
    if (this.done.length === 0) throw new CoreError('NOT_FOUND', '没有可以撤销的操作');
    const idx = id ? this.done.findIndex((t) => t.id === id) : this.done.length - 1;
    if (idx < 0) {
      const inRedo = this.undone.some((t) => t.id === id);
      throw new CoreError('NOT_FOUND', inRedo ? '事务 ' + id + ' 已经撤销过了' : '找不到事务 ' + id, [], ['用 editor_undo 的 list 查看撤销历史']);
    }
    const out = this.done.splice(idx).reverse();
    this.undone.push(...out);
    return out;
  }

  /** 重做到指定事务（含）；不传则重做最近撤销的一个。 */
  popRedo(id?: string): Txn[] {
    if (this.undone.length === 0) throw new CoreError('NOT_FOUND', '没有可以重做的操作');
    const idx = id ? this.undone.findIndex((t) => t.id === id) : this.undone.length - 1;
    if (idx < 0) throw new CoreError('NOT_FOUND', '找不到可重做的事务 ' + id);
    const out = this.undone.splice(idx).reverse();
    this.done.push(...out);
    return out;
  }

  list(limit = 50): TxnSummary[] {
    const s = (t: Txn, undone: boolean): TxnSummary => ({ id: t.id, label: t.label, source: t.source, scene: t.scene, at: t.at, count: t.changes.length + (t.settings ? 1 : 0) + (t.files?.length ?? 0) + (t.fsops?.length ?? 0) + (t.custom?.count ?? (t.custom ? 1 : 0)), undone });
    return [...this.done.map((t) => s(t, false)), ...[...this.undone].reverse().map((t) => s(t, true))].slice(-limit);
  }

  /** 场景文件改名：历史里的场景路径跟着改 */
  renameScene(from: string, to: string): void {
    for (const t of [...this.done, ...this.undone]) if (t.scene === from) t.scene = to;
  }

  /** 场景被删除或被外部替换且无法对比时，丢弃和它相关的历史 */
  dropScene(scene: string): void {
    this.done = this.done.filter((t) => t.scene !== scene);
    this.undone = this.undone.filter((t) => t.scene !== scene);
  }
}