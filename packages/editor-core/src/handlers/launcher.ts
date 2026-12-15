// 后台（Core）状态和启动器信息（docs/05 第 12 节）：编辑器页面在 hello 里拿到启动器地址和 token，
// Core 停止后页面用它们调用启动器 /api/start 重新拉起 Core；core.info 给“帮助 → 后台状态”用。
import { ENGINE_VERSION } from '@aige/core';
import { engineFingerprint, launcherUrl, loadLauncherConfig } from '../launcher-config';
import type { Client, CoreServer, Method } from '../server';

export function launcherInfo(root: string): { url: string; projectUrl: string; port: number; token: string } | null {
  try {
    const cfg = loadLauncherConfig();
    return { url: launcherUrl(cfg.port), projectUrl: launcherUrl(cfg.port, root), port: cfg.port, token: cfg.token };
  } catch { return null; }
}

export function launcherHandlers(server: CoreServer, base: Record<string, Method>): Record<string, Method> {
  const build=engineFingerprint(server.opts.uiDir);
  const launcher=()=>{
    const cfg=launcherInfo(server.project.root);
    return cfg ? {...cfg,build} : null;
  };
  const info = (c: Client) => ({
    pid: server.pid, port: server.port, startedAt: server.startedAt, engineVersion: ENGINE_VERSION,
    idleExitSec: server.opts.idleExitSec ?? 0, editors: server.editors().length, role: c.role,
  });
  return {
    hello: async (params, c) => {
      const r = (await base.hello!(params, c)) as Record<string, unknown>;
      // 只给编辑器页面和工具发启动器 token（MCP 进程自己就能读 launcher.json）
      return { ...r, core: info(c), launcher: launcher() };
    },
    'core.info': async (_params, c) => ({ ...info(c), project: server.project.root, launcher: launcher() }),
  };
}
