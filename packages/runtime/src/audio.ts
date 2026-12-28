// 音频（docs/04 第 9 节）：WebAudio，总线 Master → Music / SFX / UI / Voice，3D 音源（PannerNode，听者跟随主相机）。
// 浏览器要求用户交互后才能出声：AudioContext 处于 suspended 时，第一次点击或按键自动 resume；之前请求播放的循环音会在恢复后继续。
import * as THREE from 'three/webgpu';
import type { AudioApi, AudioBus, PlayAudioOptions, SoundHandle, SpeechOptions, Vec3 } from '@aige/core';
import { AudioMix } from './audio-mix';

export interface AudioEngineOptions {
  /** 音频资产 GUID → URL；返回 null 表示资产不存在 */
  urlOf: (guid: string) => string | null;
  /** 实体 ID 或名称 → 世界坐标 */
  positionOf?: (entity: string) => Vec3 | null;
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
  /** Decoded PCM cache only. Active sources keep their buffers alive until playback ends. */
  pcmBudget?: number;
}

interface Voice { id: number; src: AudioBufferSourceNode | null; gain: GainNode; panner: PannerNode | null; follow: string | null; bus: AudioBus; stopped: boolean; ended: boolean }

export class AudioEngine implements AudioApi {
  readonly ctx: AudioContext | null;
  private buses = new Map<AudioBus, GainNode>();
  private volumes: Record<AudioBus, number> = { master: 1, music: 1, sfx: 1, ui: 1, voice: 1 };
  private mix?: AudioMix;
  private voices = new Map<number, Voice>();
  private seq = 0;
  private muted = false;
  /** 统计：给调试面板和测试用 */
  stats = { started: 0, failed: 0 };
  private unlock = () => { if (!this.backgrounded) void this.ctx?.resume(); };
  private backgrounded = false;
  /** 页面切到后台：挂起音频（Web 版播放器在 visibilitychange 时调用）；回到前台恢复 */
  setBackground(on: boolean): void { this.backgrounded = on; void (on ? this.ctx?.suspend() : this.ctx?.resume())?.catch(() => {}); }

  constructor(readonly o: AudioEngineOptions) {
    const AC = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
    this.ctx = AC ? new AC() : null;
    if (!this.ctx) return;
    const master = this.ctx.createGain();
    master.connect(this.ctx.destination);
    this.buses.set('master', master);
    for (const b of ['music', 'sfx', 'ui', 'voice'] as const) { const g = this.ctx.createGain(); g.connect(master); this.buses.set(b, g); }
    this.mix = new AudioMix(this.ctx, this.buses.get('music')!, this.buses.get('voice')!, async id => {
      const url = this.o.urlOf(id);
      if (!url) throw new Error('音频资产不存在：' + id);
      const response = await fetch(url);
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return this.ctx!.decodeAudioData(await response.arrayBuffer());
    }, o.pcmBudget);
    window.addEventListener('pointerdown', this.unlock, true);
    window.addEventListener('keydown', this.unlock, true);
    // iOS Safari 只在 touchend / click 里允许恢复音频（第一次触摸解锁）
    window.addEventListener('touchend', this.unlock, true);
    window.addEventListener('click', this.unlock, true);
  }

  get state(): string { return this.ctx?.state ?? 'unavailable'; }
  get activeVoices(): number { let n = this.mix?.stats.speaking ? 1 : 0; for (const v of this.voices.values()) if (!v.ended) n++; return n; }

  speak(clip: string, options: SpeechOptions = {}): void {
    void this.mix?.speak(clip, options).then(accepted => {
      if (accepted) this.stats.started++;
    }).catch(error => {
      this.stats.failed++;
      this.o.log?.('warn', '对白播放失败（' + clip + '）：' + error.message);
    });
  }

  pauseVoice(paused: boolean): void { this.mix?.pauseVoice(paused); }

  play(clip: string, o: PlayAudioOptions & {offset?:number} = {}): SoundHandle {
    const id = ++this.seq;
    const bus: AudioBus = o.bus ?? 'sfx';
    const ctx = this.ctx;
    if (!ctx || !this.mix) return { id, stop() {}, setVolume() {}, playing: false };
    const output = bus === 'music' ? this.mix.duck : this.buses.get(bus)!;
    const gain = ctx.createGain();
    gain.gain.value = o.volume ?? 1;
    let panner: PannerNode | null = null;
    if (o.at !== undefined) {
      panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = o.refDistance ?? 3;
      panner.maxDistance = o.maxDistance ?? 40;
      panner.rolloffFactor = 1;
      gain.connect(panner).connect(output);
    } else gain.connect(output);
    const v: Voice = { id, src: null, gain, panner, follow: typeof o.at === 'string' ? o.at : null, bus, stopped: false, ended: false };
    if (panner && Array.isArray(o.at)) this.setPannerPos(panner, o.at);
    this.voices.set(id, v);
    this.mix.load(clip).then((buf) => {
      if (v.stopped) return;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = !!o.loop;
      src.playbackRate.value = o.pitch ?? 1;
      src.connect(gain);
      src.onended = () => { v.ended = true; this.release(v); };
      const offset=o.offset??0;
      if(!o.loop && offset>=buf.duration){this.release(v);return;}
      src.start(0,o.loop && buf.duration>0?offset%buf.duration:offset);
      v.src = src;
      this.stats.started++;
    }).catch((e) => { this.stats.failed++; v.ended = true; this.release(v); this.o.log?.('warn', '音频播放失败（' + clip + '）：' + ((e as Error).message ?? e)); });
    return {
      id,
      stop: () => { v.stopped = true; try { v.src?.stop(); } catch { /* 已停止 */ } this.release(v); },
      setVolume: (x: number) => { gain.gain.value = x; },
      get playing() { return !!v.src && !v.ended && !v.stopped; },
    };
  }

  private release(v: Voice): void {
    v.ended = true;
    try { v.gain.disconnect(); v.panner?.disconnect(); } catch { /* 已断开 */ }
    this.voices.delete(v.id);
  }

  private setPannerPos(p: PannerNode, at: Vec3): void {
    if (p.positionX) { p.positionX.value = at[0]; p.positionY.value = at[1]; p.positionZ.value = at[2]; }
    else p.setPosition(at[0], at[1], at[2]);
  }

  /** 每帧：听者跟随相机，跟随实体的音源更新位置 */
  update(camera: THREE.Camera | null): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (camera) {
      camera.updateMatrixWorld();
      const p = camera.getWorldPosition(new THREE.Vector3());
      const f = camera.getWorldDirection(new THREE.Vector3());
      const u = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.getWorldQuaternion(new THREE.Quaternion()));
      const l = ctx.listener;
      if (l.positionX) {
        l.positionX.value = p.x; l.positionY.value = p.y; l.positionZ.value = p.z;
        l.forwardX.value = f.x; l.forwardY.value = f.y; l.forwardZ.value = f.z;
        l.upX.value = u.x; l.upY.value = u.y; l.upZ.value = u.z;
      } else { l.setPosition(p.x, p.y, p.z); l.setOrientation(f.x, f.y, f.z, u.x, u.y, u.z); }
    }
    for (const v of this.voices.values()) {
      if (!v.panner || !v.follow) continue;
      const at = this.o.positionOf?.(v.follow);
      if (at) this.setPannerPos(v.panner, at);
    }
  }

  stopAll(bus?: AudioBus): void {
    if (!bus || bus === 'master' || bus === 'voice') this.mix?.stopVoice();
    for (const v of [...this.voices.values()]) if (!bus || bus === 'master' || v.bus === bus) { v.stopped = true; try { v.src?.stop(); } catch { /* 已停止 */ } this.release(v); }
  }

  setBusVolume(bus: AudioBus, volume: number): void {
    this.volumes[bus] = Math.max(0, volume);
    const g = this.buses.get(bus);
    if (g) AudioMix.fade(g, bus === 'master' && this.muted ? 0 : this.volumes[bus]);
  }

  getBusVolume(bus: AudioBus): number { return this.volumes[bus]; }

  setMuted(m: boolean): void { this.muted = m; this.setBusVolume('master', this.volumes.master); }

  dispose(): void {
    this.stopAll();
    this.mix?.dispose();
    this.mix = undefined;
    if (!this.ctx) return;
    window.removeEventListener('pointerdown', this.unlock, true);
    window.removeEventListener('keydown', this.unlock, true);
    window.removeEventListener('touchend', this.unlock, true);
    window.removeEventListener('click', this.unlock, true);
    void this.ctx?.close().catch(() => {});
  }
}
