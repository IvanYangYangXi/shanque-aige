// events（docs/04 第 13.2.7 节）：事件保留两个固定步，每个系统只读到一次。
import { activeWorld } from './host';

export const events = {
  emit(type: string, data?: unknown): void {
    const w = activeWorld('events.emit');
    w.events.emit(type, data, w.time.fixedFrame);
  },
  read<T = unknown>(type: string): T[] {
    const w = activeWorld('events.read');
    return w.events.read(w.currentSystem!, type, w.time.fixedFrame) as T[];
  },
};
