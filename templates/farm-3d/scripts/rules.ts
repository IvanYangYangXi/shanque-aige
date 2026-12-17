// Change the economy here. IDs are stable save keys; all prices are in coins.
export const goods = [
  ['🧅','甜洋葱',42,15,2], ['🥕','脆胡萝卜',68,25,3], ['🥬','翡翠甘蓝',112,40,4],
  ['🍓','蜜糖草莓',78,65,4], ['🎃','黄金南瓜',245,90,5], ['🥚','散养鲜蛋',52], ['🍯','金合欢蜜',98],
  ['🍳','洋葱滑蛋卷',155], ['🍯','蜂蜜烤胡萝卜',225], ['🥗','田园鲜蔬盘',235], ['🥧','蜂蜜草莓甜派',320],
] as const;
export const recipes = [[0,5],[1,6],[2,1],[3,3,6]] as const;
export const buildings = [
  ['🟢','高压水罐长水管',60,3,0,'按住动作键连续浇灌周围菜地，无需装水。'],
  ['🏠','高脚木制鸡舍',130,5,3,'送一只小白鸡，每天清晨在鸡舍旁产蛋。'],
  ['🐝','生态花香蜂箱',160,4,2,'蜜蜂每天清晨酿出一罐金合欢蜜。'],
  ['🍳','红砖田园料理台',180,4,5,'把收获加工成美食，交付餐厅订单。'],
  ['🪧','南侧沃土 C',220,0,0,'移除木牌，永久解锁 3×3 菜畦。'],
  ['🪧','阳光果园 D',420,0,0,'移除木牌，永久解锁 3×3 菜畦。'],
] as const;
const requests = [
  ['旅馆老板娘',1,2,175,6], ['面包师波波',0,2,115,5], ['星光晚宴',10,1,430,15],
  ['山谷食堂',2,2,285,8], ['风车咖啡馆',7,1,205,6], ['秋日集市',4,1,310,9],
  ['花店小满',3,2,210,7], ['旅行商人',8,1,299,9], ['晨曦旅社',9,1,315,9],
] as const;
export function orders(day:number) {
  return [0,1,2].map(i=>requests[((day-1)*2+i)%requests.length]);
}
export type Bed = { dug:boolean; wet:boolean; plant:number; age:number };
export function fresh() {
  return { version:1, day:1, minutes:510, coins:160, rating:420, wood:2, stone:1, energy:100, water:12,
    seeds:[6,3,0,0,0], bag:goods.map(()=>0), built:buildings.map(()=>false), crop:0,
    beds:Array.from({length:36},():Bed=>({dug:false,wet:false,plant:-1,age:0})),
    depleted:{} as Record<string,number>, eggs:0, honey:0, sold:0, harvests:0, actions:0, seconds:0,
    dug:0, watered:false, delivered:[false,false,false], x:0,z:0, history:[] as [number,string][] };
}
export type Farm = ReturnType<typeof fresh>;
export const unlocked = (s:Farm,i:number) => i < 18 || s.built[2+Math.floor(i/9)];
export const mature = (b:Bed) => b.plant>=0 && b.age >= (goods[b.plant][4] ?? 99);
export const rain = (day:number) => day%6===4 || day%11===0;
export const season = (day:number) => ['春','夏','秋','冬'][Math.floor((day-1)/14)%4];
export function sleep(s:Farm) {
  s.day++; s.minutes=390; s.energy=100; s.delivered.fill(false);
  for(const b of s.beds) {
    if(b.wet && b.plant>=0 && !mature(b)) b.age++;
    b.wet = rain(s.day) && b.dug;
  }
  if(s.built[1]) s.eggs++;
  if(s.built[2]) s.honey++;
  return '第 '+s.day+' 天 · '+(rain(s.day)?'雨水润泽了菜园':'又是美好的一天');
}
export function till(s:Farm,i:number,tool:number) {
  const b=s.beds[i];
  if(!b || !unlocked(s,i)) return;
  if(mature(b)) {
    const id=b.plant;
    s.bag[id]++; s.harvests++;
    if(id===3) b.age=2;
    else { b.age=0; b.plant=-1; }
    return '收获 '+goods[id][0]+goods[id][1]+' +1';
  }
  if(s.energy<2) return;
  if(tool===0 && !b.dug) {
    b.dug=true; b.wet=rain(s.day); s.energy-=2; s.dug++;
    return '翻好松土了，选种子播种';
  }
  if(tool===1 && b.dug && b.plant<0 && s.seeds[s.crop]>0) {
    b.plant=s.crop; s.seeds[s.crop]--; s.energy--;
    if(b.wet) s.watered=true;
    return '播下'+goods[s.crop][1]+(b.wet?'':'，记得每天浇水');
  }
  if((tool===2 && s.water>0 || tool===3 && s.built[0]) && b.dug && !b.wet) {
    if(tool===2) { s.water--; s.energy--; }
    b.wet=true; if(b.plant>=0) s.watered=true;
    return '已浇水';
  }
}

export function costs(i:number) {
  return [...new Set<number>(recipes[i])].map(id=>({id,n:recipes[i].filter(v=>v===id).length}));
}
export function trade(s:Farm,op:string,i:number) {
  if(op==='buy' && i>=0 && i<5) {
    const price=goods[i][3]!;
    if(s.coins<price) return;
    s.coins-=price; s.seeds[i]++; s.crop=i;
    return '买到 '+goods[i][1]+'种子';
  }
  if(op==='sell' && s.bag[i]>0) {
    const gain=goods[i][2]*s.bag[i]; s.bag[i]=0; s.coins+=gain; s.sold+=gain;
    return '出货成功，金币 +'+gain;
  }
  if(op==='build' && buildings[i] && !s.built[i]) {
    const [,name,c,w,r]=buildings[i];
    if(s.coins<c||s.wood<w||s.stone<r) return;
    s.coins-=c; s.wood-=w; s.stone-=r; s.built[i]=true;
    return '已建成 '+name;
  }
  if(op==='cook' && s.built[3] && recipes[i]) {
    if(costs(i).some(c=>s.bag[c.id]<c.n)) return;
    for(const id of recipes[i]) s.bag[id]--;
    s.bag[7+i]++;
    return '做好了 '+goods[7+i][1];
  }
  if(op==='deliver' && !s.delivered[i] && orders(s.day)[i]) {
    const [,id,n,coins,score]=orders(s.day)[i];
    if(s.bag[id]<n) return;
    s.bag[id]-=n; s.coins+=coins; s.rating=Math.min(500,s.rating+score); s.delivered[i]=true;
    return '交付成功，金币 +'+coins;
  }
}
