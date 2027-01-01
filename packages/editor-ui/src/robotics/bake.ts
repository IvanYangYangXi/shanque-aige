import {restKey, type EditOp, type Vec3, type Motion} from '@aige/core';

// Approximate the millisecond trace in ShanQue's 256-key format.
// Add the worst point of each piecewise linear segment until within tolerance.
export function bakeTrack(data:Float64Array,axis:'rz'|'ry'):Motion {
  if(!(data instanceof Float64Array) || data.length!==2001 ||
    !data.every(n=>Number.isFinite(n)&&Math.abs(n)<360)) throw Error('仿真轨迹无效');
  const times=[0,2000];
  for(;;){
    let worst=.02, at=-1, insert=-1;
    for(let i=1;i<times.length;i++){
      const a=times[i-1],b=times[i];
      for(let j=a+1;j<b;j++){
        const d=Math.abs(data[j]-(data[a]+(data[b]-data[a])*(j-a)/(b-a)));
        if(d>worst){worst=d;at=j;insert=i}
      }
    }
    if(at<0)break;
    if(times.length===256)throw Error('轨迹振荡过快，超过 256 帧。请减小延迟或调整增益再写入。');
    times.splice(insert,0,at);
  }
  return {duration:2,mode:'once',ease:'linear',keys:times.map(i=>({...restKey,t:i/2000,[axis]:data[i]}))};
}

export function duckOps(angle:Float64Array, yaw?:Float64Array):EditOp[]{
  const ops:EditOp[]=[];
  const node=(name:string, ref:string, parent:string|null, pos:Vec3, motion?:Motion)=>{
    ops.push({op:'create',name,ref,parent,components:{Transform:{pos},...(motion?{KeyframeMotion:{clip:JSON.stringify(motion)}}:{})}});
  };
  const part=(name:string,parent:string,shape:'box'|'cylinder'|'sphere',color:string,pos:Vec3,size:Vec3)=>{
    const ellipsoid=shape==='sphere';
    ops.push({op:'create',name,parent,components:{
      Transform:{pos,scale:ellipsoid?size:[1,1,1]},
      Primitive:{shape,size:ellipsoid?[1,1,1]:size,color,roughness:.42},
    }});
  };
  // MuJoCo (x,y,z) -> ShanQue (x,z,-y). Positive pitch rotates around +Z.
  const steel='#344453',black='#141e28',mint='#60e7bf';
  node('Microduck · 仿真回放','base',null,[0,0,0]);
  part('底座','base','cylinder',steel,[0,.009,0],[.15,.018,.15]);
  part('指示环','base','cylinder',mint,[0,.019,0],[.13,.002,.13]);
  part('支柱','base','cylinder','#93a3b2',[0,.054,0],[.032,.07,.032]);
  node('颈部 · 转头','turn','base',[0,.13,0],yaw?bakeTrack(yaw,'ry'):undefined);
  node('头部 · 俯仰','head','turn',[0,0,0],bakeTrack(angle,'rz'));
  part('支架','turn','box',steel,[0,-.08,0],[.021,.014,.144]);
  part('外壳','head','sphere','#ffb51e',[.032,.009,0],[.14,.12,.124]);
  part('上喙','head','sphere','#ff782e',[.089,-.008,0],[.082,.018,.084]);
  part('下喙','head','sphere','#e95d21',[.088,-.019,0],[.074,.012,.076]);
  for(const side of [-1,1]){
    part('支架臂','turn','box',steel,[0,-.04,side*.067],[.016,.09,.012]);
    part('铰链','head','sphere',black,[0,0,side*.068],[.039,.039,.022]);
    part('轴标','head','box',mint,[.007,0,side*.079],[.014,.003,.002]);
    part('眼睛','head','sphere',black,[.07,.026,side*.048],[.022,.022,.022]);
    part('高光','head','sphere','#ffffff',[.0765,.031,side*.0545],[.006,.006,.006]);
  }
  return ops;
}
