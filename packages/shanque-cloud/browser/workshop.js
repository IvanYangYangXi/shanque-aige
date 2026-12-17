// ShanQue workshop account bridge. Include before game boot, once per document.
(function (root) {
  'use strict';
  function create({game, home, env, endpoint, publishableKey, sdk='/cloudbase.js'}) {
    const domestic=!!env;
    const confirm=new URL('confirm/',home);
    if(confirm.origin!==location.origin) throw Error('工坊必须与游戏同源');
    const unwrap=async p=>{const {data,error}=await p;if(error)throw Error(error.message||'身份认证失败');return data};
    let auth, remote, starting;
    async function init(){
      if(domestic){
        if(!root.cloudbase)await new Promise((ok,no)=>{
          const tag=document.createElement('script');tag.src=sdk;tag.onload=ok;tag.onerror=()=>no(Error('云开发组件加载失败'));document.head.append(tag)
        });
        auth=root.cloudbase.init({env}).auth({persistence:'local'});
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
    const key=id=>'sq.play.name.v1:'+game+':'+id;
    async function identity(){
      await ready();
      if(!domestic)return auth.current();
      const session=(await unwrap(auth.getSession()))?.session;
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
      if(domestic) alias=localStorage.getItem(key(u.id))||'';
      else{
        const [profile,slot]=await Promise.all([remote.profile.get(),remote.cloud.load('workshop-name')]);
        if(profile.id!==u.id)throw Error('账号变更，请刷新');
        nick=profile.nickname;avatar=profile.avatar;
        alias=slot.data?.alias||'';rev=slot.revision
      }
      return {...u,account:u.name,name:alias||nick||defaultName,nickname:nick||defaultName,alias,rev,avatar}
    }
    async function rename(u,value,override=false){
      value=clean(value);
      if(!override&&!value)throw Error('请输入用户名');
      if(!u||u.guest||(await identity())?.id!==u.id)throw Error('请重新登录');
      if(override){
        if(domestic){if(value)localStorage.setItem(key(u.id),value);else localStorage.removeItem(key(u.id))}
        else await remote.cloud.save({alias:value},u.rev,'workshop-name');
      }else if(domestic)await unwrap(auth.updateUser({nickname:value}));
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
      const value=prompt('游戏昵称 · 留空继承工坊用户名「'+u.nickname+'」'+(domestic?'（本机）':''),u.alias||'');
      if(value===null)return u;
      try{return await rename(u,value,true)}catch(e){alert(e.message);return u}
    }
    return {domestic,home,current,login,register,recover,logout,rename,editName,localSave,
      resend:async email=>{await ready();return auth.resendSignup(email,confirm.pathname)}}
  }
  root.ShanQueWorkshop={create};
})(window);
