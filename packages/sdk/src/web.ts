import { createGameClient, type ServiceError } from '@aige/shanque-cloud/client';
export type { Ranking, Friend, PublicProfile, Badge, CheckIn, Counters } from '@aige/shanque-cloud/client';
import { hostServices } from './host';

/** Browser-only bridge. Headless simulation and manifest discovery never acquire a browser. */
export interface WebHost {
  cloud?: import('@aige/core').CloudRuntimeConfig;
  window: Window & typeof globalThis;
  canvas: HTMLCanvasElement;
  container: HTMLElement;
  /** Native objects from the running renderer; never start a second render loop. */
  three: any;
  scene: any;
  camera(): any;
  object(id: string): any;
}

export const web = { current: (): WebHost | null => hostServices()?.web ?? null };
function browser() {
  const host = web.current();
  if (!host) throw new Error('This service needs a browser host');
  return host.window;
}
export const clock = {
  now: () => browser().Date.now(),
  after(ms: number, fn: () => void) {
    const w = browser(), id = w.setTimeout(fn, ms);
    return () => w.clearTimeout(id);
  },
};
export const http = {
  fetch(url: string, options?: RequestInit) { return browser().fetch(url, options); },
  socket(url: string, protocols?: string | string[]) { return new (browser().WebSocket)(url, protocols); },
};

export { ServiceError, type GameUser, type CloudSlot } from '@aige/shanque-cloud/client';

export function gameServices(base?: string) {
  return createGameClient(() => {
    const settings = web.current()?.cloud;
    return base ?? (settings ? settings.endpoint + '/api/game/' + settings.gameId : '/api/game');
  }, browser);
}
export const { auth, cloud, leaderboard, rewards, stats, friends, profile, achievements } = gameServices();

/** Managed save: one writer per slot; coalesces edits made while a write is in flight. */
export type SyncState = 'pending' | 'saved' | 'offline' | 'conflict' | 'expired' | 'rejected';
export interface SaveOptions {
  slot?: string;
  delayMs?: number;
  onState?: (state: SyncState) => void;
  service?: typeof cloud;
}
export interface ManagedSave<T> {
  data: T;
  changed(): void;
  flush(keepalive?: boolean): Promise<boolean>;
  dispose(): void;
}
export async function openSave<T>(initial: () => T, options: SaveOptions = {}): Promise<ManagedSave<T>> {
  const service = options.service ?? cloud, slot = options.slot ?? 'main';
  const loaded = await service.load<T>(slot);
  const data = loaded.data ?? initial();
  let revision = loaded.revision, dirty = false, stopped = false, blocked = false;
  let cancel = () => {}, writing: Promise<boolean> | null = null;
  function state(value: SyncState) { if (!stopped) options.onState?.(value); }
  function schedule(delay: number) {
    cancel();
    cancel = clock.after(delay, () => { void flush(); });
  }
  function flush(keepalive = false): Promise<boolean> {
    cancel();
    if (blocked || stopped) return Promise.resolve(false);
    if (writing) return writing;
    if (!dirty) return Promise.resolve(true);
    writing = (async () => {
      while (dirty && !stopped) {
        dirty = false;
        try {
          const result = await service.save(data, revision, slot, keepalive);
          revision = result.revision;
        } catch (err) {
          dirty = true;
          if (stopped) return false;
          const code = (err as ServiceError)?.status;
          if (code >= 400 && code < 500 && code !== 429 && code !== 408) {
            blocked = true;
            state(code === 409 ? 'conflict' : code === 401 ? 'expired' : 'rejected');
          } else { state('offline'); schedule(4500); }
          return false;
        }
      }
      state('saved');
      return !dirty;
    })().finally(() => { writing = null; });
    return writing;
  }
  return {
    data,
    changed() {
      if (stopped || blocked) return;
      dirty = true;
      state('pending');
      if (!writing) schedule(options.delayMs ?? 320);
    },
    flush,
    dispose() { stopped = true; cancel(); },
  };
}
