// 独立运行时播放器（packages/player）读取的游戏清单 game.json（docs/04 第 12 节）。
// Web 构建写出它；Core 模式下 player.boot 返回同样的结构。
import type { AssetMeta, AssetType } from './asset';

export const GAME_MANIFEST_FORMAT = 'aige.game/1';

/** 播放器加载资产需要的最少信息（和 runtime 的 AssetInfo 一致） */
export interface GameAsset {
  guid: string;
  type: AssetType;
  /** 相对资源根目录（Web 构建里是 project/，Core 模式是 /project/）的路径 */
  path: string;
  version: string;
  meta: AssetMeta;
}

/** 项目脚本 bundle（scripts 车道产出 .aige/scripts/build-<id>.js） */
export interface GameScripts {
  buildId: number;
  /** Web 构建里是相对 index.html 的 URL；Core 模式下直接给 code */
  url?: string;
  code?: string;
}

export interface GameManifest {
  format: typeof GAME_MANIFEST_FORMAT;
  name: string;
  displayName: string;
  engineVersion: string;
  startScene: string;
  scenes: string[];
  assets: GameAsset[];
  settings: { physics?: { gravity?: [number, number, number] }; rendering?: Record<string, unknown>; input?: unknown };
  scripts: GameScripts | null;
  /** 运行时错误上报地址；不填就只打印到控制台（默认关闭） */
  errorReport?: { url: string } | null;
  builtAt?: string;
}
