import type { Particle } from '../src/index';

/** Perspective camera in a Y-up scene. Sprites are additive, so no depth sort is required. */
export function createPreview(canvas:HTMLCanvasElement) {
  const g=canvas.getContext('2d')!;
  let yaw=.57,pitch=.32,distance=7.6,target=1.48,grid=true,auto=false;
  let grab:{id:number;x:number;y:number;pan:boolean}|undefined;
  const glow=new Map<string,HTMLCanvasElement>();
  function texture(color:string){
    let t=glow.get(color);
    if(!t){
      t=document.createElement('canvas');t.width=t.height=48;
      const ctx=t.getContext('2d')!,f=ctx.createRadialGradient(24,24,0,24,24,24);
      f.addColorStop(0,'white');f.addColorStop(.115,color);f.addColorStop(.25,color+'88');f.addColorStop(.57,color+'24');f.addColorStop(1,color+'00');
      ctx.fillStyle=f;ctx.fillRect(0,0,48,48);
      if(glow.size>=512)glow.delete(glow.keys().next().value!);
      glow.set(color,t);
    }
    return t;
  }
  let dirty=true;
  function home(){yaw=.57;pitch=.32;distance=7.6;target=1.48;dirty=true;}
  canvas.onpointerdown=e=>{
    grab={id:e.pointerId,x:e.clientX,y:e.clientY,pan:e.shiftKey||e.button===2};
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove=e=>{
    if(!grab||grab.id!==e.pointerId)return;
    if(grab.pan)target=Math.min(45,Math.max(-45,target+(e.clientY-grab.y)*distance/450));
    else{yaw-=(e.clientX-grab.x)*.008;pitch=Math.min(1.55,Math.max(-1.45,pitch+(e.clientY-grab.y)*.007));}
    grab.x=e.clientX;grab.y=e.clientY;dirty=true;
  };
  canvas.onlostpointercapture=()=>{grab=undefined;};
  canvas.oncontextmenu=e=>e.preventDefault();
  canvas.addEventListener('wheel',e=>{e.preventDefault();distance=Math.min(110,Math.max(.75,distance*Math.exp(e.deltaY*.001)));dirty=true;},{passive:false});
  function draw(particles:readonly Readonly<Particle>[],elapsed:number,solo:number,changed:boolean){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(w<2||h<2)return;
    const dpr=Math.min(2,window.devicePixelRatio||1);
    if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){
      canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);dirty=true;
    }
    if(!changed&&!auto&&!dirty)return;
    dirty=false;
    if(auto&&!grab)yaw+=elapsed*.21;
    const cy=Math.cos(yaw),sy=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch),zoom=Math.min(w*1.36,h*1.49);
    g.setTransform(dpr,0,0,dpr,0,0);g.globalAlpha=1;g.globalCompositeOperation='source-over';
    const bg=g.createRadialGradient(w*.5,h*.55,0,w*.5,h*.55,Math.hypot(w,h)*.56);
    bg.addColorStop(0,'#14273d');bg.addColorStop(.52,'#0b1524');bg.addColorStop(1,'#070c14');
    g.fillStyle=bg;g.fillRect(0,0,w,h);
    function project(x:number,y:number,z:number){
      const a=x*sy+z*cy,b=y-target,d=distance-a*cp-b*sp;
      if(d<.08)return;
      const k=zoom/d;
      return {x:w*.5+(x*cy-z*sy)*k,y:h*.5-(b*cp-a*sp)*k,k};
    }
    function line(x:number,y:number,z:number,xx:number,yy:number,zz:number,color:string){
      const a=project(x,y,z),b=project(xx,yy,zz);if(!a||!b)return;
      g.strokeStyle=color;g.beginPath();g.moveTo(a.x,a.y);g.lineTo(b.x,b.y);g.stroke();
    }
    if(grid){
      g.lineWidth=.8;
      for(let i=-16;i<=16;i++){
        const c=i===0?'#5985a166':i%2===0?'#50769544':'#42628428';
        for(let j=-8;j<8;j++){line(i/2,0,j,i/2,0,j+1,c);line(j,0,i/2,j+1,0,i/2,c);}
      }
      g.lineWidth=1.3;line(0,0,0,.65,0,0,'#eb8d82');line(0,0,0,0,.65,0,'#6fc98f');line(0,0,0,0,0,.65,'#79aaff');
    }
    g.globalCompositeOperation='lighter';g.lineCap='round';
    for(const p of particles){
      if((solo>=0&&p.emitter!==solo)||p.alpha<=.001)continue;
      const a=project(p.x,p.y,p.z);if(!a)continue;
      const x=a.x,y=a.y,r=Math.min(h*2,Math.max(.5,p.size*a.k/2));
      if(x< -r*3||x>w+r*3||y< -r*3||y>h+r*3)continue;
      const alpha=Math.min(1,p.alpha);
      g.globalAlpha=alpha;
      if(p.shape==='ring'){
        g.strokeStyle=p.color;g.lineWidth=Math.max(1,r*.018);
        g.beginPath();g.ellipse(x,y,r,r*Math.max(.1,Math.abs(sp)),0,0,Math.PI*2);g.stroke();
      }else if(p.shape==='spark'){
        const b=project(p.x-p.vx*.046,p.y-p.vy*.046,p.z-p.vz*.046);
        if(!b)continue;
        g.strokeStyle=p.color;g.lineWidth=Math.max(.8,r*.64);
        g.beginPath();g.moveTo(x,y);g.lineTo(b.x,b.y);g.stroke();
        g.globalAlpha=alpha*.46;g.drawImage(texture(p.color),x-r*2,y-r*2,r*4,r*4);
      }else{
        const t=texture(p.color),s=r*2.35;
        g.drawImage(t,x-s,y-s,s*2,s*2);
        if(p.shape==='star'){
          g.fillStyle=p.color;g.beginPath();g.moveTo(x,y-r*2.6);g.lineTo(x+r*.22,y-r*.2);g.lineTo(x+r*1.65,y);
          g.lineTo(x+r*.2,y+r*.22);g.lineTo(x,y+r*2.6);g.lineTo(x-r*.2,y+r*.22);g.lineTo(x-r*1.65,y);g.lineTo(x-r*.2,y-r*.2);g.closePath();g.fill();
        }
      }
    }
    g.globalAlpha=1;g.globalCompositeOperation='source-over';
    g.strokeStyle='#7993af';g.lineWidth=1.5;
    const length=Math.min(95,zoom/distance),units=length/(zoom/distance);
    g.beginPath();g.moveTo(22,h-32);g.lineTo(22,h-29);g.lineTo(22+length,h-29);g.lineTo(22+length,h-32);g.stroke();
    g.fillStyle='#8ca4b9';g.font='10px Consolas,monospace';g.fillText(units.toFixed(2)+' m',22,h-37);
  }
  return {draw,home,toggleGrid:()=>{dirty=true;return grid=!grid;},toggleOrbit:()=>auto=!auto};
}
