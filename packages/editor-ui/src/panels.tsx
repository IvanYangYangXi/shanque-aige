import { historyLabel } from './display-messages';
import { useText } from './i18n';
import { NumberInput } from './number-input';
import { ColorPanel } from './color-panel';
export { NumberInput };
export { AnimationDock } from './sequencer';
import { CurvePanel } from './curve-panel';
import { ExtInspector, inspectorReplaces } from './extensions';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getComponentDef, listComponentDefs, type EntityData, type FieldDef } from '@aige/core';
import * as A from './actions';
import { AssetPicker, ModelSlots, RoadSlots } from './assets-panel';
import { SkyLightEditor } from './sky-panel';
import { useStore, set } from './store';
import { PrefabInfo, RowRefPicker } from './tables-panel';
import { SpriteClipsField } from './sprite-anim-editor';

// ---------------- 大纲（见 outliner.tsx） ----------------
export { Outliner as Hierarchy } from './outliner';

// ---------------- Details（只显示选中实例的参数） ----------------
export function Details() {
  const tx = useText();
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  useStore((s) => s.componentsVersion); // 脚本里的组件定义变了要重新渲染
  if (selection.length === 0) return <div className="panel"><div className="panel-title">{tx('详情')}</div><div className="empty">{tx('在视口或层级里选中一个实体')}</div></div>;
  if (selection.length > 1) return <div className="panel"><div className="panel-title">{tx('详情')}</div><div className="empty">{tx('已选中')} {selection.length} {tx('个实体')}</div></div>;
  const e = doc?.entities.find((x) => x.id === selection[0]);
  if (!e) return null;
  const missing = listComponentDefs().filter((d) => !(d.name in e.components));
  return (
    <div className="panel">
      <div className="panel-title">{tx('详情')}</div>
      <div className="details">
        <div className="field"><label>{tx('名称')}</label><TextInput value={e.name} onCommit={(v) => A.rename(e.id, v)} /></div>
        <div className="field"><label>ID</label><span className="mono muted sel-text">{e.id}</span></div>
        <PrefabInfo entity={e} />
        {e.components.Transform ? <button className="add" onClick={() => { openAnimation(); if (!e.components.KeyframeMotion) void A.addComponent(e.id,'KeyframeMotion'); }}>{e.components.KeyframeMotion ? tx('打开动画编辑器') : tx('＋ 关键帧动画')}</button> : null}
        {Object.entries(e.components).map(([name, data]) => <ComponentBox key={name} entity={e} name={name} data={data as Record<string, unknown>} />)}
        <select className="add" value="" onChange={(ev) => { if (ev.target.value) void A.addComponent(e.id, ev.target.value); }}>
          <option value="">{tx('+ 添加组件')}</option>
          {missing.map((d) => <option key={d.name} value={d.name}>{d.builtin ? tx.label(d.label) : d.label}（{d.name}）{d.builtin ? '' : ' ' + tx('· 脚本')}</option>)}
        </select>
      </div>
    </div>
  );
}

function ComponentBox({ entity, name, data }: { entity: EntityData; name: string; data: Record<string, unknown> }) {
  const tx = useText();
  const def = getComponentDef(name);
  const [open, setOpen] = useState(true);
  return (
    <div className="comp">
      <div className="comp-title" onClick={() => setOpen(!open)}>
        <span title={def?.source ? tx('定义在') + ' ' + def.source + (def.line ? ':' + def.line : '') : undefined}>{open ? '▾' : '▸'} {def?.builtin ? tx.label(def.label) : def?.label ?? name}{def && !def.builtin && <span className="muted mono"> · {def.source ?? tx('脚本')}</span>}{!def && <span className="muted"> {tx('· 未定义的组件')}</span>}</span>
        {name !== 'Transform' && <button className="x" title={tx('移除组件')} onClick={(ev) => { ev.stopPropagation(); void A.removeComponent(entity.id, name); }}>×</button>}
      </div>
      {open && <ExtInspector entity={entity} name={name} data={data} />}
      {open && inspectorReplaces(name) ? null : open && name === 'KeyframeMotion' ?
        <button className="add" onClick={openAnimation}>{tx('编辑关键帧 → 动画')}</button>
        : open && name === 'PostProcessVolume' && def ? <PostPanel id={entity.id} data={data} />
        : open && name === 'Camera' && def ? <LensPanel id={entity.id} data={data} />
        : open && name === 'SkyLight' && def ? <SkyLightEditor entity={entity} data={data} /> : open && (def
        ? <>
          {def.order.filter((k) => !(name === 'Model' && k === 'slots')
            && !((name==='Spline'||name==='RoadJunction') && (k==='material'||k==='edgeMaterial'))
            && !(name==='RoadJunction' && ['ports','shape'].includes(k))
            && !(name==='Spline' && (['points','roll','incoming','outgoing','startJunction','endJunction','startPort','endPort'].includes(k) ||
              (!data.road && ['width','material','worldUV','startWidth','endWidth'].includes(k))))).map((k) => <FieldEditor key={k} builtin={def.builtin} binding={[entity.id,name+'.'+k]} label={def.builtin ? tx.label(def.fields[k]!.label ?? k) : def.fields[k]!.label ?? k} def={def.fields[k]!} value={data?.[k] ?? def.fields[k]!.default}
            onCommit={(v) => A.setPath(entity.id, 'components.' + name + '.' + k, v)}
            onPreview={(v) => A.previewEntity(entity.id, 'components.' + name + '.' + k, v)} />)}
          {(name==='RoadJunction' || (name==='Spline' && !!data.road)) && <RoadSlots id={entity.id} name={name} data={data}/>}
          {(name==='Spline'||name==='RoadJunction') && <CurvePanel key={entity.id} id={entity.id} name={name} data={data}/>}
          {name==='AudioSource' && <>
            <button className="add" onClick={openAnimation}>{tx('在动画面板编排音频')}</button>
            <div className="muted">{tx('绑定序列片段后，由序列接管播放。3D 音源跟随对象，参考距离内音量不衰减。')}</div>
          </>}
          {name === 'Model' && <ModelSlots entity={entity} data={data} />}
          {name === 'SpriteAnimator' && <div className="field"><label>{tx('动画编辑')}</label><SpriteClipsField entity={entity.id} value={data?.clips} /></div>}
        </>
        : <pre className="mono raw">{JSON.stringify(data, null, 2)}</pre>)}
    </div>
  );
}

function LensPanel({id,data}:{id:string;data:Record<string,unknown>}) {
  const tx = useText();
  const active = useStore(s=>s.pilotId===id);
  const playing = useStore(s=>s.playing);
  const fields = getComponentDef('Camera')!.fields;
  const sensor = Number(data.sensorHeight ?? 24);
  const live=useStore(s=>s.sequenceFields?.id===id?s.sequenceFields:undefined);
  const fov = Number(live?.values['Camera.fov']??data.fov??50);
  const focal = sensor / (2*Math.tan(fov*Math.PI/360));
  const setLens = (mm:number,h=sensor) => {
    const angle = Math.atan(h/(2*Math.max(.01,mm)))*360/Math.PI;
    if(live && h===sensor){live.write('Camera.fov',angle);return;}
    void A.edit('调整相机镜头',[{op:'update',id,set:{
      'components.Camera.sensorHeight':h,'components.Camera.fov':Math.min(175,Math.max(.1,angle))
    }}]);
  };
  return <>
    {!playing && <button className="add" onClick={()=>{
      const v = A.viewport();
      if (active) v?.switchCamera(null);
      else { v?.setCameraPreset('3d'); v?.switchCamera(id); }
    }}>{active?tx('退出相机视角'):tx('切到此相机视角')}</button>}
    <div className="field"><label>{tx('焦距（mm）')}</label><NumberInput min={sensor/(2*Math.tan(175*Math.PI/360))} max={sensor/(2*Math.tan(.1*Math.PI/360))} value={focal} step={.1} onCommit={v=>setLens(v)}/></div>
    <div className="lens-presets">{[18,24,35,50,85,135].map(mm=><button key={mm} onClick={()=>setLens(mm)}>{mm}</button>)}</div>
    {['sensorHeight','fov','near','far','main'].map(k=><FieldEditor key={k} binding={[id,'Camera.'+k]} label={tx.label(fields[k]!.label!)} def={fields[k]!}
      value={data[k]??fields[k]!.default} onCommit={v=>k==='sensorHeight'?setLens(focal,Number(v)):A.setPath(id,'components.Camera.'+k,v)}/>)}
  </>;
}

function PostPanel({id,data}:{id:string;data:Record<string,unknown>}) {
  const tx = useText();
  const fields = getComponentDef('PostProcessVolume')!.fields;
  const value = (k:string) => data[k] ?? fields[k]!.default;
  const num = (k:string) => Number(value(k));
  const field = (k:string) => <FieldEditor key={k} binding={[id,'PostProcessVolume.'+k]} label={tx.label(fields[k]!.label!)} def={fields[k]!} value={value(k)}
    onCommit={v=>A.setPath(id,'components.PostProcessVolume.'+k,v)}
    onPreview={v=>A.previewEntity(id,'components.PostProcessVolume.'+k,v)}/>;
  const curve = Array.from({length:129},(_,i)=>{
    const x = Math.max(0,Math.min(1,(i/128*num('white')-num('black'))/(num('white')-num('black'))));
    const a = x**(num('toe')*num('slope'));
    const y = a/(a+.18*(1-x)**(num('shoulder')*num('slope')));
    return [i*2,100-100*y].join(',');
  }).join(' ');
  return <div className="post-panel">
    {['enabled','unbound','priority','weight',...(value('unbound')?[]:['radius'])].map(field)}
    <details open><summary>{tx('画面叠加')}</summary>
      {['overlayOnly','overlayColor','overlayOpacity'].map(field)}
    </details>
    <details open><summary>{tx('全局调色')}</summary>
      {['exposure','temperature','tint','saturation','contrast','gamma','lift','gain','vignette'].map(field)}
    </details>
    <details><summary>{tx('阴影 · 中间调 · 高光')}</summary>{['shadows','midtones','highlights'].map(field)}</details>
    <details open><summary>{tx('色调映射曲线')}</summary>{field('tone')}
      {value('tone')==='自定义' && <>
        <svg viewBox="0 0 256 100" aria-label={tx('色调映射曲线')}>
          <path d="M0 25H256 M0 50H256 M0 75H256 M64 0V100 M128 0V100 M192 0V100 M0 100L256 0" stroke="#374353"/>
          <polyline points={curve} fill="none" stroke="#ffc66c" strokeWidth="2"/>
        </svg>
        {['slope','toe','shoulder','black','white'].map(field)}
      </>}
    </details>
    <details open><summary>{tx('后处理材质')}</summary>
      <div className="field"><label>{tx('后处理材质')}</label><AssetPicker post kind="material" value={value('material') as string|null}
        onCommit={guid=>void A.setPath(id,'components.PostProcessVolume.material',guid)}/></div>
      {field('materialWeight')}
      {value('material') ? <button onClick={()=>A.selectAsset(String(value('material')))}>{tx('编辑所选材质')}</button> : null}
      <button onClick={()=>void A.createMaterial('PostEffect',undefined,guid=>void A.setPath(id,'components.PostProcessVolume.material',guid),true)}>{tx('＋ 新建并应用后处理材质')}</button>
      <div className="muted">{tx('在资源浏览器中编辑材质，母材质需为「后处理」。')}</div>
    </details>
  </div>;
}

export function FieldEditor({ label, def, value, onCommit, onPreview, binding, builtin = true }: { builtin?: boolean; binding?:[string,string]; label: string; def: FieldDef; value: unknown; onCommit: (v: unknown) => void; onPreview?: (v: unknown) => void }) {
  const tx = useText();
  const live=useStore(s=>binding && s.sequenceFields?.id===binding[0]?s.sequenceFields:undefined);
  const path=binding?.[1];
  const animated=path && live && Object.hasOwn(live.values,path);
  if(animated){
    value=live.values[path];
    onCommit=v=>live.write(path,v);
  }
  let input;
  switch (def.kind) {
    case 'number': input = <NumberInput value={value as number} label={label} min={def.min} max={def.max} step={def.step} onPreview={animated ? undefined : onPreview} onCommit={onCommit} />; break;
    case 'vec2': {
      const v = (value as number[]) ?? [0, 0];
      input = <div className="vec2">{[0, 1].map((i) => <NumberInput key={i} step={def.step} min={def.min} max={def.max} axis={'XY'[i]} value={v[i]!} onPreview={onPreview && !animated ? n=>onPreview(n===undefined ? undefined : v.with(i,n)) : undefined} onCommit={(n) => { const nv = [...v]; nv[i] = n; onCommit(nv); }} />)}</div>;
      break;
    }
    case 'vec3': {
      const v = (value as number[]) ?? [0, 0, 0];
      input = <div className="vec3">{[0, 1, 2].map((i) => <NumberInput key={i} step={def.step} min={def.min} max={def.max} axis={'XYZ'[i]} value={v[i]!} onPreview={onPreview && !animated ? n=>onPreview(n===undefined ? undefined : v.with(i,n)) : undefined} onCommit={(n) => { const nv = [...v]; nv[i] = n; onCommit(nv); }} />)}</div>;
      break;
    }
    case 'entityRef': input = <TextInput value={(value as string | null) ?? ''} onCommit={(v) => onCommit(v === '' ? null : v)} />; break;
    case 'bool': input = <input type="checkbox" checked={!!value} onChange={(ev) => onCommit(ev.target.checked)} />; break;
    case 'enum': input = <select value={String(value)} onChange={(ev) => onCommit(ev.target.value)}>{def.options!.map((o) => <option key={o} value={o}>{builtin ? tx.label(o) : o}</option>)}</select>; break;
    case 'color': input = <ColorInput value={String(value ?? '#ffffff')} onCommit={onCommit} onPreview={onPreview} />; break;
    case 'assetMap': input = <span className="muted">{Object.keys((value as object) ?? {}).length} {tx('项')}</span>; break;
    case 'spriteclips': input = <span className="muted" title={JSON.stringify(value)}>{((value as unknown[]) ?? []).length} {tx('个片段（点下面的“编辑动画…”）')}</span>; break;
    case 'vec3list': input = <span className="muted" title={tx('拖动控制点调整形状。样条和多边形可按住 Ctrl 点击地面追加点')}>{((value as unknown[]) ?? []).length} {tx('个点（在视口里拖动）')}</span>; break;
    case 'assetRef': input = <AssetPicker kind={def.assetKind!} value={(value as string | null) ?? null} onCommit={onCommit} />; break;
    case 'rowRef': input = <RowRefPicker def={def} value={(value as string | null) ?? null} onCommit={onCommit} />; break;
    default: input = <TextInput value={String(value ?? '')} onCommit={onCommit} />;
  }
  return <div className="field" title={builtin && def.description ? tx.label(def.description) : def.description}><label>{label}</label>{input}{animated && <button className="field-key" title={tx('写入当前帧 ·') + ' '+label}
    onClick={()=>{if(typeof value==='number')live.write(path,value);else {const v=A.viewport();if(v?.motionPreview)v.motionPreview.commit?.(v.motionPreview.key);}}}>◆</button>}</div>;
}

export function TextInput({ value, onCommit, placeholder }: { value: string; onCommit: (v: string) => void; placeholder?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return <input value={text} placeholder={placeholder} onChange={(ev) => setText(ev.target.value)} onBlur={() => { if (text !== value) onCommit(text); }} onKeyDown={(ev) => { if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur(); }} />;
}

/**
 * 颜色：拖动选择器时（input 事件）实时预览，不写盘；关闭选择器时（change 事件）才提交一次，进撤销历史。
 * 预览值和原值相同时撤回预览。
 */
export function ColorInput({ value, onCommit, onPreview }: { value: string; onCommit: (v: string) => void; onPreview?: (v: unknown) => void }) {
  const tx = useText();
  const ref = useRef<HTMLInputElement>(null);
  const [live, setLive] = useState<string | null>(null);
  const cb = useRef({ value, onCommit, onPreview });
  cb.current = { value, onCommit, onPreview };
  useEffect(() => {
    const el = ref.current!;
    const onInput = () => { setLive(el.value); cb.current.onPreview?.(el.value); };
    const onChange = () => {
      setLive(null);
      if (el.value !== cb.current.value) cb.current.onCommit(el.value);
      else cb.current.onPreview?.(undefined);
    };
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    return () => { el.removeEventListener('input', onInput); el.removeEventListener('change', onChange); };
  }, []);
  useEffect(() => { if (ref.current && live === null) ref.current.value = value; }, [value, live]);
  const [anchor,setAnchor] = useState<DOMRect | null>(null);
  return <span className="color">
    <input ref={ref} type="color" aria-label={tx('选择颜色')} defaultValue={value}
      onClick={e=>{e.preventDefault(); setAnchor(e.currentTarget.getBoundingClientRect());}}/>
    <span className="mono">{live ?? value}</span>
    {anchor && <ColorPanel anchor={anchor} value={value} preview={onPreview} close={hex=>{
      setAnchor(null);
      if (hex && hex!==value.toLowerCase()) onCommit(hex);
      else onPreview?.(undefined);
    }}/>}
  </span>;
}

// ---------------- 撤销历史 / 日志 / 问题 ----------------
export function HistoryPanel() {
  const tx = useText();
  const history = useStore((s) => s.history);
  const items = [...history].reverse();
  return (
    <div className="list">
      {items.length === 0 && <div className="empty">{tx('还没有操作')}</div>}
      {items.map((t) => (
        <div key={t.id} className={'row hist' + (t.undone ? ' undone' : '')}>
          <span className={'badge ' + t.source}>{t.source === 'ai' ? 'AI' : t.source === 'external' ? tx('外部') : tx('你')}</span>
          <span className="name" title={t.label}>{t.source === 'user' ? historyLabel(t.label, tx) : t.label}</span>
          <span className="muted mono">{t.id} · {t.count}</span>
          {t.undone
            ? <button onClick={() => A.redo(t.id)}>{tx('重做到此')}</button>
            : <button onClick={() => A.undo(t.id)}>{tx('撤销到此')}</button>}
        </div>
      ))}
    </div>
  );
}

export function LogsPanel() {
  const tx = useText();
  const logs = useStore((s) => s.logs);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [logs]);
  return (
    <div className="list logs">
      <div className="log-tools"><button onClick={() => set({ logs: [] })}>{tx('清空')}</button></div>
      {logs.map((l) => (
        <div key={l.seq + l.at} className={'log ' + l.level}><span className="muted mono">{l.at.slice(11, 19)}</span> <span className="muted">[{l.source}]</span> {l.file && <span className="mono loc">{l.file}:{l.line}{l.col ? ':' + l.col : ''}</span>} {l.msg}{l.count && l.count > 1 ? <span className="muted">（×{l.count}）</span> : null}</div>
      ))}
      <div ref={end} />
    </div>
  );
}

export function ProblemsPanel() {
  const tx = useText();
  const problems = useStore((s) => s.problems);
  return (
    <div className="list">
      {problems.length === 0 && <div className="empty">{tx('没有问题')}</div>}
      {problems.map((p) => (
        <div key={p.file + p.kind} className="row problem">
          <span className="badge external">{p.kind}</span>
          <span className="name">{p.file}：{p.message}</span>
          {p.kind === 'conflict' && <>
            <button onClick={() => A.resolveConflict(p.file, 'disk')}>{tx('保留磁盘版本')}</button>
            <button onClick={() => A.resolveConflict(p.file, 'memory')}>{tx('保留编辑器版本')}</button>
          </>}
        </div>
      ))}
    </div>
  );
}

function openAnimation() {
  set({bottomTab:'animation', narrowTab:'animation'});
}
