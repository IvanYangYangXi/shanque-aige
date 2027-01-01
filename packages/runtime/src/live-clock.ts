// Convert wall time to a budget of physics steps. Never change the solver dt to catch up.
export const rates=[.1,.25,.5,1,2,5,10,25,50,100,0] as const;
export class WallClock {
  private last=0;
  private owed=0;
  private rate=1;
  constructor(private hz:number){}
  sync(now:number, speed:number){
    if(!rates.some(n=>n===speed)) throw Error('无效仿真倍速');
    this.last=now;
    this.owed=0;
    this.rate=speed;
  }
  due(now:number){
    if(!this.rate)return Infinity;
    const perMs=this.hz*this.rate/1000;
    // Cap the backlog after OS sleep or worker throttling. Drop wall time, never simulated steps.
    this.owed=Math.min(250*perMs,this.owed+Math.max(0,now-this.last)*perMs);
    this.last=now;
    return Math.floor(this.owed+1e-9);
  }
  consume(n:number){if(this.rate)this.owed-=n}
}
