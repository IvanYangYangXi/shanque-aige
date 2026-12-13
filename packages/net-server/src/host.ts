// 服务器上一个对局的世界（docs/15 第 2 节）：core World + Rapier 3D / 2D 物理 + 项目脚本，和无头模拟同一套运行时逻辑，不加载渲染。
// 一个进程里可以有多个对局：SDK 的模块级对象、运行时服务、2D 后端都是全局的，所以每次推进前 activate() 切到这个对局。
import { bindNet, getTwoDBackend, netAvatarSystem, headlessServices, NetContext, provideServices, setNavigationBackend, setTwoDBackend, World, type RuntimeServices, type SceneApi, type TwoDBackend, type Vec3 } from '@aige/core';
import { attach2D, createPhysicsSystem, initPhysics, ScriptHost, type TwoDRuntime } from '@aige/runtime/logic';
import { bindWorld } from '@aige/sdk/host';
import type { GameSpec } from './game';

export type LogFn = (level: 'info' | 'warn' | 'error', msg: string) => void;

export class MatchWorld {
  world!: World;
  ctx!: NetContext;
  private services!: RuntimeServices;
  private twoD: TwoDRuntime | null = null;
  private twoDBackend: TwoDBackend | null = null;
  private scripts: ScriptHost | null = null;
  scriptErrors = 0;

  private constructor(readonly spec: GameSpec, private log: LogFn) {}

  static async create(spec: GameSpec, seed: number, log: LogFn): Promise<MatchWorld> {
    const m = new MatchWorld(spec, log);
    const R = await initPhysics();
    const world = World.fromScene(spec.scene, seed);
    world.input.setConfig(spec.input);
    m.world = world;
    m.ctx = new NetContext(world, 'server', null, spec.settings);
    bindNet(world, m.ctx);
    const physics = createPhysicsSystem(R, { gravity: spec.gravity, onWarn: (msg) => log('warn', msg) });
    world.addSystem(physics);
    m.twoD = await attach2D(world, { doc: spec.scene, tilesets: (g) => (g ? spec.tilesets[g] : undefined), gravity: spec.gravity ? -spec.gravity[1] : undefined, log });
    m.twoDBackend = getTwoDBackend();
    const hl = headlessServices();
    const sceneApi: SceneApi = {
      current: () => spec.sceneRel,
      load: async (s) => { log('warn', '联机服务器暂不支持切换场景（scene.load ' + s + ' 被忽略）'); },
      teleport: (e, to) => {
        const h = world.find(e);
        const tr = h?.get<{ pos: number[] } | undefined>('Transform');
        if (!h || !tr) return false;
        const p = Array.isArray(to) ? to : world.find(to)?.get<{ pos: number[] }>('Transform')?.pos;
        if (!p) return false;
        physics.api.setPosition(h.id, [p[0]!, p[1]!, p[2]!] as Vec3);
        return true;
      },
      onLoaded: () => () => {},
    };
    m.services = { ...hl, physics: physics.api, scene: sceneApi };
    const restore = m.activate();
    try {
      if (spec.scripts) {
        m.scripts = new ScriptHost(world, {
          onError: (e) => { m.scriptErrors++; log('error', '脚本出错（' + e.system + '）：' + e.message); },
          onLog: (e) => { if (e.level === 'warn' || e.level === 'error') log(e.level, '[脚本] ' + e.msg); },
          onInfo: (level, msg) => log(level, msg),
        });
        m.scripts.load(spec.scripts);
      }
    } finally { restore(); }
    if (spec.settings.avatar) world.addSystem(netAvatarSystem(spec.settings.avatar));
    return m;
  }

  /** 切到这个对局（SDK 绑定、运行时服务、2D 后端），返回恢复函数 */
  activate(): () => void {
    bindWorld(this.world, { log: (level, args) => { if (level === 'warn' || level === 'error') this.log(level, '[脚本] ' + args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); } });
    const restoreServices = provideServices(this.services);
    setTwoDBackend(this.twoDBackend);
    setNavigationBackend(null);
    return () => { restoreServices(); setTwoDBackend(null); bindWorld(null); };
  }

  dispose(): void {
    const restore = this.activate();
    try { this.world.dispose(); this.scripts?.dispose(); } catch { /* 释放出错不影响其他对局 */ }
    finally { restore(); this.twoD?.dispose(); }
  }
}
