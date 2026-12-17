import plugin from '../plugin.json';
export { plugin };
export const keyPattern = /^[a-zA-Z0-9_-]{1,48}$/;
export const features = ['saves', 'leaderboard', 'stats', 'rewards', 'achievements', 'friends', 'guests'] as const;
export type Feature = typeof features[number];
export type CloudSettings = {
  enabled: boolean; emailOnly: boolean; gameId: string; mode: 'inherit' | 'standalone' | 'remote';
  endpoint: string; features: Record<Feature, boolean>;
};
export type CloudDefaults = { endpoint: string };
export type ClientConfig = { emailOnly?: boolean; gameId: string; endpoint: string; features: CloudSettings['features'] };

export function endpointOf(value: unknown): string {
  if (value === '' || value == null) return '';
  if (typeof value !== 'string') throw new Error('服务地址格式错误');
  const u = new URL(value);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(u.hostname)))
    throw new Error('请使用 HTTPS 服务地址，本机调试可用 HTTP');
  if (u.username || u.password || u.search || u.hash) throw new Error('服务地址不能包含凭据、参数或片段');
  return u.href.replace(/\/+$/, '');
}

/** Whitelist persisted and published fields; never forward server configuration. */
export function parseSettings(data: unknown, fallbackId: string): CloudSettings {
  const v = (data ?? {}) as Partial<CloudSettings>;
  const mode = v.mode ?? 'inherit', gameId = v.gameId ?? fallbackId;
  if (typeof gameId !== 'string' || !keyPattern.test(gameId)) throw new Error('游戏 ID 只接受 1–48 位字母、数字、下划线或短横线');
  if (!['inherit','standalone','remote'].includes(mode)) throw new Error('未知的山雀云模式');
  const endpoint = endpointOf(v.endpoint);
  if (mode === 'remote' && !endpoint) throw new Error('请填写服务地址');
  const settings = {} as CloudSettings['features'];
  for (const key of features) settings[key] = v.features?.[key] === undefined ? true : v.features[key] === true;
  return { enabled: v.enabled === true, emailOnly: v.emailOnly === true, gameId, mode, endpoint, features: settings };
}
export function resolveCloud(config: CloudSettings, defaults: CloudDefaults): ClientConfig | undefined {
  if (!config.enabled) return;
  const endpoint = config.mode === 'inherit' ? defaults.endpoint : config.mode === 'remote' ? config.endpoint : '';
  return { emailOnly: config.emailOnly, gameId: config.gameId, features: config.features, endpoint };
}
