import { expect, it, vi } from 'vitest';
import { headlessServices } from '@aige/core';
import { AudioMix } from '../src/audio-mix';
import { AudioEngine } from '../src/audio';

const pcm = (length = 10, numberOfChannels = 1) =>
  ({ length, numberOfChannels, duration: length / 2 }) as AudioBuffer;

function studio(decode = async (_: string) => pcm(), budget = 80) {
  const sources: ReturnType<typeof source>[] = [];
  const context = {
    currentTime: 0, createGain: gain,
    createBufferSource() { const s = source(); sources.push(s); return s; },
  };
  function node() { return { context, connect: (n: unknown) => n, disconnect: vi.fn() }; }
  function source() { return { ...node(), start: vi.fn(), stop: vi.fn(), onended: () => {} }; }
  function gain() {
    const p = {
      value: 1, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn<(value: number, time: number) => void>(),
    };
    return { ...node(), gain: p };
  }
  const mix = new AudioMix(context as unknown as BaseAudioContext, gain() as unknown as AudioNode,
    gain() as unknown as AudioNode, decode, budget);
  return { context, sources, mix, gain };
}

it('plays only the selected interval from a long take, preserving its end after pause and resume', async () => {
  const { mix, context, sources } = studio();
  await mix.speak('scene', { offset: 1, duration: 2, duck: .3 });
  expect(sources[0].start).toHaveBeenCalledWith(0, 1, 2);
  expect(mix.duck.gain.linearRampToValueAtTime).toHaveBeenCalledWith(.3, .06);
  context.currentTime = .75;
  mix.pauseVoice(true);
  context.currentTime = 20;
  expect(mix.stats).toMatchObject({ position: 1.75, paused: true, speaking: false });
  mix.pauseVoice(false);
  expect(sources[1].start).toHaveBeenCalledWith(20, 1.75, 1.25);
  sources[0].onended();
  expect(mix.stats.speaking).toBe(true);
  sources[1].onended();
  expect(mix.stats.speaking).toBe(false);
  expect(mix.duck.gain.setValueAtTime).toHaveBeenCalledWith(1, 20);
});

it('handles out-of-order decoding, pauses before decode and ignores a skipped cue', async () => {
  let release!: (b: AudioBuffer) => void;
  const slow = new Promise<AudioBuffer>(resolve => release = resolve);
  const { mix, sources } = studio(async id => id === 'slow' ? slow : pcm());
  const first = mix.speak('slow');
  const second = mix.speak('next');
  mix.pauseVoice(true);
  expect(await second).toBe(true);
  expect(sources).toHaveLength(0);
  mix.pauseVoice(false);
  release(pcm());
  expect(await first).toBe(false);
  expect(sources).toHaveLength(1);
  const pending = mix.speak('another'); mix.stopVoice();
  expect(await pending).toBe(false);
  expect(sources[0].stop).toHaveBeenCalledOnce();
  expect(mix.stats.speaking).toBe(false);
});

it('does not let ended callbacks of a previous line lift the current line’s ducking', async () => {
  const { mix, sources } = studio();
  await mix.speak('a'); await mix.speak('b');
  const releases = vi.mocked(mix.duck.gain.setValueAtTime).mock.calls.length;
  sources[0].onended();
  expect(mix.stats.speaking).toBe(true);
  expect(vi.mocked(mix.duck.gain.setValueAtTime).mock.calls).toHaveLength(releases);
  expect(sources[0].disconnect).toHaveBeenCalledOnce();
});

it('uses PCM byte LRU, deduplicates requests, and does not retain stems or oversized files', async () => {
  const decode = vi.fn(async (id: string) => id === 'stereo' ? pcm(11, 2) : pcm());
  const { mix } = studio(decode);
  await Promise.all([mix.load('a'), mix.load('a')]);
  expect(decode).toHaveBeenCalledOnce();
  await mix.load('b'); mix.peek('a'); await mix.load('c');
  expect(mix.peek('b')).toBeUndefined();
  expect(mix.peek('a')).toBeTruthy();
  await mix.load('stem', false); await mix.load('stereo');
  expect(mix.stats).toMatchObject({ bytes: 80, evictions: 1, decoded: 2, pending: 0 });
});

it('recovers from transient decode errors and rejects invalid ranges without leaving a voice', async () => {
  let fail = true;
  const { mix, sources } = studio(async () => { if (fail) throw Error('unavailable'); return pcm(); });
  await expect(mix.speak('c')).rejects.toThrow('unavailable');
  fail = false;
  await expect(mix.speak('c', { offset: 5 })).rejects.toThrow('range');
  await mix.speak('c', { offset: 4.8, duration: 2 });
  expect(sources[0].start.mock.calls[0][2]).toBeCloseTo(.2);
});

it('a slow decode cannot repopulate a disposed world', async () => {
  const { mix, sources } = studio();
  const task = mix.speak('old');
  mix.dispose();
  expect(await task).toBe(false);
  expect(sources).toHaveLength(0);
  expect(mix.stats).toMatchObject({ decoded: 0, bytes: 0, pending: 0 });
  await expect(mix.load('new')).rejects.toThrow('disposed');
});

it('preserves summed power through an interrupted three-way change, including the midpoint', () => {
  const { gain } = studio();
  const curves = [.6, .8, 0].map((v, i) => {
    const g = gain(); g.gain.value = v;
    AudioMix.fade(g as unknown as GainNode, +(i === 2), 1, true);
    return g.gain.linearRampToValueAtTime.mock.calls;
  });
  const [a,b,c] = curves;
  expect(c.find(([, t]) => t === .5)?.[0]).toBeCloseTo(Math.SQRT1_2);
  c.forEach(([v], i) => expect(a[i][0] ** 2 + b[i][0] ** 2 + v ** 2).toBeCloseTo(1, 6));
});

it('scripts and runtime without a sound device preserve old calls and independent volume settings', () => {
  const engine = new AudioEngine({ urlOf: () => null });
  for (const api of [headlessServices().audio, engine]) {
    api.setBusVolume('voice', .4);
    api.speak('scene'); api.pauseVoice(true); api.stopAll('voice');
    expect(api.getBusVolume('voice')).toBe(.4);
    expect(api.getBusVolume('sfx')).toBe(1);
    expect(api.play('old').playing).toBe(false);
  }
  engine.dispose();
});

it('Web Audio host routes to a separate voice bus; stopping effects preserves speech', async () => {
  const { context, sources } = studio();
  const decode = vi.fn(async () => pcm());
  const close = vi.fn(async () => {});
  vi.stubGlobal('AudioContext', class {
    constructor() { return Object.assign(context, { decodeAudioData: decode, close }); }
  });
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('fetch', async () => new Response(new ArrayBuffer(1)));
  try {
    const engine = new AudioEngine({ urlOf: id => id });
    engine.speak('take', { offset: .25, duration: .75 });
    await vi.waitFor(() => expect(engine.activeVoices).toBe(1));
    expect(sources[0].start).toHaveBeenCalledWith(0, .25, .75);
    engine.stopAll('sfx'); expect(engine.activeVoices).toBe(1);
    engine.pauseVoice(true); expect(engine.activeVoices).toBe(0);
    engine.pauseVoice(false); expect(engine.activeVoices).toBe(1);
    engine.stopAll('voice'); expect(engine.activeVoices).toBe(0);
    expect(decode).toHaveBeenCalledOnce();
    engine.dispose(); expect(close).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});
