import { DEFAULT_CHUNK_SIZE, terrainHeightRes } from '@aige/core';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { getRpc } from './actions';
import { toast } from './store';

const useDialog = create<{ source?: string | null }>(() => ({}));
export function openTerrainDialog(source: string | null = null) { useDialog.setState({ source }); }

export function TerrainDialog() {
  const source = useDialog(s => s.source);
  if (source === undefined) return null;
  return createPortal(<TerrainForm source={source} />, document.body);
}

function TerrainForm({ source }: { source: string | null }) {
  const [name, setName] = useState(source ? source.split('/').pop()!.replace(/\.scene\.json$/, '') + '_terrain' : '');
  const [nx, setX] = useState('4'), [nz, setZ] = useState('4'), [side, setSide] = useState(String(DEFAULT_CHUNK_SIZE));
  const resolution = terrainHeightRes(+side);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const valid = [nx, nz, side].every(v => Number.isSafeInteger(+v) && +v > 0) && +side >= 16 && +side <= 256;
  const close = () => useDialog.setState({ source: undefined });
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      await getRpc().call('scene.manage', { action: 'create', path: name.trim(), large: true,
        sourceScene: source ?? undefined, chunks: [+nx, +nz], chunkSize: +side });
      close();
      if (source) toast('已切换至地形副本，原场景已保留');
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return <div className="dialog-backdrop" onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape' && !busy) close(); }}>
    <form className="dialog terrain-form" role="dialog" onSubmit={e => { e.preventDefault(); void submit(); }}>
      <div className="dialog-title">{source ? '添加地形' : '新建地形场景'}</div>
      {source && <div className="dialog-msg">保留原场景，在副本中用地形替代默认地面。</div>}
      <label className="world-field">场景名<input autoFocus required pattern="[a-zA-Z0-9_\-]+" placeholder="英文、数字、短横线或下划线" value={name} onChange={e => setName(e.target.value)} /></label>
      <label className="world-field">横向地块数 X<input type="number" min="1" required value={nx} onChange={e => setX(e.target.value)} /></label>
      <label className="world-field">纵向地块数 Z<input type="number" min="1" required value={nz} onChange={e => setZ(e.target.value)} /></label>
      <label className="world-field">地块边长（米）<input type="number" min="16" max="256" required value={side} onChange={e => setSide(e.target.value)} /></label>
      <output>{valid ? (+nx * +side) + ' × ' + (+nz * +side) + ' 米 · ' + (+nx * +nz) + ' 块 · 自动 LOD' : '地块数量填正整数，边长 16～256 米'}</output>
      {valid && <small>每块高度网格 {resolution} × {resolution} · 每格 {Number((+side / (resolution - 1)).toFixed(3))} 米</small>}
      {error && <div role="alert" className="backend-err">{error}</div>}
      <div className="dialog-btns"><button type="button" disabled={busy} onClick={close}>取消</button>
        <button className="primary" disabled={busy || !valid}>{busy ? '创建中…' : '创建地形'}</button></div>
    </form>
  </div>;
}
