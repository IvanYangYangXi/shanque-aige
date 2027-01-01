import { translate, useText } from './i18n';
// 资源浏览器的资产管线部分（docs/06 第 4、5 节）：检查状态角标、筛选、批量操作、资源属性里的检查结果/预设/标签/动画/音频/产物/引用，
// 以及 3D 预览（旋转、线框、UV、骨骼）。
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three/webgpu';
import { createRenderer } from '@aige/runtime';
import type { ValidationItem } from '@aige/core';
import * as A from './actions';
import { toast, useStore, type AssetRecord } from './store';
import { assetUrl } from './viewport';

export type VStatus = 'pass' | 'warn' | 'fail' | 'unchecked';
export const vstatus = (a: AssetRecord): VStatus => (a.meta.validation?.status as VStatus | undefined) ?? 'unchecked';
const V_ICON: Record<VStatus, string> = { pass: '✓', warn: '!', fail: '✕', unchecked: '' };
const V_LABEL: Record<VStatus, string> = { pass: '通过', warn: '警告', fail: '不合格', unchecked: '未检查' };
const itemsOf = (a: AssetRecord): ValidationItem[] => (a.meta.validation?.items ?? []).map((i) => (typeof i === 'string' ? { code: 'legacy', level: 'warn' as const, message: i } : i));

/** 缩略图右上角的检查状态角标 */
export function VBadge({ a }: { a: AssetRecord }) {
  const tx = useText();
  const s = vstatus(a);
  if (s === 'unchecked' || (s === 'pass' && a.type === 'material')) return null;
  return <span className={'vbadge ' + s} title={tx.label(V_LABEL[s]) + (itemsOf(a).length ? '\n' + itemsOf(a).map((i) => '· ' + i.message).join('\n') : '')}>{V_ICON[s]}</span>;
}

export interface AssetFilter { status: '' | VStatus; source: string; tag: string; unused: boolean }
export const EMPTY_FILTER: AssetFilter = { status: '', source: '', tag: '', unused: false };

/** 全文：名称、路径、标签、生成提示词、原文件名、预设 */
export function matchText(a: AssetRecord, q: string): boolean {
  if (!q) return true;
  const hay = [a.path, a.meta.tags.join(' '), a.meta.source?.prompt ?? '', a.meta.source?.originalName ?? '', a.meta.preset ?? ''].join('\n').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

export function matchFilter(a: AssetRecord, f: AssetFilter, unused: Set<string> | null): boolean {
  if (f.status && vstatus(a) !== f.status) return false;
  if (f.source && a.meta.source?.kind !== f.source) return false;
  if (f.tag && !a.meta.tags.includes(f.tag)) return false;
  if (f.unused && unused && !unused.has(a.guid)) return false;
  return true;
}

/** 未使用资产（Core 扫描场景、配表、预制体、脚本、材质）；资产变化时重新取 */
export function useUnused(enabled: boolean): Set<string> | null {
  const assets = useStore((s) => s.assets);
  const [set, setSet] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (!enabled) { setSet(null); return; }
    let alive = true;
    A.getRpc().call<{ items: AssetRecord[] }>('asset.unused', {}).then((r) => alive && setSet(new Set(r.items.map((x) => x.guid)))).catch(() => {});
    return () => { alive = false; };
  }, [enabled, assets]);
  return set;
}

export function FilterBar({ f, setF }: { f: AssetFilter; setF: (f: AssetFilter) => void }) {
  const tx = useText();
  const assets = useStore((s) => s.assets);
  const tags = [...new Set(assets.flatMap((a) => a.meta.tags))].sort();
  return (
    <>
      <select value={f.status} title={tx('规范检查状态')} onChange={(e) => setF({ ...f, status: e.target.value as AssetFilter['status'] })}>
        <option value="">{tx('全部状态')}</option><option value="fail">{tx('✕ 不合格')}</option><option value="warn">{tx('! 警告')}</option><option value="pass">{tx('✓ 通过')}</option><option value="unchecked">{tx('未检查')}</option>
      </select>
      <select value={f.source} title={tx('来源')} onChange={(e) => setF({ ...f, source: e.target.value })}>
        <option value="">{tx('全部来源')}</option><option value="generated">{tx('生成')}</option><option value="imported">{tx('导入')}</option><option value="created">{tx('新建来源')}</option>
      </select>
      {tags.length > 0 && <select value={f.tag} title={tx('标签')} onChange={(e) => setF({ ...f, tag: e.target.value })}><option value="">{tx('全部标签')}</option>{tags.map((t) => <option key={t} value={t}>{t}</option>)}</select>}
      <label className="chk" title={tx('没有被场景、配表、预制体、脚本、材质引用的资产')}><input type="checkbox" checked={f.unused} onChange={(e) => setF({ ...f, unused: e.target.checked })} />{tx('仅显示未引用资源')}</label>
    </>
  );
}

/** 列表视图 */
export function AssetList({ list, sel, multi, onPick, onMenu, onDrag }: { list: AssetRecord[]; sel: string | null; multi: Set<string>; onPick: (a: AssetRecord, e: React.MouseEvent) => void; onMenu: (a: AssetRecord, e: React.MouseEvent) => void; onDrag: (a: AssetRecord, e: React.DragEvent) => void }) {
  const tx = useText();
  return (
    <table className="asset-table">
      <thead><tr><th>{tx('名称')}</th><th>{tx('类型')}</th><th>{tx('预设')}</th><th>{tx('检查')}</th><th>{tx('大小')}</th><th>{tx('标签')}</th><th>{tx('文件夹')}</th></tr></thead>
      <tbody>
        {list.map((a) => (
          <tr key={a.guid} className={(sel === a.guid || multi.has(a.guid) ? 'sel ' : '') + vstatus(a)} draggable onDragStart={(e) => onDrag(a, e)} onClick={(e) => onPick(a, e)} onContextMenu={(e) => onMenu(a, e)}>
            <td>{a.name}</td><td>{a.type}</td><td>{a.meta.preset ?? ''}</td><td title={itemsOf(a).map((i) => i.message).join('\n')}>{V_ICON[vstatus(a)]} {tx.label(V_LABEL[vstatus(a)])}</td>
            <td className="mono">{(a.size / 1024).toFixed(0)} KB</td><td>{a.meta.tags.join('、')}</td><td className="muted">{a.path.slice(0, a.path.lastIndexOf('/'))}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

async function ask(title: string, message: string, input: string): Promise<string | null> {
  return new Promise((resolve) => useStore.setState({ dialog: { title, message, input, resolve } }));
}

/** 批量操作：打标签、改预设并重新导入、移动、重新导入 */
export function BatchBar({ guids, clear }: { guids: string[]; clear: () => void }) {
  const tx = useText();
  if (guids.length < 2) return null;
  const run = async (fn: () => Promise<unknown>) => { try { await fn(); } catch (e) { toast((e as Error).message); } };
  return (
    <div className="batch-bar">
      <span>{tx('已选')} {guids.length} {tx('个')}</span>
      <button onClick={() => run(async () => { const t = await ask(tx('打标签'), tx('多个标签用逗号分开；前面加 - 表示去掉'), ''); if (!t) return; const parts = t.split(/[,，]/).map((x) => x.trim()).filter(Boolean); await A.getRpc().call('asset.tag', { items: guids, add: parts.filter((x) => !x.startsWith('-')), remove: parts.filter((x) => x.startsWith('-')).map((x) => x.slice(1)) }); })}>{tx('打标签…')}</button>
      <button onClick={() => run(async () => { const p = await ask(tx('改预设并重新导入'), tx('预设名：character / building / prop / tile / foliage / sprite / ui，留空表示去掉预设。导入设置会恢复成预设默认值（可撤销）'), ''); if (p === null) return; await A.getRpc().call('asset.reimport', { items: guids, preset: p.trim() || null, confirm: true }); })}>{tx('改预设…')}</button>
      <button onClick={() => run(() => A.getRpc().call('asset.reimport', { items: guids }))}>{tx('重新导入')}</button>
      <button onClick={() => run(async () => { const d = await ask(tx('移动到'), tx('目标文件夹，例如 assets/props'), 'assets/'); if (d) await A.moveItems(guids.map((g) => A.assetOf(g)?.path ?? g), d); })}>{tx('移动…')}</button>
      <button onClick={() => run(async () => { const r = await A.getRpc().call<{ file: string }>('asset.packExport', { items: guids }); toast(tx('已导出资源包：') + r.file); })}>{tx('导出资源包')}</button>
      <button className="mini" onClick={clear}>{tx('取消选择')}</button>
    </div>
  );
}

const PRESETS = ['', 'character', 'building', 'prop', 'tile', 'foliage', 'sprite', 'ui'];

/** 资源属性：规范检查、预设、标签、动画片段、音频、产物、引用了谁 */
export function PipelineSection({ a }: { a: AssetRecord }) {
  const tx = useText();
  const [uses, setUses] = useState<{ guid: string; path: string; via: string }[] | null>(null);
  const [preview, setPreview] = useState(false);
  useEffect(() => {
    setUses(null);
    A.getRpc().call<{ uses: { guid: string; path: string; via: string }[] }>('asset.refs', { guid: a.guid }).then((r) => setUses(r.uses)).catch(() => {});
  }, [a.guid, a.version]);
  const v = a.meta.validation;
  const items = itemsOf(a);
  const art = a.artifacts;
  const reimport = (preset?: string | null) => A.getRpc().call('asset.reimport', preset === undefined ? { items: [a.guid] } : { items: [a.guid], preset, confirm: true }).catch((e) => toast((e as Error).message));
  return (
    <>
      {a.type !== 'material' && <div className="comp">
        <div className="comp-title"><span>{tx('规范检查')} <span className={'vtext ' + vstatus(a)}>{V_ICON[vstatus(a)]} {tx.label(V_LABEL[vstatus(a)])}</span></span><button className="mini" onClick={() => reimport()}>{tx('重新导入')}</button></div>
        {items.map((i, k) => <div key={k} className={'vitem ' + i.level}>{i.level === 'fail' ? '✕' : '!'} {i.message}{i.fix && <div className="muted">{tx('可修复：')}{i.fix}</div>}</div>)}
        {v?.stats && <div className="muted mono small">{Object.entries(v.stats).filter(([, x]) => typeof x !== 'object').map(([k, x]) => k + '=' + String(x)).join(' · ')}</div>}
        {!v && <div className="muted">{tx('后台检查中…')}</div>}
        {(a.type === 'model' || a.type === 'texture') && <div className="field"><label>{tx('导入预设')}</label><select value={a.meta.preset ?? ''} onChange={(e) => reimport(e.target.value || null)}>{PRESETS.filter((p) => !p || (a.type === 'texture') === (p === 'sprite' || p === 'ui')).map((p) => <option key={p} value={p}>{p || tx('（无）')}</option>)}</select></div>}
      </div>}
      <div className="comp">
        <div className="comp-title"><span>{tx('标签')}</span></div>
        <input className="wide" defaultValue={a.meta.tags.join(', ')} key={a.version} placeholder={tx('逗号分开')} onBlur={(e) => { const t = e.target.value.split(/[,，]/).map((x) => x.trim()).filter(Boolean); if (t.join() !== a.meta.tags.join()) void A.updateMeta(a.guid, { tags: t }); }} />
        {a.meta.source?.prompt && <div className="muted">{tx('生成提示词：')}{a.meta.source?.prompt}</div>}
      </div>
      {a.meta.animations?.length ? <div className="comp"><div className="comp-title"><span>{tx('动画片段（')}{a.meta.animations.length}）</span></div>{a.meta.animations.map((c) => <div key={c.name} className="mono small">{c.name} <span className="muted">{c.duration}s · {c.channels} {tx('通道')}{c.original !== c.name ? ' ' + tx('· 原名') + ' ' + c.original : ''}</span></div>)}</div> : null}
      {a.type === 'audio' && <div className="comp">
        <div className="comp-title"><span>{tx('音频')}</span></div>
        <audio controls src={assetUrl(a)} style={{ width: '100%' }} />
        {a.meta.audio && <div className="muted">{a.meta.audio.duration}s · {a.meta.audio.channels === 1 ? tx('单声道') : a.meta.audio.channels + ' ' + tx('声道')} · {a.meta.audio.sampleRate} Hz · {a.meta.audio.codec}</div>}
      </div>}
      {(a.type === 'model' || a.type === 'texture') && <div className="comp">
        <div className="comp-title"><span>{tx('产物')}</span>{a.type === 'model' && <button className="mini" onClick={() => setPreview(true)}>{tx('3D 预览…')}</button>}</div>
        {!art ? <div className="muted">{tx('生成中（或尚未生成）；生成前直接使用源文件')}</div> : <>
          {art.lods?.length ? <div className="small">{tx('优化 glb：')}{art.lods.map((l, i) => 'LOD' + i + ' ' + l.triangles + ' ' + tx('面')).join(' · ')}</div> : null}
          {art.ktx2?.length ? <div className="small">KTX2（{art.ktx2[0]!.mode.toUpperCase()}）：{art.ktx2.map((k) => k.size).join(' / ')}</div> : null}
          {art.notes?.map((n) => <div key={n} className="muted small">{n}</div>)}
        </>}
      </div>}
      {uses && uses.length > 0 && <div className="comp"><div className="comp-title"><span>{tx('引用了')}</span></div>{uses.map((u) => <div key={u.via} className="small"><a onClick={() => A.selectAsset(u.guid)}>{u.path}</a> <span className="muted">（{u.via}）</span></div>)}</div>}
      {preview && <ModelPreview a={a} onClose={() => setPreview(false)} />}
    </>
  );
}

/** 3D 预览：拖动旋转、滚轮缩放；线框、UV、骨骼 */
export function ModelPreview({ a, onClose }: { a: AssetRecord; onClose: () => void }) {
  const tx = useText();
  const canvas = useRef<HTMLCanvasElement>(null);
  const uvCanvas = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState({ wire: false, uv: false, bones: true });
  const state = useRef<{ scene: THREE.Scene; helper: THREE.Object3D | null; inst: THREE.Object3D | null; wireMat: THREE.Material } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true, raf = 0;
    let renderer: THREE.WebGPURenderer | null = null;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#1d2026');
    scene.add(new THREE.HemisphereLight('#ffffff', '#444455', 2.2));
    const sun = new THREE.DirectionalLight('#ffffff', 2.5); sun.position.set(3, 5, 4); scene.add(sun);
    const cam = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
    const orbit = { yaw: 0.6, pitch: 0.35, dist: 4, target: new THREE.Vector3() };
    const wireMat = new THREE.MeshBasicNodeMaterial({ color: '#7fd1ff', wireframe: true });
    state.current = { scene, helper: null, inst: null, wireMat };
    (async () => {
      const r = await createRenderer(canvas.current!, {});
      renderer = r.renderer;
      if (!alive) { renderer.dispose(); return; }
      const lib = A.viewport()?.assets;
      if (!lib) throw new Error(tx('视口还没有初始化'));
      const tpl = await lib.model(a.guid);
      const inst = lib.instantiate(tpl);
      scene.add(inst);
      state.current!.inst = inst;
      const helper = new THREE.SkeletonHelper(inst);
      helper.visible = false;
      scene.add(helper);
      state.current!.helper = helper;
      const size = Math.max(...tpl.bounds.size, 0.1);
      orbit.dist = size * 2.2;
      orbit.target.set(...tpl.bounds.center);
      drawUv(inst, uvCanvas.current!);
      const loop = () => {
        if (!alive || !renderer) return;
        const c = canvas.current!;
        const w = c.clientWidth, h = c.clientHeight;
        renderer.setSize(w, h, false);
        cam.aspect = w / Math.max(1, h); cam.updateProjectionMatrix();
        cam.position.set(orbit.target.x + Math.cos(orbit.pitch) * Math.sin(orbit.yaw) * orbit.dist, orbit.target.y + Math.sin(orbit.pitch) * orbit.dist, orbit.target.z + Math.cos(orbit.pitch) * Math.cos(orbit.yaw) * orbit.dist);
        cam.lookAt(orbit.target);
        renderer.render(scene, cam);
        raf = requestAnimationFrame(loop);
      };
      loop();
    })().catch((e) => alive && setErr((e as Error).message));
    const c = canvas.current!;
    let drag: { x: number; y: number } | null = null;
    const down = (e: PointerEvent) => { drag = { x: e.clientX, y: e.clientY }; c.setPointerCapture(e.pointerId); };
    const move = (e: PointerEvent) => { if (!drag) return; orbit.yaw -= (e.clientX - drag.x) * 0.01; orbit.pitch = Math.max(-1.5, Math.min(1.5, orbit.pitch + (e.clientY - drag.y) * 0.01)); drag = { x: e.clientX, y: e.clientY }; };
    const up = () => { drag = null; };
    const wheel = (e: WheelEvent) => { e.preventDefault(); orbit.dist *= e.deltaY > 0 ? 1.1 : 0.9; };
    c.addEventListener('pointerdown', down); c.addEventListener('pointermove', move); c.addEventListener('pointerup', up); c.addEventListener('wheel', wheel, { passive: false });
    return () => { alive = false; cancelAnimationFrame(raf); renderer?.dispose(); wireMat.dispose(); c.removeEventListener('pointerdown', down); c.removeEventListener('pointermove', move); c.removeEventListener('pointerup', up); c.removeEventListener('wheel', wheel); };
  }, [a.guid, a.version]);
  useEffect(() => {
    const s = state.current;
    if (!s) return;
    s.scene.overrideMaterial = mode.wire ? s.wireMat : null;
    if (s.helper) s.helper.visible = mode.bones;
  }, [mode, state.current?.helper]);
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal preview3d" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">{tx('3D 预览 ·')} {a.name}<span className="grow" />
          <label className="chk"><input type="checkbox" checked={mode.wire} onChange={(e) => setMode({ ...mode, wire: e.target.checked })} />{tx('线框')}</label>
          <label className="chk"><input type="checkbox" checked={mode.uv} onChange={(e) => setMode({ ...mode, uv: e.target.checked })} />UV</label>
          <label className="chk"><input type="checkbox" checked={mode.bones} onChange={(e) => setMode({ ...mode, bones: e.target.checked })} />{tx('骨骼')}</label>
          <button className="mini" onClick={onClose}>{tx('关闭')}</button>
        </div>
        <div className="preview-body">
          <canvas ref={canvas} className="preview-canvas" />
          <canvas ref={uvCanvas} width={256} height={256} className="uv-canvas" style={{ display: mode.uv ? 'block' : 'none' }} title={tx('UV 展开（第一套 UV）')} />
          {err && <div className="problems">{err}</div>}
        </div>
        <div className="muted small">{tx('拖动旋转，滚轮缩放')}</div>
      </div>
    </div>
  );
}

function drawUv(root: THREE.Object3D, c: HTMLCanvasElement): void {
  const g = c.getContext('2d')!;
  g.fillStyle = '#15171b'; g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = '#3a3f48'; g.strokeRect(0.5, 0.5, c.width - 1, c.height - 1);
  g.strokeStyle = '#7fd1ff'; g.lineWidth = 0.5;
  let drawn = 0;
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || drawn > 20000) return;
    const uv = m.geometry.attributes.uv;
    if (!uv) return;
    const idx = m.geometry.index;
    const n = idx ? idx.count : uv.count;
    g.beginPath();
    for (let i = 0; i + 2 < n && drawn < 20000; i += 3, drawn++) {
      for (let k = 0; k <= 3; k++) {
        const vi = idx ? idx.getX(i + (k % 3)) : i + (k % 3);
        const x = uv.getX(vi) * c.width, y = (1 - uv.getY(vi)) * c.height;
        if (k === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
    }
    g.stroke();
  });
  if (!drawn) { g.fillStyle = '#888'; g.fillText(translate('模型没有 UV'), 8, 16); }
}