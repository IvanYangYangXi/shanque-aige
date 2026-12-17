import { keyPattern, type Feature, type ClientConfig } from './config';
import type { Store, Row } from './database';

export type ScorePolicy = (input: { gameId: string; userId: string; board: string; score: number }) => Promise<boolean> | boolean;
export class CloudError extends Error {
  constructor(readonly status: number, message: string, readonly code?:string) { super(message); }
}
const invalid = (msg='参数错误'):never => { throw new CloudError(400,msg); };
const requireKey = (v: unknown) => typeof v === 'string' && keyPattern.test(v) ? v : invalid('名称只允许 1–48 位字母、数字、短横线、下划线');
export const publicUser = (r: Row) => ({id:String(r.uid),nickname:String(r.nickname || '玩家' + String(r.uid).slice(0,6)),avatar:String(r.avatar || '🐦')});
const rank = (r: Row) => ({...publicUser(r), score:Number(r.score),rank:Number(r.place)});
export async function action(db:Store, cfg:ClientConfig, uid:string, route:string, post:boolean, body:Record<string,unknown>, policy?: ScorePolicy) {
  const game=cfg.gameId;
  const allow=(key:Feature)=>{ if(!cfg.features[key])throw new CloudError(403,'本游戏未启用此功能'); };
  if(route.startsWith('save/')){
    allow('saves');
    const slot=(game ? game+'/' : '')+requireKey(route.slice(5));
    if(!post){
      const [r]=await db.query('SELECT rev,stamp,payload FROM saves WHERE uid=? AND slot=?',[uid,slot]);
      return r ? {revision:Number(r.rev),updatedAt:Number(r.stamp),data:JSON.parse(String(r.payload))} : {revision:0,updatedAt:0,data:null};
    }
    const rev=body.revision;
    if(typeof rev!=='number'||!Number.isSafeInteger(rev)||rev<0||body.data==null)return invalid('缺少存档或版本');
    const data=JSON.stringify(body.data), stamp=Date.now();
    const rows=rev===0
      ? await db.query('INSERT INTO saves VALUES(?,?,1,?,?) ON CONFLICT DO NOTHING RETURNING rev',[uid,slot,stamp,data])
      : await db.query('UPDATE saves SET rev=rev+1,stamp=?,payload=? WHERE uid=? AND slot=? AND rev=? RETURNING rev',[stamp,data,uid,slot,rev]);
    if(!rows.length)throw new CloudError(409,'其他窗口已更新存档，请重新载入');
    return {revision:rev+1,updatedAt:stamp};
  }
  if(route==='profile'){
    if(post){
      const {nickname,avatar}=body;
      if(typeof nickname!=='string'||!nickname.trim()||nickname.length>24||typeof avatar!=='string'||avatar.length>12)return invalid();
      await db.query('INSERT INTO profiles VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET nickname=excluded.nickname,avatar=excluded.avatar',[uid,nickname.trim(),avatar]);
    }
    const [r]=await db.query('SELECT * FROM profiles WHERE uid=?',[uid]);
    return publicUser(r??{uid});
  }
  if(route.startsWith('rank/')&&post){
    allow('leaderboard');
    const board=requireKey(body.board), score=body.score;
    if(route==='rank/submit'){
      if(typeof score!=='number'||!Number.isSafeInteger(score)||Math.abs(score)>1e12)return invalid('分数必须为范围内的整数');
      if(policy && !(await policy({gameId:game,userId:uid,board,score})))throw new CloudError(422,'成绩未通过游戏规则校验');
      await db.query('INSERT INTO scores AS previous VALUES(?,?,?,?) ON CONFLICT(game,board,uid) DO UPDATE SET score=excluded.score WHERE excluded.score>previous.score',[game,board,uid,score]);
    }
    const base='WITH ranked AS (SELECT uid, score, RANK() OVER (ORDER BY score DESC) AS place FROM scores WHERE game=? AND board=?) SELECT r.uid,r.score,r.place,p.nickname,p.avatar FROM ranked r LEFT JOIN profiles p ON r.uid=p.uid ';
    if(route==='rank/top'){
      const count=body.limit??20;
      if(typeof count!=='number'||!Number.isInteger(count)||count<1||count>100)return invalid('榜单条数为 1–100');
      return (await db.query(base+'ORDER BY r.score DESC,r.uid LIMIT ?',[game,board,count])).map(rank);
    }
    if(route==='rank/me'||route==='rank/submit'){
      const [r]=await db.query(base+'WHERE r.uid=?',[game,board,uid]);
      return {entry:r?rank(r):null};
    }
  }
  if(route==='stats'){
    allow('stats');
    if(post){
      const metric=requireKey(body.metric), amount=body.amount??1;
      if(typeof amount!=='number'||!Number.isSafeInteger(amount)||amount<1||amount>1000000)return invalid();
      await db.query('INSERT INTO counters AS previous VALUES(?,?,?,?) ON CONFLICT(game,metric,uid) DO UPDATE SET amount=previous.amount+excluded.amount',[game,metric,uid,amount]);
    }
    const rows=await db.query('SELECT metric,amount FROM counters WHERE uid=? AND game=?',[uid,game]);
    return Object.fromEntries(rows.map(r=>[r.metric,Number(r.amount)]));
  }
  if(route==='achievements'){
    allow('achievements');
    if(post)await db.query('INSERT INTO badges VALUES(?,?,?,?) ON CONFLICT DO NOTHING',[game,requireKey(body.badge),uid,Date.now()]);
    return (await db.query('SELECT badge,stamp FROM badges WHERE game=? AND uid=? ORDER BY stamp,badge',[game,uid])).map(r=>({id:r.badge,at:Number(r.stamp)}));
  }
  if(route==='checkin'&&post){
    allow('rewards');
    const day=new Date().toISOString().slice(0,10);
    const rows=await db.query('INSERT INTO visits VALUES(?,?,?) ON CONFLICT DO NOTHING RETURNING day',[game,uid,day]);
    const [total]=await db.query('SELECT COUNT(*) AS n FROM visits WHERE game=? AND uid=?',[game,uid]);
    return {day,claimed:rows.length>0,days:Number(total.n)};
  }
  if(route==='friends'){
    allow('friends');
    if(post){
      const other=body.id;
      if(typeof other!=='string'||uid===other||!(/^[0-9a-f-]{36}$/.test(other)))return invalid();
      if(body.remove===true)await db.query('DELETE FROM contacts WHERE (sender=? AND receiver=?) OR (sender=? AND receiver=?)',[uid,other,other,uid]);
      else {
        if(!(await db.query('SELECT id FROM users WHERE id=?',[other])).length)return invalid('玩家不存在');
        await db.query('INSERT INTO contacts VALUES(?,?) ON CONFLICT DO NOTHING',[uid,other]);
      }
    }
    const rows=await db.query('SELECT u.id AS uid,p.nickname,p.avatar,a.sender AS sent,b.sender AS received FROM users u LEFT JOIN profiles p ON p.uid=u.id LEFT JOIN contacts a ON a.receiver=u.id AND a.sender=? LEFT JOIN contacts b ON b.sender=u.id AND b.receiver=? WHERE a.sender IS NOT NULL OR b.sender IS NOT NULL ORDER BY u.id',[uid,uid]);
    return rows.map(r=>({...publicUser(r),status:r.sent&&r.received?'friend':r.sent?'sent':'received'}));
  }
  throw new CloudError(404,'接口不存在');
}
