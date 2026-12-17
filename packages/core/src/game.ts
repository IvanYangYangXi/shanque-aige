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
  /** 脚本定义的组件 Schema（序列化的 ComponentDef，和 script.bundle 返回的一致）；播放器运行前注册，热重载时迁移数据用 */
  components?: unknown[];
}

export interface CloudRuntimeConfig {
  emailOnly?: boolean;
  gameId: string;
  endpoint: string;
  features: Record<string, boolean>;
}
export interface GameManifest {
  cloud?: CloudRuntimeConfig;
  format: typeof GAME_MANIFEST_FORMAT;
  name: string;
  displayName: string;
  engineVersion: string;
  startScene: string;
  scenes: string[];
  assets: GameAsset[];
  settings: { physics?: { gravity?: [number, number, number] }; rendering?: Record<string, unknown>; input?: unknown };
  scripts: GameScripts | null;
  /** 配表数据（表名 → 行），SDK 的 tables 读取；Core 模式下播放器另外用 table.all 取并跟随 tables.changed 更新 */
  tables?: Record<string, Record<string, unknown>[]> | null;
  /** 游戏界面（ui/*.ui.json）；Core 模式下播放器另外用 uiDoc.all 取并跟随 uidoc.changed 热重载 */
  ui?: import('./ui-doc').UiDoc[] | null;
  /** 有烘焙导航网格的场景（文件在 project/nav/<场景路径的 / 和 . 换成 _>.tilecache） */
  navmeshes?: string[];
  /** 运行时错误上报地址；不填就只打印到控制台（默认关闭） */
  errorReport?: { url: string } | null;
  builtAt?: string;
  /** 推荐的屏幕方向（project.json 的 orientation）：手机上方向不符时提示旋转 */
  orientation?: 'landscape' | 'portrait' | 'any';

  /** 联机设置（docs/15）：有值时播放器连同一地址上的联机服务器（server.mjs），没有值时单机运行 */
  multiplayer?: import('./net/context').NetSettings | null;

}