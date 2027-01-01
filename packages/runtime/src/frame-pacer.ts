/** 只决定本次刷新是否提交画面。保留余量，避免 144 Hz 上设 60 变成 48。 */
export class FramePacer {
  private limit = -1;
  private next = 0;

  due(nowMs: number, maxFps: number): boolean {
    if (maxFps !== this.limit) {
      this.limit = maxFps;
      this.next = nowMs;
    }
    if (!maxFps) return true;
    // 容忍浏览器时间戳量化。长时间挂起后丢弃积压的渲染请求。
    const interval = 1000 / maxFps;
    if (nowMs + Math.min(0.5, interval * 0.05) < this.next) return false;
    this.next = (nowMs - this.next >= interval ? nowMs : this.next) + interval;
    return true;
  }
}
