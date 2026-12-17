/** Camera keys: orbit angle in degrees, radius, height, aim height, vertical FOV.
 * The host supplies the anchor and facing. Zero faces the performer, 180 follows. */
export type Mark = [number, number, number, number, number];
export const motions = Object.freeze(['idle','turn','nod','signal','ready'] as const);
export const curves = Object.freeze(['linear','smooth','hold'] as const);
export interface Shot {
  title: string;
  speaker: string;
  line: string;
  duration: number;
  actor: number;
  motion: typeof motions[number];
  curve: typeof curves[number];
  from: Mark;
  to: Mark;
  light: string;
  power: number;
}
export interface Story {
  format: 'aige.story/1';
  title: string;
  shots: Shot[];
}
export function exampleStory(): Story {
  return { format:'aige.story/1', title:'雾中来电', shots:[
    {title:'来电',speaker:'巡线员',line:'别挂。能听见那边的钟声吗？',duration:3.4,actor:0,motion:'nod',curve:'smooth',
      from:[-26,2.1,1.82,1.59,36],to:[-8,1.42,1.72,1.64,33],light:'#ffd7a7',power:1.6},
    {title:'回望',speaker:'领航员',line:'钟楼早就沉了。',duration:2.8,actor:1,motion:'turn',curve:'smooth',
      from:[38,2.3,1.28,1.35,37],to:[110,3.3,1.98,1.32,41],light:'#a3dcff',power:2.3},
    {title:'出发',speaker:'巡线员',line:'那就去水下找。',duration:3.6,actor:0,motion:'signal',curve:'smooth',
      from:[144,3.2,1.66,1.36,41],to:[180,5.9,3.12,1.45,48],light:'#ffac74',power:1.1},
  ] };
}
function numberIn(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw Error(label+' 应在 '+min+'–'+max+' 之间');
  return value;
}
function textIn(v: unknown, max: number, label: string): string {
  if (typeof v !== 'string' || v.length > max) throw Error(label+' 需为不超过 '+max+' 个字符的文本');
  return v;
}
export const bounds = Object.freeze([[-720,720],[.5,80],[.05,60],[0,12],[15,90]] as const);
function mark(v: unknown, label: string): Mark {
  if (!Array.isArray(v) || v.length!==5) throw Error(label+' 需要 5 项镜头参数');
  return bounds.map(([min,max],i)=>numberIn(v[i],min,max,label+'['+i+']')) as Mark;
}
/** Copy into a known schema. Reject unsupported versions instead of silently changing shots. */
export function parseStory(raw: unknown): Story {
  const s = raw as Story;
  if (s?.format!=='aige.story/1' || !Array.isArray(s.shots) || !s.shots.length || s.shots.length>96) throw Error('需要 aige.story/1 格式，1–96 个镜头');
  const title = textIn(s.title,80,'片名');
  if (!title.trim()) throw Error('片名不能为空');
  const shots = Array.from(s.shots,(q,i):Shot=>{
    const k = '第 '+(i+1)+' 镜 · ';
    if (!q || !motions.includes(q.motion) || !curves.includes(q.curve)) throw Error(k+'未知动作或曲线');
    if (!Number.isInteger(q.actor) || q.actor<0 || q.actor>31) throw Error(k+'演员编号应为 0–31 的整数');
    if (typeof q.light!=='string'|| !/^#[a-f0-9]{6}$/i.test(q.light)) throw Error(k+'灯色应为 #RRGGBB');
    return { title:textIn(q.title,60,k+'分镜名'), speaker:textIn(q.speaker,32,k+'说话人'),line:textIn(q.line,300,k+'字幕'),
      duration:numberIn(q.duration,.25,90,k+'时长'), actor:q.actor, motion:q.motion, curve:q.curve,
      from:mark(q.from,k+'起点'),to:mark(q.to,k+'终点'),light:q.light,power:numberIn(q.power,0,12,k+'亮度') };
  });
  return {format:s.format,title,shots};
}
export function storyDuration(s: Story): number { return s.shots.reduce((t,q)=>t+q.duration,0); }
/** Half-open intervals, except the final endpoint. Linear angle interpolation permits deliberate full circles. */
export function sampleStory(s: Story, seconds: number) {
  if (!Number.isFinite(seconds)) throw Error('采样时间必须有限');
  const duration=storyDuration(s), time=Math.min(duration,Math.max(0,seconds));
  let start=0,index=0;
  while (index<s.shots.length-1 && time>=start+s.shots[index].duration) start+=s.shots[index++].duration;
  const shot=s.shots[index], u=time===duration?1:Math.min(1,Math.max(0,(time-start)/shot.duration));
  const k=shot.curve==='hold'?0:shot.curve==='linear'?u:u*u*(3-2*u);
  const camera=shot.from.map((a,i)=>a+(shot.to[i]-a)*k) as Mark;
  const [yaw,r,height,aim,fov]=camera, theta=yaw*Math.PI/180;
  return { shot,index,start,duration,time,u,k,camera,offset:[Math.sin(theta)*r,height,Math.cos(theta)*r] as [number,number,number],aim,fov,ended:time===duration };
}
export type StoryFrame = ReturnType<typeof sampleStory>;
