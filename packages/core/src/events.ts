// 事件队列（docs/04 第 13.2.7 节）：事件保留两个固定步；每个系统记住自己读到哪里，
// 所以每帧都读的系统一定能读到每个事件，而且只读到一次，和它排在发出者前面还是后面无关。
export interface GameEvent { seq: number; type: string; data: unknown; frame: number }

/** 给 run_eval 的 events() 保留的历史长度（固定步） */
export const EVENT_HISTORY_FRAMES = 120;

export class EventQueue {
  private items: GameEvent[] = [];
  private seq = 0;
  private cursors = new Map<string, number>();

  emit(type: string, data: unknown, frame: number): void {
    if (typeof type !== 'string' || !type) throw new Error('events.emit 的 type 必须是非空字符串');
    let copy: unknown = null;
    if (data !== undefined) {
      try { copy = JSON.parse(JSON.stringify(data)); } catch { throw new Error('events.emit 的 data 必须能 JSON 序列化（' + type + '）'); }
    }
    this.items.push({ seq: ++this.seq, type, data: copy, frame });
  }

  /** reader（系统名）还没读过的 type 事件；只返回最近两个固定步内发出的 */
  read(reader: string, type: string, frame: number): unknown[] {
    const key = reader + '\u0000' + type;
    const last = this.cursors.get(key) ?? 0;
    const out: unknown[] = [];
    let max = last;
    for (const e of this.items) {
      if (e.seq <= last || e.type !== type || e.frame < frame - 1) continue;
      out.push(e.data);
      max = e.seq;
    }
    if (max > last) this.cursors.set(key, max);
    return out;
  }

  /** 最近的事件（run_eval 用），按发出顺序，最多 limit 条（取最新的） */
  recent(type: string | undefined, limit = 100): Array<{ type: string; data: unknown; frame: number }> {
    const list = this.items.filter((e) => type === undefined || e.type === type);
    return list.slice(-limit).map((e) => ({ type: e.type, data: e.data, frame: e.frame }));
  }

  /** 丢掉超出历史长度的事件 */
  prune(frame: number): void {
    const min = frame - EVENT_HISTORY_FRAMES;
    if (this.items.length && this.items[0]!.frame < min) this.items = this.items.filter((e) => e.frame >= min);
  }
}
