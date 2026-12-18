// ShanQue workshop account bridge. Include before game boot, once per document.
(function (root) {
  'use strict';
  function create({game, home, env, endpoint, publishableKey, sdk='https://static.cloudbase.net/cloudbase-js-sdk/3.11.3/cloudbase.full.js'}) {
    const domestic=!!env;
    const confirm=new URL('confirm/',home);
    if(confirm.origin!==location.origin) throw Error('工坊必须与游戏同源');
    const unwrap=async p=>{const {data,error}=await p;if(error)throw Error(error.message||'身份认证失败');return data};
    let auth, db, remote, starting;
    async function init(){
      if(domestic){
        if(!root.cloudbase)await new Promise((ok,no)=>{
          const tag=document.createElement('script');tag.src=sdk;tag.onload=ok;tag.onerror=()=>no(Error('云开发组件加载失败'));document.head.append(tag)
        });
        const app=root.cloudbase.init({env});
        auth=app.auth({persistence:'local'});
        db=app.rdb();
      }else{
        remote=root.ShanqueCloud.createGameClient(endpoint+'/api/game/'+game);
        auth=remote.auth;
      }
    }
    function ready(){return starting??=init().catch(e=>{starting=null;throw e})}
    function clean(s){
      s=String(s||'').trim().normalize('NFC');
      if(s.length>24||/[<>@\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(s))throw Error('请用 1–24 个普通字符，不要填邮箱');
      return s
    }
    function servicesFor(player){
      if(!domestic)return remote;
      async function request(op,k='main',v={},expected=0){
        await ready();
        const {data,error}=await db.rpc('sq_play_v1',{g:game,player,op,k,v,expected});
        if(error)throw Object.assign(Error('工坊云服务连接失败，请重新登录或重试'),{status:error.status});
        const result=Array.isArray(data)?data[0]:data;
        if(!result||result.status)throw Object.assign(Error(({401:'请重新登录',409:'存档已在其他设备更新，请重新载入',413:'存档过大'})[result?.status]||'云端请求失败'),{status:result?.status});
        return result
      }
      return {
        cloud:{
          load:(slot='main')=>request('load',slot),
          save:(data,revision,slot='main')=>request('save',slot,data,revision)
        },
        leaderboard:{
          submit:async(key,value)=>(await request('submit',key,value)).rows[0],
          top:async(key,limit=20)=>(await request('top',key)).rows.slice(0,limit)
        },
        rewards:{checkIn:()=>request('checkin')}
      }
    }
    async function identity(){
      await ready();
      if(!domestic)return auth.current();
      let session;
      try{session=(await unwrap(auth.getSession()))?.session}
      catch(err){
        if(/^credentials not found$/i.test(err.message||''))return null;
        throw err
      }
      if(!session)return null;
      const u=(await unwrap(auth.getUser())).user;
      if(!(u?.id||u?.uid)||u.is_anonymous)return null;
      return {id:u.id||u.uid,name:u.email,guest:false,nick:u.user_metadata?.nickName||u.user_metadata?.nickname||u.nickname||u.nickName}
    }
    async function current(){
      const u=await identity();
      if(!u||u.guest)return u;
      const defaultName='玩家'+u.id.slice(0,6);
      let nick=u.nick, alias='', rev=0, avatar='🐦';
      let profileRev=0;
      if(domestic){
        const {cloud}=servicesFor(u.id);
        const [profile,slot]=await Promise.all([cloud.load('profile'),cloud.load('workshop-name')]);
        nick=profile.data?.alias||nick;profileRev=profile.revision;
        alias=slot.data?.alias||'';rev=slot.revision
      }
      else{
        const [profile,slot]=await Promise.all([remote.profile.get(),remote.cloud.load('workshop-name')]);
        if(profile.id!==u.id)throw Error('账号变更，请刷新');
        nick=profile.nickname;avatar=profile.avatar;
        alias=slot.data?.alias||'';rev=slot.revision
      }
      return {...u,account:u.name,name:alias||nick||defaultName,nickname:nick||defaultName,alias,rev,profileRev,avatar}
    }
    async function rename(u,value,override=false){
      value=clean(value);
      if(!override&&!value)throw Error('请输入用户名');
      if(!u||u.guest||(await identity())?.id!==u.id)throw Error('请重新登录');
      if(override){
        if(domestic)await servicesFor(u.id).cloud.save({alias:value},u.rev,'workshop-name');
        else await remote.cloud.save({alias:value},u.rev,'workshop-name');
      }else if(domestic)await servicesFor(u.id).cloud.save({alias:value},u.profileRev,'profile');
      else await remote.profile.set(value,u.avatar);
      return current()
    }
    async function login(email,password){
      await ready();
      if(domestic)await unwrap(auth.signInWithPassword({email,password}));
      else await auth.login(email,password);
      const u=await current();
      if(!u||u.guest)throw Error('登录未保留，请允许本站使用 Cookie');
      return u
    }
    async function register(email,password){
      await ready();
      if(domestic){
        const otp=await unwrap(auth.signUp({email,password}));
        return async token=>{await unwrap(otp.verifyOtp({token}));return (await current())||login(email,password)}
      }
      try{await auth.register(email,password,confirm.pathname)}
      catch(e){if(e.code==='email_pending')return null;throw e}
      return current()
    }
    async function recover(email){
      await ready();
      if(domestic){
        const flow=await unwrap(auth.resetPasswordForEmail(email));
        return async(nonce,password)=>unwrap(flow.updateUser({nonce,password}))
      }
      const url=new URL('/auth/v1/recover',endpoint);url.searchParams.set('redirect_to',confirm.href);
      const res=await fetch(url,{method:'POST',headers:{apikey:publishableKey,'Content-Type':'application/json'},body:JSON.stringify({email})});
      if(!res.ok)throw Error(res.status===429?'请求过于频繁，请稍后再试':'未能发送重置邮件，请稍后再试');
      return null
    }
    async function logout(){await ready();if(domestic)await unwrap(auth.signOut());else await auth.logout()}
    function localSave(uid){
      const path='sq.play.save:'+game+':'+uid;
      const read=()=>JSON.parse(localStorage.getItem(path)||'null')||{revision:0,data:null};
      return {load:async()=>read(),save:async(data,revision)=>{
        if(read().revision!==revision)throw Object.assign(Error('存档已变化'),{status:409});
        const r={revision:revision+1,updatedAt:Date.now()};
        localStorage.setItem(path,JSON.stringify({...r,data}));return r
      }}
    }
    async function editName(u){
      const value=prompt('游戏昵称 · 留空继承工坊用户名「'+u.nickname+'」',u.alias||'');
      if(value===null)return u;
      try{return await rename(u,value,true)}catch(e){alert(e.message);return u}
    }
    return {domestic,home,current,login,register,recover,logout,rename,editName,localSave,servicesFor,
      resend:async email=>{await ready();return auth.resendSignup(email,confirm.pathname)}}
  }
  root.ShanQueWorkshop={create};
})(window);
