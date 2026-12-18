import { saveQueue, recoverDraft, type ManagedSave, type SyncState } from './save-queue';
export type { ManagedSave, SyncState } from './save-queue';
export { createAssetCache } from './asset-cache';
import { createLocalUsage, createGameClient, type ServiceError } from '@aige/shanque-cloud/client';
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
/** Opt in once at boot. Storage is scoped to the current origin. */
export function startUsageLog(app:string) {
  const w=browser() as Window & typeof globalThis & {SQUsage?:ReturnType<typeof createLocalUsage>};
  const log=w.SQUsage??=createLocalUsage(w,app);
  return { ...log, dispose(){if(w.SQUsage===log){delete w.SQUsage;log.dispose();}} };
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
export interface SaveOptions {
  slot?: string;
  delayMs?: number;
  onState?: (state: SyncState) => void;
  service?: typeof cloud;
  /** Opt in with a separate, local-only service. Never upload an unverified guest slot. */
  offlineService?: typeof cloud;
  /** Bound the initial read when local play is available. */
  loadTimeoutMs?: number;
  /** Include the authenticated user, game and backend in the key. */
  journal?: {key:string; storage:Storage; validate:(value:unknown)=>boolean};
  onLocalError?:()=>void;
  onDraftConflict?:()=>void;
}
export async function openSave<T>(initial: () => T, options: SaveOptions = {}): Promise<ManagedSave<T>> {
  let service = options.service ?? cloud;
  const slot = options.slot ?? 'main';
  let offline=false;
  async function load() {
    if (!options.offlineService) return service.load<T>(slot);
    let cancel = () => {};
    const timeout = new Promise<never>((_, reject) => {
      cancel = clock.after(options.loadTimeoutMs ?? 5500, () => reject(Object.assign(Error('Cloud read timeout'), {status:408})));
    });
    try { return await Promise.race([service.load<T>(slot), timeout]); }
    finally { cancel(); }
  }
  const loaded = await load().catch(err=>{
    const status=Number((err as ServiceError)?.status);
    if (!options.offlineService || (status>=400 && status<500 && status!==408 && status!==429)) throw err;
    offline=true;
    service=options.offlineService;
    options.onState?.('offline');
    return service.load<T>(slot);
  });
  const journal=offline?undefined:options.journal;
  const draft=journal?recoverDraft(loaded,journal,journal.validate):null;
  if(draft?.conflict) options.onDraftConflict?.();
  const data=draft && !draft.conflict ? draft.data : loaded.data ?? initial();
  return saveQueue<T>(data,loaded.revision,{
    after:clock.after,delayMs:options.delayMs, journal, restored:draft?.conflict===false,
    onLocalError:options.onLocalError,
    onState:value=>options.onState?.(offline&&value==='saved'?'offline':value),
    send:(snapshot,expected,keepalive)=>service.save(snapshot,expected,slot,keepalive)
  });
}
