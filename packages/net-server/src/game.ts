// 从 Web 构建目录（game.json + project/）读出服务器要跑的游戏：启动场景、脚本、输入、配表、图块集、联机设置。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DEFAULT_INPUT_CONFIG, netSettingsOf, parseInputConfig, parseScene, parseTileset, type ComponentDef, type GameManifest, type InputConfig, type NetSettings, type SceneDoc, type TilesetDoc, type Vec3 } from '@aige/core';
import type { ScriptBundle } from '@aige/runtime/logic';

export interface GameSpec {
  name: string;
  displayName: string;
  sceneRel: string;
  scene: SceneDoc;
  scripts: ScriptBundle | null;
  input: InputConfig;
  tables: Record<string, Record<string, unknown>[]> | null;
  tilesets: Record<string, TilesetDoc>;
  gravity?: Vec3;
  settings: Required<NetSettings>;
}

/** 读取构建目录；overrides 用于测试（例如缩短重连时限） */
export async function loadGame(dir: string, overrides: NetSettings = {}): Promise<GameSpec> {
  const m = JSON.parse(await fs.readFile(path.join(dir, 'game.json'), 'utf8')) as GameManifest;
  const rel = m.startScene;
  const scene = parseScene(await fs.readFile(path.join(dir, 'project', rel), 'utf8'));
  let scripts: ScriptBundle | null = null;
  if (m.scripts) {
    const code = m.scripts.code ?? (m.scripts.url ? await fs.readFile(path.join(dir, m.scripts.url), 'utf8') : null);
    if (code !== null) scripts = { id: m.scripts.buildId, code, components: (m.scripts.components ?? []) as ComponentDef[] };
  }
  let input = DEFAULT_INPUT_CONFIG;
  if (m.settings.input) input = parseInputConfig(m.settings.input).config;
  const tilesets: Record<string, TilesetDoc> = {};
  for (const a of m.assets) {
    if (!/\.tileset\.json$/i.test(a.path)) continue;
    try { tilesets[a.guid] = parseTileset(await fs.readFile(path.join(dir, 'project', a.path), 'utf8')); } catch { /* 图块集坏了：服务器上这张 Tilemap 没有碰撞 */ }
  }
  return {
    name: m.name, displayName: m.displayName, sceneRel: rel, scene, scripts, input,
    tables: (m.tables ?? null) as GameSpec['tables'], tilesets,
    gravity: m.settings.physics?.gravity,
    settings: netSettingsOf({ ...(m.multiplayer ?? {}), ...overrides }),
  };
}
