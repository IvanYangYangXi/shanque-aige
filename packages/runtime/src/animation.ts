// 动画（docs/04 第 9 节）：three 的 AnimationMixer + 动画图（逻辑在 @aige/core 的 AnimGraphState）。
// - 逻辑步（post-logic，60Hz）推进动画图：过渡、参数、事件、根运动；
// - 渲染同步（render-sync）按动画图给出的权重和时间设置 AnimationAction，mixer.update(0) 生成姿势。
// 片段来自模型文件（glTF animations / FBX animations）。
import * as THREE from 'three/webgpu';
import { AnimGraphState, defineSystem, getAnimGraph, type AnimationApi, type AnimGraphDef, type AnimParamValue, type SystemDef, type World } from '@aige/core';
import type { SceneView } from './scene-view';

interface AnimatorData { graph: string; clip: string; speed: number; rootMotion: boolean }
interface Tr { pos: [number, number, number]; rot: [number, number, number]; scale: [number, number, number] }

interface Rig {
  model: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  clips: Map<string, THREE.AnimationClip>;
  actions: Map<string, THREE.AnimationAction>;
  graph: AnimGraphState;
  key: string;
  root?: { node: THREE.Object3D; interp: Map<string, THREE.Interpolant>; rest: THREE.Vector3; last: { clip: string; time: number } | null };
}

export function createAnimationModule(view: SceneView, log?: (level: 'warn' | 'error', msg: string) => void): { logic: SystemDef; sync: SystemDef; api: AnimationApi; rigs: Map<string, Rig>; dispose(): void } {
  const rigs = new Map<string, Rig>();
  const pending = new Map<string, [string, AnimParamValue | null][]>();
  const listeners = new Set<(e: string, n: string) => void>();
  let world: World | null = null;
  const warned = new Set<string>();
  const warnOnce = (k: string, m: string) => { if (!warned.has(k)) { warned.add(k); log?.('warn', m); } };

  const resolve = (idOrName: string): string | null => {
    if (!world) return null;
    if (world.entities.has(idOrName)) return idOrName;
    for (const r of world.entities.values()) if (r.name === idOrName) return r.id;
    return null;
  };

  const ensure = (id: string, a: AnimatorData): Rig | null => {
    const key = a.graph + '|' + a.clip;
    const existing = rigs.get(id);
    const node = view.nodes.get(id)?.node;
    const model = node?.children.find((c) => c.userData.attachment === 'model');
    if (!model) return null;
    if (existing && existing.key === key && existing.model === model) return existing;
    if (existing) existing.mixer.stopAllAction();
    const clips = new Map<string, THREE.AnimationClip>();
    model.traverse((o) => { for (const c of o.animations ?? []) if (!clips.has(c.name)) clips.set(c.name || 'clip' + clips.size, c); });
    if (!clips.size) { warnOnce(id + ':noclip', '实体 ' + (world?.entities.get(id)?.name ?? id) + ' 的模型没有动画片段，Animator 不生效'); return null; }
    let def: AnimGraphDef | undefined = a.graph ? getAnimGraph(a.graph) : undefined;
    if (a.graph && !def) warnOnce(id + ':graph:' + a.graph, '动画图 ' + a.graph + ' 没有注册（脚本里用 defineAnimGraph 注册），先循环播放默认片段');
    if (!def) {
      const clip = a.clip && clips.has(a.clip) ? a.clip : [...clips.keys()][0]!;
      if (a.clip && !clips.has(a.clip)) warnOnce(id + ':clip:' + a.clip, '模型里没有片段 ' + a.clip + '，可用：' + [...clips.keys()].join('、'));
      def = { name: '_' + clip, initial: 'play', states: { play: { clip, loop: true } } };
    }
    for (const s of Object.values(def.states)) for (const c of [s.clip, ...(s.blend?.clips.map((x) => x.clip) ?? [])]) if (c && !clips.has(c)) warnOnce(id + ':miss:' + c, '动画图 ' + def.name + ' 引用的片段 ' + c + ' 在模型里不存在，可用：' + [...clips.keys()].join('、'));
    const mixer = new THREE.AnimationMixer(model);
    const graph = new AnimGraphState(def, (c) => clips.get(c)?.duration ?? 1);
    const rig: Rig = { model, mixer, clips, actions: new Map(), graph, key };
    for (const [n, v] of pending.get(id) ?? []) { try { if (v === null) graph.trigger(n); else graph.setParam(n, v); } catch (e) { warnOnce(id + ':p:' + n, (e as Error).message); } }
    pending.delete(id);
    rigs.set(id, rig);
    return rig;
  };

  const action = (rig: Rig, clip: string): THREE.AnimationAction | null => {
    let a = rig.actions.get(clip);
    if (!a) {
      const c = rig.clips.get(clip);
      if (!c) return null;
      a = rig.mixer.clipAction(c);
      a.play();
      a.paused = true; // 时间由动画图控制
      rig.actions.set(clip, a);
    }
    return a;
  };

  /** 根运动：找根骨骼的 position 轨道 */
  const rootTrack = (rig: Rig): Rig['root'] => {
    if (rig.root !== undefined) return rig.root;
    let best: { node: THREE.Object3D; name: string } | null = null;
    for (const c of rig.clips.values()) for (const t of c.tracks) {
      if (!t.name.endsWith('.position')) continue;
      const nodeName = t.name.slice(0, -'.position'.length);
      const node = rig.model.getObjectByName(nodeName);
      if (!node) continue;
      if (!best || /hips|root|pelvis/i.test(nodeName)) best = { node, name: nodeName };
      if (/hips|root|pelvis/i.test(nodeName)) break;
    }
    if (!best) { rig.root = undefined; return undefined; }
    const interp = new Map<string, THREE.Interpolant>();
    for (const [n, c] of rig.clips) { const t = c.tracks.find((x) => x.name === best!.name + '.position'); if (t) interp.set(n, (t as unknown as { createInterpolant(): THREE.Interpolant }).createInterpolant()); }
    rig.root = { node: best.node, interp, rest: best.node.position.clone(), last: null };
    return rig.root;
  };

  const sample = (i: THREE.Interpolant, t: number) => { const r = i.evaluate(t); return new THREE.Vector3(r[0], r[1], r[2]); };

  const logic = defineSystem({
    name: 'aige.animation',
    phase: 'post-logic',
    query: ['Animator', 'Model'],
    init(w) { world = w; },
    update({ world: w, entities, dt }) {
      world = w;
      for (const e of entities) {
        const a = e.get<AnimatorData>('Animator');
        const rig = ensure(e.id, a);
        if (!rig) continue;
        for (const ev of rig.graph.update(dt, a.speed)) for (const l of listeners) { try { l(e.id, ev); } catch (err) { log?.('error', '动画事件回调出错：' + ((err as Error).stack ?? err)); } }
        if (!a.rootMotion) continue;
        const rt = rootTrack(rig);
        if (!rt) { warnOnce(e.id + ':rm', '实体 ' + e.name + ' 开了根运动，但动画里没有根骨骼的位移轨道'); continue; }
        const ws = rig.graph.weights();
        const main = ws.reduce((m, x) => (x.weight > m.weight ? x : m), ws[0]!);
        const interp = main ? rt.interp.get(main.clip) : undefined;
        if (!main || !interp) { rt.last = null; continue; }
        if (rt.last && rt.last.clip === main.clip) {
          const dur = rig.clips.get(main.clip)!.duration;
          let d: THREE.Vector3;
          if (main.time >= rt.last.time) d = sample(interp, main.time).sub(sample(interp, rt.last.time));
          else d = sample(interp, dur).sub(sample(interp, rt.last.time)).add(sample(interp, main.time).sub(sample(interp, 0)));
          // 骨骼本地 → 世界：用父节点的世界矩阵（含导入缩放和实体旋转）
          const parent = rt.node.parent!;
          parent.updateWorldMatrix(true, false);
          d.applyMatrix3(new THREE.Matrix3().setFromMatrix4(parent.matrixWorld));
          const tr = e.get<Tr>('Transform');
          tr.pos = [tr.pos[0] + d.x, tr.pos[1], tr.pos[2] + d.z];
        }
        rt.last = { clip: main.clip, time: main.time };
      }
    },
  });

  const sync = defineSystem({
    name: 'aige.animation-pose',
    phase: 'render-sync',
    update() {
      for (const [id, rig] of rigs) {
        const ws = rig.graph.weights();
        const active = new Set<string>();
        for (const w of ws) {
          const act = action(rig, w.clip);
          if (!act) continue;
          active.add(w.clip);
          act.enabled = true;
          act.setEffectiveWeight(w.weight);
          act.time = w.time;
        }
        for (const [c, act] of rig.actions) if (!active.has(c)) act.setEffectiveWeight(0);
        rig.mixer.update(0);
        const a = world?.entities.get(id)?.components.get('Animator') as AnimatorData | undefined;
        if (a?.rootMotion && rig.root) { rig.root.node.position.x = rig.root.rest.x; rig.root.node.position.z = rig.root.rest.z; }
      }
    },
  });

  const withRig = (entity: string, fn: (r: Rig) => void, pend?: [string, AnimParamValue | null]) => {
    const id = resolve(entity);
    if (!id) throw new Error('实体不存在：' + entity);
    const r = rigs.get(id);
    if (r) fn(r);
    else if (pend) { const l = pending.get(id) ?? []; l.push(pend); pending.set(id, l); }
  };

  const api: AnimationApi = {
    setParam: (e, n, v) => withRig(e, (r) => r.graph.setParam(n, v), [n, v]),
    getParam: (e, n) => { const id = resolve(e); return id ? rigs.get(id)?.graph.getParam(n) ?? pending.get(id)?.findLast((x) => x[0] === n)?.[1] ?? undefined : undefined; },
    trigger: (e, n) => withRig(e, (r) => r.graph.trigger(n), [n, null]),
    play: (e, s, fade) => withRig(e, (r) => r.graph.play(s, fade ?? 0.2)),
    state: (e) => { const id = resolve(e); return (id && rigs.get(id)?.graph.current.state) || null; },
    onEvent: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    clips: (e) => { const id = resolve(e); return id ? [...(rigs.get(id)?.clips.keys() ?? [])] : []; },
  };

  return { logic, sync, api, rigs, dispose() { for (const r of rigs.values()) r.mixer.stopAllAction(); rigs.clear(); listeners.clear(); } };
}