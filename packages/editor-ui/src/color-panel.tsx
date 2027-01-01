import { useText } from './i18n';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { bounded, fromHSV, toHSV, type HSV } from './input-values';
import { NumberInput } from './number-input';

interface Props {
  anchor: DOMRect;
  value: string;
  preview?: (hex?: string) => void;
  close: (hex?: string) => void;
}
const bytes = (hex:string)=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
const spectrum = 'linear-gradient(90deg,red,yellow,lime,cyan,blue,magenta,red)';
const Dropper = (window as Window & { EyeDropper?: new()=>{open():Promise<{sRGBHex:string}>} }).EyeDropper;

export function ColorPanel({anchor,value,preview,close}:Props) {
  const tx = useText();
  const dialog = useRef<HTMLDialogElement>(null);
  const [saved,setSaved] = useState(()=>toHSV(value));
  const [draft,setDraft] = useState<{index:number; color:HSV} | null>(null);
  const [hexText,setHexText] = useState<string | null>(null);
  const hsv = draft?.color ?? saved;
  const hex = fromHSV(hsv);
  const rgb = bytes(hex);
  useLayoutEffect(()=>{
    const el = dialog.current!;
    el.showModal();
    const place = ()=>{
      const w=el.offsetWidth, h=el.offsetHeight;
      const x = anchor.left>w+16 ? anchor.left-w-8 : anchor.right+8;
      el.style.left = Math.max(6,Math.min(x,innerWidth-w-6))+'px';
      el.style.top = Math.max(6,Math.min(anchor.top-h/2,innerHeight-h-6))+'px';
    };
    place();
    window.addEventListener('resize',place);
    return ()=>{window.removeEventListener('resize',place); el.close();};
  },[anchor]);

  const change = (color:HSV,index?:number)=>{
    setHexText(null);
    if (index===undefined) { setSaved(color); setDraft(null); }
    else setDraft({index,color});
    preview?.(fromHSV(color));
  };
  const parse = (s:string):HSV=>{
    const next=toHSV(s);
    if (!next[1]) next[0]=saved[0];
    if (!next[2]) next[1]=saved[1];
    return next;
  };
  const pick = (e:React.PointerEvent<HTMLDivElement>)=>{
    const r=e.currentTarget.getBoundingClientRect();
    const x=bounded((e.clientX-r.left)/r.width,0,1);
    const y=bounded((e.clientY-r.top)/r.height,0,1);
    change([saved[0],x*100,(1-y)*100]);
  };
  const channels = [...hsv,...rgb];
  const baseChannels = [...saved,...bytes(fromHSV(saved))];
  const channelColor = (i:number,n:number):HSV=>{
    if(i<3) return saved.with(i,n) as HSV;
    return parse('#'+rgb.with(i-3,n).map(c=>c.toString(16).padStart(2,'0')).join(''));
  };
  const tracks = [spectrum,
    'linear-gradient(90deg,#fff,hsl('+hsv[0]+' 100% 50%))',
    'linear-gradient(90deg,#000,'+fromHSV([hsv[0],hsv[1],100])+')',
    ...[0,1,2].map(i=>'linear-gradient(90deg,rgb('+rgb.with(i,0)+'),rgb('+rgb.with(i,255)+'))')];
  const channel = (name:string,i:number,max:number)=>{
    const n=(draft?.index===i ? baseChannels : channels)[i]!;
    return <div className="picker-channel" key={name}>
      <b>{name[0]}</b>
      <NumberInput min={0} max={max} integer={i>=3} label={name} step={1} value={+n.toFixed(2)}
        track={tracks[i]} onPreview={v=>v===undefined ? change(saved) : change(channelColor(i,v),i)}
        onCommit={v=>change(channelColor(i,v))}/>
    </div>;
  };
  const readHex = (s:string)=>{
    const raw=s.trim().replace(/^#/,'');
    if (/^[a-f\d]{6}$/i.test(raw)) change(parse('#'+raw));
    else setHexText(null);
  };
  return createPortal(<dialog ref={dialog} className="color-panel" aria-label={tx('选择颜色')}
    onCancel={e=>{e.preventDefault();close();}} onKeyDown={e=>e.stopPropagation()}
    onClick={e=>e.stopPropagation()} onPointerDown={e=>e.stopPropagation()}>
    <header><strong>{tx('选择颜色')}</strong>
      <div className="picker-sample"><button type="button" style={{background:value}} title={tx('恢复原色')} onClick={()=>change(toHSV(value))}/>
        <i style={{background:hex}} title={tx('当前颜色')}/></div>
      <span>{tx('原色 / 当前')}</span>
    </header>
    <div className="picker-map">
    <div className="picker-plane" aria-label={tx('饱和度与明度')} style={{backgroundColor:'hsl('+hsv[0]+' 100% 50%)'}}
      onPointerDown={e=>{if(e.button===0){e.currentTarget.setPointerCapture(e.pointerId);pick(e);}}}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))pick(e);}}>
      <i style={{left:hsv[1]+'%',top:(100-hsv[2])+'%'}}/>
    </div>
    <input className="picker-hue" type="range" min={0} max={360} step={1} value={hsv[0]}
      aria-label={tx('色相带')} style={{background:spectrum.replace('90deg','180deg')}}
      onChange={e=>change([+e.target.value,saved[1],saved[2]])}/>
    </div>
    <div className="picker-channels">
      <div>{channel(tx('H 色相 °'),0,360)}{channel(tx('S 饱和度 %'),1,100)}{channel(tx('V 明度 %'),2,100)}</div>
      <div>{channel(tx('R 红'),3,255)}{channel(tx('G 绿'),4,255)}{channel(tx('B 蓝'),5,255)}</div>
    </div>
    <footer>
      {Dropper && <button type="button" title={tx('吸取屏幕颜色')} onClick={async()=>{
        try { const result=await new Dropper().open(); if(dialog.current)change(parse(result.sRGBHex)); }
        catch { /* 取消吸色时保留选择。 */ }
      }}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m14 6 4-4a3 3 0 0 1 4 4l-4 4m-6-6 8 8m-4-2L6 20l-4 2 2-5L14 7"/></svg></button>}
      <label>HEX <input className="mono" aria-label="HEX" value={hexText??hex} onFocus={e=>e.target.select()}
        onChange={e=>setHexText(e.target.value)} onBlur={e=>{if(hexText!==null)readHex(e.target.value);}}
        onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}/></label>
      <button type="button" onClick={()=>close()}>{tx('取消')}</button>
      <button type="button" className="primary" onClick={()=>close(hex)}>{tx('确定')}</button>
    </footer>
  </dialog>,document.body);
}
