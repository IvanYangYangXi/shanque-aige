import {duration} from '@aige/runtime/robotics';

export type Recording = { name:string; angle:Float64Array; torque:Float64Array; yaw:Float64Array };
/** Numeric CSV only. Align with simulation time, without extrapolating missing data. */
export function parseRecording(name:string, text:string):Recording {
  const [header,...rows]=text.trim().split(/\r?\n/);
  const keys=header.split(',').map(v=>v.trim());
  const column=(...names:string[])=>keys.findIndex(x=>names.includes(x));
  const t=column('time_s'),a=column('angle_deg','angle_1khz_deg'),u=column('torque_Nm','torque_1khz_Nm'),y=column('yaw_deg');
  if(t<0 || a<0 || rows.length<2 || rows.length>100000)throw Error('CSV 至少需要 time_s、angle_deg 两列和两条数据');
  const dest=()=>new Float64Array(duration+1).fill(NaN);
  const angle=dest(),torque=dest(),yaw=dest();
  let last=-1, prev:number[]=[];
  for(const row of rows){
    const cells=row.split(',').map(v=>v.trim()?Number(v):NaN);
    const end=cells[t]*1000;
    if (![t,a,u,y].every(n=>n<0||Number.isFinite(cells[n])) || !Number.isFinite(end) || end<0 || end<=last || Math.abs(cells[a])>360 || (y>=0 && Math.abs(cells[y])>360))
      throw Error('检查记录的角度、有效数值及递增时间戳');
    if(last>=0)for(let i=Math.ceil(last);i<=Math.min(end,duration);i++) {
      const alpha=(i-last)/(end-last);
      const at=(n:number)=>prev[n]+(cells[n]-prev[n])*alpha;
      angle[i]=at(a);
      if(u>=0)torque[i]=at(u);
      if(y>=0)yaw[i]=at(y);
    }
    last=end;prev=cells;
  }
  if(!angle.some(Number.isFinite))throw Error('记录和仿真窗口 0～2 秒没有重叠');
  return {name,angle,torque,yaw};
}
