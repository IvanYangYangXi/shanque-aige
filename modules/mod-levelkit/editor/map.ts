import type { Atlas, At, Point, inspectAtlas } from '../src/index';
export type Report=ReturnType<typeof inspectAtlas>;
export type Layers={main:boolean;side:boolean;ring:boolean;labels:boolean;grid:boolean;goal:number};
export function palette(){
  return {
    zones:{hub:'#558895',power:'#ad8052',research:'#537caa',store:'#917560',outdoor:'#558575',residential:'#886f9d'},
    types:{hub:'枢纽',power:'能源',research:'研究',store:'仓储',outdoor:'野外',residential:'居住'},
    symbols:{
      select:['⌖','选择','#90bbcc'],room:['▣','房间','#9db2c6'],'#':['■','地面','#87a2b6'],W:['▥','墙体','#dce3e8'],'.':['×','空洞','#8b9ba8'], zone:['▤','分区','#80c9bd'],
      S:['S','出生','#86e8c6'],E:['E','出口','#b4ee74'],M:['M','遭遇','#ff886e'],C:['▰','宝箱','#ffd46f'],N:['N','居民','#ccafff'],
      stairs:['↗','楼梯','#8ad6ff'],portal:['◎','传送','#c79aff'],key:['⚿','钥匙','#ffc551'],power:['ϟ','电源','#ffb153'],safe:['+','补给','#86e7bb'],intel:['i','情报','#8dbfff']
    } as Record<string,string[]>
  };
}
export function visibleRoutes(r:Report,v:Layers) {
  const routes:{path:At[];color:string;dash:number[];size:number}[]=[];
  if(v.ring)routes.push({path:r.loop,color:'#c09aff',dash:[3,4],size:3});
  if(v.side)routes.push({path:r.goals[v.goal]?.path??[],color:'#78e4ff',dash:[6,4],size:3});
  if(v.main)routes.push({path:r.main,color:'#ffd35e',dash:[],size:2.8});
  return routes;
}
export function inZone(z:Atlas['zones'][number],p:At) {
  const [x,y,w,h]=z.rect;
  return z.floor===p[0]&&p[1]>=x&&p[1]<x+w&&p[2]>=y&&p[2]<y+h;
}
export function drawPlan(canvas:HTMLCanvasElement,r:Report,f:Atlas['floors'][number],v:Layers,zoom:number,pan:Point,selection:At|null,rect:Point[]|null,project=false){
  const {zones,symbols}=palette(),p=r.plan,g=canvas.getContext('2d')!,W=canvas.clientWidth,H=canvas.clientHeight,ratio=Math.min(2,devicePixelRatio);
  const h=f.rows.length,w=f.rows[0].length;
  const step=zoom*Math.max(1,Math.min((W-42)/w,(H-94)/h)),ox=(W-w*step)/2+pan[0],oy=(H-h*step)/2+pan[1];
  if(canvas.width!==Math.round(W*ratio)||canvas.height!==Math.round(H*ratio)){canvas.width=Math.round(W*ratio);canvas.height=Math.round(H*ratio);}
  g.setTransform(ratio,0,0,ratio,0,0);g.clearRect(0,0,W,H);
  if(project){g.translate(W/2,H/2);g.transform(.74,.34,-.64,.42,0,0);g.translate(-W/2,-H/2);}
  g.translate(ox,oy);
  const rectPath=(x:number,y:number,a:number,b:number,rad:number)=>{g.beginPath();g.roundRect(x,y,a,b,rad);};
  const center=([,x,z]:At):Point=>[(x+.5)*step,(z+.5)*step];
  const coords=(x:number,y:number):At=>[f.id,x,y];
  g.textAlign='center';g.textBaseline='middle';
  if(v.grid){
    g.font='10px Consolas,monospace';g.fillStyle='#718897';g.lineWidth=1;
    for(let j=0;j<2;j++)for(let i=0;i<=(j?h:w);i++){
      g.strokeStyle=i%4?'#718e9d17':'#718e9d30';g.beginPath();
      g.moveTo(j?0:i*step,j?i*step:0);g.lineTo(j?w*step:i*step,j?i*step:h*step);g.stroke();
      if(i%4===0&&i<(j?h:w))g.fillText(String(i).padStart(2,'0'),j?-12:(i+.5)*step,j?(i+.5)*step:-11);
    }
  }
  const local=p.zones.filter(z=>z.floor===f.id), cells:{x:number;y:number;k:string;color:string}[]=[];
  const inside=(x:number,y:number)=>f.rows[y]?.[x]&&f.rows[y][x]!=='.';
  f.rows.forEach((row,y)=>[...row].forEach((k,x)=>{
    if(k==='.')return;
    const z=local.slice().reverse().find(t=>inZone(t,coords(x,y)));
    cells.push({x,y,k,color:k==='W'?'#bfced3':z?zones[z.kind]:'#3f5a69'});
  }));
  for(const {x,y} of cells){
    g.fillStyle='#0b131ee0';g.fillRect(x*step+2,y*step+step*.26,step,step+2);
  }
  for(const {x,y,k,color} of cells){
    const a=x*step,b=y*step;
    g.fillStyle=color;g.fillRect(a,b,step+.45,step+.45);
    if(k!=='W'){
      g.fillStyle='#1b34444a';g.fillRect(a,b,step+.45,step+.45);
      if(v.grid&&step>=8){g.strokeStyle='#0e25312f';g.lineWidth=.7;g.strokeRect(a,b,step,step);}
    }
    for(const [dx,dy] of [[1,0],[0,1],[-1,0],[0,-1]])if(!inside(x+dx,y+dy)){
      g.fillStyle=dy===1?'#92afbe':'#aec2ca';const line=Math.min(1.5,step*.12);
      g.fillRect(a+(dx>0?step-line:0),b+(dy>0?step-line:0),dx?line:step,dy?line:step);
    }
  }
  for(const route of visibleRoutes(r,v)){
    let last:Point|undefined;
    const arrows:Point[][]=[];
    g.beginPath();g.lineCap='round';g.lineJoin='round';
    route.path.forEach((pt,i)=>{
      if(pt[0]!==f.id){last=undefined;return;}
      const [x,y]=center(pt);
      if(!last||Math.abs(last[0]-x)+Math.abs(last[1]-y)>step*1.01)g.moveTo(x,y);
      else{
        g.lineTo(x,y);
        if(i%5===2&&step>11)arrows.push([last,[x,y]]);
      }
      last=[x,y];
    });
    g.setLineDash(route.dash);g.strokeStyle='#142633b0';g.lineWidth=route.size+2;g.stroke();
    g.strokeStyle=route.color;g.lineWidth=route.size;g.stroke();g.setLineDash([]);
    for(const [[a,b],[x,y]] of arrows){
      g.save();g.translate(x,y);g.rotate(Math.atan2(y-b,x-a));g.beginPath();g.moveTo(3,0);g.lineTo(-4,-4);g.lineTo(-4,4);g.closePath();g.fillStyle=route.color;g.fill();g.restore();
    }
  }
  const occupied:number[][]=[];
  function pin(at:At,k:string,label?:string){
    if(at[0]!==f.id)return;
    const [x,y]=center(at),d=Math.max(11,Math.min(24,step*.93)),[icon,,color]=symbols[k];
    g.save();g.translate(x,y);g.lineWidth=1.8;g.strokeStyle='#14232f';g.fillStyle=color;
    const wide=label?d*1.4:d;
    rectPath(-wide/2,-d/2,wide,d,k==='portal'||k==='M'||k==='N'?d/2:3);g.fill();g.stroke();
    g.fillStyle='#10222d';g.font='bold '+Math.round(d*(label? .59:.7))+'px "Segoe UI Symbol",sans-serif';
    g.fillText(label||icon,0,.3,wide*.9);g.restore();
    occupied.push([x-wide/2,y-d/2,wide,d]);
  }
  for(const {k,x,y} of cells){
    if(k==='W'){
      const lift=project?step*.8:step*.16;
      if(project){g.fillStyle='#8d9ba6';for(let i=0;i<lift;i++)g.fillRect(x*step-i,y*step-i,step,step);}
      g.fillStyle='#a9b9c0';g.fillRect(x*step,y*step,step,step);
      g.fillStyle='#e3ecea';g.fillRect(x*step-(project?lift:0)+.5,y*step-lift,step-1,step*.93);
    }else if(k!=='#')pin(coords(x,y),k);
  }
  p.markers.forEach(m=>pin(m.at,m.kind));
  p.links.forEach((l,i)=>{for(const at of [l.a,l.b])pin(at,l.kind,(l.kind==='stairs'?'↗':'◎')+(i+1));});
  for(const [list,c] of [[r.unreachable,'#ff7664'],[r.narrow,'#ffbf69']] as const)for(const [id,x,y] of list)if(id===f.id){
    g.strokeStyle=c;g.lineWidth=2;g.strokeRect(x*step+1,y*step+1,step-2,step-2);
  }
  if(v.labels){
    g.font='600 12px "Microsoft YaHei UI",sans-serif';
    for(const z of local){
      const [x,y,a,b]=z.rect,tw=Math.min(g.measureText(z.name).width+18,Math.max(60,step*a+25)),th=21;
      const X=(x+a/2)*step-tw/2;
      const fits=(Y:number)=>!occupied.some(([q,r,w,h])=>X<q+w&&X+tw>q&&Y<r+h&&Y+th>r);
      const Y=[y*step-th*.7,(y+b)*step-th*.3,y*step-th-4,(y+b)*step+3,(y+b/2)*step-th/2].find(fits);
      if(Y===undefined)continue;
      occupied.push([X,Y,tw,th]);
      rectPath(X,Y,tw,th,4);g.fillStyle='#101c27eb';g.fill();g.strokeStyle=zones[z.kind];g.lineWidth=1;g.stroke();
      g.fillStyle='#e8f1f2';g.fillText(z.name,X+tw/2,Y+th/2,tw-10);
    }
  }
  if(rect||selection?.[0]===f.id){
    const [[x,y],[u,t]]=rect??[[selection![1],selection![2]],[selection![1],selection![2]]];
    g.lineWidth=2;g.strokeStyle='#a2ffe5';g.fillStyle='#9affdf22';
    g.beginPath();g.rect(Math.min(x,u)*step,Math.min(y,t)*step,(Math.abs(x-u)+1)*step,(Math.abs(y-t)+1)*step);g.fill();g.stroke();
  }
  return {ox,oy,step};
}
