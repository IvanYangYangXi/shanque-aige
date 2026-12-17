import { action, CloudError } from './features';
import type { ClientConfig } from './config';
import type { Store } from './database';

type Identity = { id:string; name:string; guest:boolean };
import type { Authenticate } from './email';
const lifetime=30*86400;
const hash=async (s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),n=>n.toString(16).padStart(2,'0')).join('');

export function edgeHandler(db:Store,project:string,authenticate:Authenticate) {
  return async (req:Request)=>{
    const headers=new Headers({'Cache-Control':'no-store','Vary':'Origin'});
    const send=(status:number,body:unknown)=>Response.json(body,{status,headers});
    const fail=(status:number,error:string)=>send(status,{error});
    try{
      const url=new URL(req.url);
      const match=/^\/(?:functions\/v1\/)?shanque-cloud\/api\/game\/([A-Za-z0-9_-]{1,48})\/([a-z0-9_\/-]+)$/i.exec(url.pathname);
      if(!match)return fail(404,'未知路由');
      const [,game,route]=match, origin=req.headers.get('origin');
      const [row]=await db.query('SELECT config FROM shanque.games WHERE id=?',[game]);
      if(!row)return fail(404,'游戏尚未登记');
      const cfg=row.config as ClientConfig;
      if(origin){
        const [allowed]=await db.query('SELECT 1 AS ok FROM shanque.origins WHERE game=? AND origin=?',[game,origin]);
        if(!allowed)return fail(403,'请登记游戏站点来源');
        headers.set('Access-Control-Allow-Origin',origin);
        headers.set('Access-Control-Allow-Credentials','true');
        headers.set('Access-Control-Allow-Headers','content-type');
        headers.set('Access-Control-Allow-Methods','GET, POST, OPTIONS');
      }
      if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
      const post=req.method==='POST';
      if(!post && req.method!=='GET')return fail(405,'不支持该方法');
      if(!post && route==='health')return send(200,{project,provider:'shanque-cloud-v1',emailVerification:true,gameId:game,features:cfg.features});
      if(!origin)return fail(403,'需要游戏站点来源');
      const cookie='sq_'+project;
      const sid=req.headers.get('cookie')?.split(/;\s*/).find(s=>s.startsWith(cookie+'='))?.slice(cookie.length+1);
      const digest=sid?await hash(sid):'';
      const [r]=sid?await db.query('SELECT u.id,u.name,u.guest FROM users u JOIN sessions s ON u.id=s.uid WHERE s.hash=? AND s.expires>?',[digest,Date.now()]):[];
      const user=r&&(!r.guest||cfg.features.guests)?{id:String(r.id),name:String(r.name),guest:!!r.guest}:null;
      if(!post&&route==='me')return send(200,{user});
      let body:Record<string,unknown>={};
      if(post){
        if(req.headers.get('content-type')?.split(';')[0]!=='application/json')return fail(415,'需要 JSON');
        const max=route.startsWith('save/')?524288:2048;
        if(Number(req.headers.get('content-length'))>max)return fail(413,'数据过大');
        const bytes=await req.arrayBuffer();
        if(bytes.byteLength>max)return fail(413,'数据过大');
        try{ body=JSON.parse(new TextDecoder().decode(bytes)); }catch{return fail(400,'无效数据');}
        if(!body||Array.isArray(body)||typeof body!=='object')return fail(400,'无效数据');
      }
      const setCookie=(value:string)=>headers.set('Set-Cookie',cookie+'='+value+'; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age='+(value?lifetime:0));
      if(post&&route==='logout'){
        await db.query('DELETE FROM sessions WHERE hash=?',[digest]);
        setCookie('');return send(200,{ok:true});
      }
      if(post&&(route==='login'||route==='register'||route==='verify'||route==='resend'||route==='guest')){
        let account:Identity;
        if(route==='guest'){
          if(!cfg.features.guests)return fail(403,'未启用游客');
          if(user?.guest)return send(200,user);
          const id=crypto.randomUUID();
          account={id,name:'guest-'+id,guest:true};
        }else{
          const email=typeof body.name==='string'?body.name.trim().toLowerCase():'';
          if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)||email.length>254)return fail(400,'请输入有效的邮箱地址');
          let redirect:string|undefined;
          if(typeof body.confirmPath==='string' && /^\/[a-zA-Z0-9_\/-]{1,240}$/.test(body.confirmPath) && !body.confirmPath.includes('//'))
            redirect=origin+body.confirmPath;
          if(route==='resend'){
            await authenticate('resend',email,'',redirect);
            return send(200,{ok:true});
          }
          const value=route==='verify'?body.otp:body.password;
          if(route==='verify'){
            if(typeof value!=='string'||!/^\d{6,10}$/.test(value))return fail(400,'请输入邮件中的 6–10 位数字验证码。');
          }else if(typeof value!=='string'||value.length<6||value.length>128)return fail(400,'密码需 6–128 位');
          const verified=await authenticate(route,email,String(value),redirect);
          if(!verified)return fail(401,'请先确认邮箱。');
          account=verified;
        }
        await db.query('INSERT INTO users VALUES(?,?,?,NULL,NULL) ON CONFLICT(id) DO NOTHING',[account.id,account.name,account.guest?1:0]);
        const next=crypto.randomUUID()+crypto.randomUUID();
        await db.query('DELETE FROM sessions WHERE hash=? OR expires<=?',[digest,Date.now()]);
        await db.query('INSERT INTO sessions VALUES(?,?,?)',[await hash(next),account.id,Date.now()+lifetime*1000]);
        setCookie(next);
        return send(200,account);
      }
      if(!user)return fail(401,'请先登录');
      if(body.owner!==undefined&&body.owner!==user.id)return fail(409,'账号已切换，请重新载入');
      return send(200,await action(db,cfg,user.id,route,post,body));
    }catch(e){
      return e instanceof CloudError?send(e.status,{error:e.message,code:e.code}):fail(500,'山雀云暂不可用，请检查数据库迁移和函数配置');
    }
  };
}
