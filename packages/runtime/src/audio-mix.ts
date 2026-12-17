import type { SpeechOptions } from '@aige/core';

interface Cue extends SpeechOptions {
  buffer?: AudioBuffer;
  output: AudioNode;
  paused: boolean;
  cursor: number;
  end: number;
  take?: { src: AudioBufferSourceNode; level: GainNode; start: number };
}

/** A host owns the context and routes music through duck, independently of its volume fader. */
export class AudioMix {
  readonly duck: GainNode;
  private cue?: Cue;
  private cache = new Map<string, AudioBuffer>();
  private pending = new Map<string, Promise<AudioBuffer>>();
  private bytes = 0;
  private evictions = 0;
  private disposed = false;

  constructor(
    private ctx: BaseAudioContext,
    music: AudioNode,
    private voice: AudioNode,
    private decode: (id: string) => Promise<AudioBuffer>,
    private budget = 64 * 1024 * 1024,
  ) {
    this.duck = ctx.createGain();
    this.duck.connect(music);
  }

  get stats() {
    const c = this.cue;
    return {
      decoded: this.cache.size, bytes: this.bytes, budget: this.budget, evictions: this.evictions,
      pending: this.pending.size, speaking: !!c?.take, paused: !!c?.paused,
      position: c ? Math.min(c.end, c.cursor + (c.take ? this.ctx.currentTime - c.take.start : 0)) : 0,
      duck: this.duck.gain.value,
    };
  }

  peek(id: string): AudioBuffer | undefined {
    const buffer = this.cache.get(id);
    if (buffer) { this.cache.delete(id); this.cache.set(id, buffer); }
    return buffer;
  }

  /** Deduplicate concurrent requests. Evict by decoded sample bytes, never by compressed file size.
   * Long-lived looping sources may retain their own buffers instead of competing with the LRU. */
  load(id: string, retain = true): Promise<AudioBuffer> {
    if (this.disposed) return Promise.reject(new Error('AudioMix disposed'));
    const hit = this.peek(id);
    if (hit) return Promise.resolve(hit);
    const inflight = this.pending.get(id);
    if (inflight) return inflight;
    const job = Promise.resolve().then(() => this.decode(id)).then(buffer => {
      const bytes = buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
      if (!this.disposed && retain && bytes <= this.budget) {
        while (this.bytes + bytes > this.budget && this.cache.size) {
          const [key, oldest] = this.cache.entries().next().value!;
          this.cache.delete(key);
          this.bytes -= oldest.length * oldest.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
          this.evictions++;
        }
        this.cache.set(id, buffer);
        this.bytes += bytes;
      }
      return buffer;
    }).finally(() => this.pending.delete(id));
    this.pending.set(id, job);
    return job;
  }

  /** Restartable ramps. Piecewise linear events can be cancelled even in WebKit.
   * For a set of faders, interpolating squared gains preserves total power during a switch. */
  static fade(node: GainNode, target: number, seconds = .025, equalPower = false): void {
    const now = node.context.currentTime, p = node.gain, from = p.value;
    if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(now);
    else p.cancelScheduledValues(now);
    // An automation list with no future events still needs an explicit start at "now".
    p.setValueAtTime(from, now);
    if (seconds <= 0 || from === target) { p.setValueAtTime(target, now); return; }
    if (equalPower) {
      const count = 32;
      for (let i = 1; i < count; i++) {
        const u = Math.sin(Math.PI * i / (2 * count)) ** 2;
        p.linearRampToValueAtTime(Math.sqrt((1 - u) * from ** 2 + u * target ** 2), now + seconds * i / count);
      }
    }
    p.linearRampToValueAtTime(target, now + seconds);
  }

  /** New requests invalidate earlier decodes, including a request paused before it was ready. */
  async speak(id: string, opts: SpeechOptions = {}, output = this.voice): Promise<boolean> {
    if ([opts.offset, opts.duration, opts.volume, opts.duck].some(n => n !== undefined && !Number.isFinite(n))) {
      throw new RangeError('Invalid speech parameters');
    }
    this.stopVoice();
    const c: Cue = { ...opts, output, paused: false, cursor: opts.offset ?? 0, end: Infinity };
    this.cue = c;
    try {
      const buffer = await this.load(id);
      if (c !== this.cue) return false;
      c.buffer = buffer;
      c.end = Math.min(buffer.duration, c.cursor + (opts.duration ?? Infinity));
      if (!(c.cursor >= 0 && c.cursor < c.end)) throw new RangeError('Invalid speech range');
      if (!c.paused) this.start(c);
      return true;
    } catch (error) {
      if (this.cue === c) this.stopVoice();
      throw error;
    }
  }

  private start(c: Cue): void {
    if (!c.buffer || c.take) return;
    const duration = c.end - c.cursor;
    if (duration <= 0) { this.stopVoice(); return; }
    const start = this.ctx.currentTime, level = this.ctx.createGain(), src = this.ctx.createBufferSource();
    const volume = Math.max(0, c.volume ?? 1), edge = Math.min(.007, duration / 3);
    level.gain.setValueAtTime(0, start);
    level.gain.linearRampToValueAtTime(volume, start + edge);
    level.gain.setValueAtTime(volume, start + duration - edge);
    level.gain.linearRampToValueAtTime(0, start + duration);
    src.buffer = c.buffer;
    src.connect(level).connect(c.output);
    c.take = { src, level, start };
    src.onended = () => {
      src.disconnect(); level.disconnect();
      if (this.cue !== c || c.take?.src !== src) return;
      c.take = undefined;
      this.stopVoice();
    };
    src.start(start, c.cursor, duration);
    AudioMix.fade(this.duck, Math.min(1, Math.max(0, c.duck ?? .4)), .06);
  }

  private detach(c: Cue): void {
    if (!c.take) return;
    const { src, level, start } = c.take;
    c.take = undefined;
    const now = this.ctx.currentTime;
    c.cursor += Math.max(0, now - start);
    AudioMix.fade(level, 0, .007);
    src.stop(now + .008);
    AudioMix.fade(this.duck, 1, .27);
  }

  pauseVoice(paused: boolean): void {
    const c = this.cue;
    if (!c || paused === c.paused) return;
    c.paused = paused;
    if (paused) this.detach(c);
    else this.start(c);
  }

  stopVoice(): void {
    const c = this.cue;
    this.cue = undefined;
    if (!c) return;
    if (c.take) this.detach(c);
    else if (!c.paused) AudioMix.fade(this.duck, 1, .27);
  }

  dispose(): void {
    this.disposed = true;
    this.stopVoice();
    this.duck.disconnect();
    this.cache.clear();
    this.pending.clear();
    this.bytes = 0;
  }
}
