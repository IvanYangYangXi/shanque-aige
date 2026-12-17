import { clock, openSave, type ManagedSave, defineSystem, gameServices, input, web, type World, type WebHost, type GameUser } from '@aige/sdk';
import { fresh, goods, mature, rain, season, sleep, till, trade, unlocked, type Farm } from './rules';
import { valley, type Target } from './valley';
import { markup, pad, panel } from './ui';

function start(host:WebHost,world:World){
  const w=host.window, doc=w.document, root=doc.createElement('div'), services=gameServices(), {auth,cloud}=services;
  const flags=host.cloud?.features, offline=!flags;
  let staticOnly=false;
  let local=offline||!flags?.saves, localGuest=false;
  const localSlot=(id:string):typeof cloud=>{
    const key='farm:'+w.location.pathname+':'+(host.cloud?.gameId??'local')+':'+id;
    const read=()=>JSON.parse(w.localStorage.getItem(key)??'null')??{revision:0,updatedAt:0,data:null};
    return {load:async()=>read(), save:async(data,revision)=>{
      if(read().revision!==revision)throw {status:409};
      const r={revision:revision+1,updatedAt:clock.now()};
      w.localStorage.setItem(key,JSON.stringify({...r,data}));return r;
    }};
  };
  root.className='farm';root.innerHTML=markup;host.container.append(root);
  const $=(q:string)=>root.querySelector<HTMLElement>(q)!;
  const form=$('form') as HTMLFormElement, abort=new w.AbortController(), opt={signal:abort.signal};
  const view=valley(host,world);
  const confirmPath=new URL('../confirm/',w.location.href).pathname;
  let supportsEmail=false;
  async function checkEmailSupport(){
    const cfg=host.cloud;
    if(!cfg?.endpoint?.endsWith('/functions/v1/shanque-cloud'))return;
    try{
      const res=await w.fetch(cfg.endpoint+'/api/game/'+cfg.gameId+'/health',{cache:'no-store',signal:w.AbortSignal.timeout(10000)});
      const health=res.ok?await res.json():null;
      supportsEmail=health?.gameId===cfg.gameId&&health.emailVerification===true;
      $('[data-do=confirm]').hidden=!supportsEmail||confirming||staticOnly;
    }catch{/* Password and guest play remain available during a rolling upgrade. */}
  }
  const resend=$('[data-do=resend]') as HTMLButtonElement;
  const codeField=form.elements.namedItem('otp') as HTMLInputElement;
  const emailField=form.elements.namedItem('account') as HTMLInputElement;
  const passField=form.elements.namedItem('password') as HTMLInputElement;
  let confirming=false,nextSend=0,cancelTick=()=>{};
  function countdown(){
    cancelTick();
    const seconds=Math.ceil((nextSend-clock.now())/1000);
    resend.disabled=seconds>0;
    resend.textContent=seconds>0?'重新发送（'+seconds+' 秒）':'重新发送确认邮件';
    if(seconds>0)cancelTick=clock.after(1000,countdown);
  }
  function authMode(mode:string,tip=''){
    confirming=mode==='confirm';register=mode==='register';
    for(const b of form.querySelectorAll<HTMLButtonElement>('.tabs button'))b.classList.toggle('active',b.dataset.do===mode);
    $('.confirmation').hidden=!confirming;$('.password').hidden=confirming;
    codeField.required=confirming;codeField.disabled=!confirming;codeField.value='';
    passField.disabled=confirming;
    passField.autocomplete=register?'new-password':'current-password';
    $('[data-do=confirm]').hidden=!supportsEmail||confirming||staticOnly;
    $('.enter').textContent=confirming?'验证并进入牧场':register?'注册并进入牧场':'进入牧场';
    $('.error').textContent=tip;
    if(confirming){passField.value='';codeField.focus();countdown();}
  }
  async function sendAgain(){
    if(busy||clock.now()<nextSend||!emailField.reportValidity())return;
    busy=true;resend.disabled=true;$('.error').textContent='正在重新发送…';
    try{
      await auth.resendSignup(emailField.value.trim(),confirmPath);
      codeField.value='';nextSend=clock.now()+60000;
      $('.error').textContent='若邮箱仍待确认，请查收最新邮件。已确认可点「登录」。';
    }catch(e){$('.error').textContent=(e as Error).message;if((e as {status?:number}).status===429)nextSend=clock.now()+60000;}
    finally{busy=false;countdown();}
  }
  let s=fresh(), user:GameUser|null=null, busy=false, conflict=false, ready=false, register=false;
  let modal='',tool=0, close=false, sound=true, angle=0, elapsed=0, swing=0, held=false, timeAt=0;
  let dest:{x:number;z:number;target?:Target}|null=null, stick=[0,0], audio:AudioContext|undefined;
  let clearToast=()=>{}, file:ManagedSave<Farm>|undefined;
  const sync=(message:string)=>$('.sync').textContent=message;
  function toast(message:string) {
    clearToast();$('.toast').textContent=message;$('.toast').hidden=false;
    clearToast=clock.after(2300,()=>$('.toast').hidden=true);
  }
  function tone(freq=540){
    if(!sound||!w.AudioContext)return;
    audio??=new w.AudioContext();
    if(audio.state==='suspended')void audio.resume();
    const o=audio.createOscillator(),g=audio.createGain(),now=audio.currentTime;
    o.frequency.setValueAtTime(freq,now);o.frequency.linearRampToValueAtTime(freq*1.5,now+.12);
    g.gain.setValueAtTime(.06,now);g.gain.exponentialRampToValueAtTime(.001,now+.21);
    o.connect(g).connect(audio.destination);o.start();o.stop(now+.22);
  }
  function show(key=''){
    if(conflict)key='conflict';
    modal=key;held=false;dest=null;stick=[0,0];$('.stick i').style.transform='';
    $('.shade').hidden=!key;
    if(key && user) $('.panel').innerHTML=panel(s,user,key,localGuest?{}:flags);
    if(key==='board') void rankings('wealth');
  }
  let requestId=0;
  async function rankings(board:string){
    const request=++requestId;
    const container=$('.scores');
    container.textContent='加载排行榜…';
    try {
      const score=board==='wealth'?s.coins:s.harvests;
      const me=await services.leaderboard.submit(board,score);
      const top=await services.leaderboard.top(board,20);
      if(modal!=='board'||requestId!==request||!container.isConnected)return;
      container.textContent='我的最高纪录：第 '+me.rank+' 名 · '+me.score;
      for(const row of top){
        const div=doc.createElement('div');div.className='item';
        div.textContent='#'+row.rank+'　'+row.avatar+' '+row.nickname+(user?.id===row.id?'（我）':'')+'　'+row.score;
        container.append(div);
      }
    } catch { container.textContent='排行榜暂时不可用，请稍后再试'; }
  }
  async function checkIn(){
    try {
      const account=user, result=await services.rewards.checkIn();
      if(!ready||user!==account)return;
      const msg=(result.claimed?'签到成功':'今天已签到')+' · 共 '+result.days+' 天';
      if(result.claimed)record(msg);
      toast(msg);
    } catch { toast('签到失败，请稍后重试'); }
  }
  function record(msg:string) {
    s.history.unshift([clock.now(),msg]);s.history.length=Math.min(200,s.history.length);
    file?.changed();
  }
  function save(keep=false) {
    if(!file||conflict||!ready)return Promise.resolve(false);
    file.changed();
    return file.flush(keep);
  }
  async function enter(mode:string) {
    if(busy)return;
    busy=true;$('.error').textContent='正在连接牧场…';
    const data=new w.FormData(form), name=String(data.get('account')), password=String(data.get('password'));
    try {
      let account:GameUser|null;
      localGuest=false;
      if(offline) account={id:'offline',name:'本机玩家',guest:false};
      else if(mode==='guest'){
        try { if(staticOnly)throw new Error('本机存档');account=await auth.guest(); }
        catch { localGuest=true;account={id:'device',name:'本机游客',guest:true}; }
      } else if(mode==='resume') account=await auth.current();
      else {
        account=confirming?await auth.verifySignup(name,codeField.value):
          register?await auth.register(name,password,confirmPath):await auth.login(name,password);
        if((await auth.current())?.id!==account.id)throw new Error('浏览器未能保留登录状态，请在系统浏览器中打开游戏。');
      }
      local=localGuest||offline||!flags?.saves;
      if(!account){$('.error').textContent='';return;}
      const loaded=await openSave(fresh,{service:local?localSlot(account.id):cloud,onState(state) {
        if(state==='conflict'||state==='expired'||state==='rejected'){
          conflict=true;show('conflict');return;
        }
        sync(state==='pending'?'保存中…':state==='saved'?(local?'✓ 已保存到本机':'✓ 已同步'):'未同步 · 将重试');
      }});
      if(abort.signal.aborted){loaded.dispose();return;}
      if(loaded.data && (loaded.data.version!==1 || loaded.data.beds?.length!==36))throw new Error('存档版本不兼容，未覆盖原存档');
      user=account;file=loaded;s=loaded.data;form.reset();ready=true;timeAt=clock.now();
      $('.sky').hidden=true;$('.hud').hidden=false;$('[data-do=profile]').textContent='👤 '+(user.guest?'游客':user.name);
      record('登录牧场');view.refresh(s);hud();view.frame(s,0,false,angle,nearest(),close,tool,0);host.canvas.focus();
      toast(s.history.length>1?'欢迎回来！':'点击菜地开垦 · WASD 行走，空格互动');
    } catch(err) {
      const code=(err as {code?:string}).code;
      if(code==='email_pending'||code==='email_unconfirmed'){
        if(code==='email_pending')nextSend=clock.now()+60000;
        authMode('confirm',(err as Error).message);return;
      }
      if(mode==='resume'&&!host.cloud?.endpoint&&[404,405].includes((err as {status?:number}).status??0)){
        staticOnly=true;
        for(const field of form.querySelectorAll<HTMLElement>('.tabs,label,.enter'))field.hidden=true;
        $('.login p').textContent='当前为单机版，进度保存在此浏览器';
        $('.legal').textContent='连接山雀云后可使用邮箱账号跨设备续玩。';
        $('.error').textContent='';
        return;
      }
      $('.error').textContent=mode==='resume'?'暂时无法连接，仍可免登录游玩':err instanceof Error && err.name!=='TypeError'?err.message:'连接失败，请稍后重试';
    } finally {busy=false;}
  }
  async function logout(){
    if(busy)return;
    busy=true;
    try {
      if(!await save()){toast('进度尚未同步，请稍后重试');return;}
      if(!localGuest)await auth.logout();
      authMode('login');
      file?.dispose();file=undefined;ready=false;user=null;show();clearToast();$('.toast').hidden=true;
      $('.sky').hidden=false;$('.hud').hidden=true;$('.error').textContent='';
      tool=0;close=false;angle=0;periodic=0;lastGo='';register=false;
      $('[data-do=view]').textContent='🎥 斜俯视';
      $('[data-do=login]').classList.add('active');$('[data-do=register]').classList.remove('active');
      $('[name=password]').setAttribute('autocomplete','current-password');$('.enter').textContent='进入牧场';
    } catch {toast('退出失败，请重试');} finally{busy=false;}
  }
  const dist=(p:{x:number;z:number})=>Math.hypot(s.x-p.x,s.z-p.z);
  function priority(p:Target) {
    if(p.kind==='bed'){
      const b=s.beds[p.i];
      if(!unlocked(s,p.i))return 8;
      if(mature(b))return 0;
      if(tool===0&&!b.dug||tool===1&&b.dug&&b.plant<0||(tool===2||tool===3)&&b.dug&&!b.wet)return 1;
      return 4;
    }
    if((p.kind==='Rock'||p.kind==='Tree')&&s.depleted[p.name]>s.day)return 10;
    if(p.kind==='Tree'&&tool===4||p.kind==='Rock'&&tool===5||p.kind==='Tank'&&tool===2)return 0;
    if(p.kind==='Coop'&&!s.built[1]||p.kind==='Hive'&&!s.built[2]||p.kind==='Kitchen'&&!s.built[3])return 10;
    return 2;
  }
  function nearest(){
    let best:Target|undefined, rank=99;
    for(const p of view.targets) {
      const d=dist(p);
      if(d>(p.kind==='bed'?1.82:2.1))continue;
      const k=priority(p);if(k<9&&d+k*2<rank){rank=d+k*2;best=p;}
    }
    return best;
  }
  function changed(msg:string) {
    if(!localGuest&&flags?.stats) void services.stats.track('actions').catch(()=>{});
    if(!localGuest&&flags?.achievements&&s.harvests===1&&msg.startsWith('收获')) void services.achievements.unlock('first-harvest').catch(()=>{});
    if(!localGuest&&flags?.leaderboard){
      if(msg.includes('金币 +'))void services.leaderboard.submit('wealth',s.coins).catch(()=>{});
      if(msg.startsWith('收获')||msg.startsWith('散养鲜蛋')||msg.startsWith('金合欢蜜'))void services.leaderboard.submit('harvest',s.harvests).catch(()=>{});
    }
    s.actions++;record(msg);view.refresh(s);hud();tone(490+tool*38);toast(msg);
  }
  function act(p=nearest()) {
    if(!ready||busy||modal)return;
    if(!p){toast('走近菜地、树木或石块再试试');return;}
    angle=Math.atan2(p.x-s.x,p.z-s.z);swing=1;
    if(p.kind==='bed'){
      if(!unlocked(s,p.i)){show('land');return;}
      if(tool===3&&s.built[0]){
        let n=0;
        for(const q of view.targets)if(q.kind==='bed'&&dist(q)<3.1&&!mature(s.beds[q.i])&&till(s,q.i,3))n++;
        if(n)changed('长水管浇灌 '+n+' 格');
        return;
      }
      const result=till(s,p.i,tool);
      if(result){changed(result);return;}
      const b=s.beds[p.i];
      toast(s.energy<2?'体力不足，睡一觉吧':!b.dug?'先选锄头开垦':tool===2&&!s.water?'到蓝色水罐补水':b.plant<0?tool===1?'种子用完了，去商店补货':'选择种子播种':goods[b.plant][1]+' · 还需 '+(goods[b.plant][4]!-b.age)+' 天 · '+(b.wet?'已浇水':'需要浇水'));
      return;
    }
    if(p.kind==='Tree'||p.kind==='Rock'){
      const tree=p.kind==='Tree';
      if(tool!==(tree?4:5)){toast(tree?'选斧头砍树':'选十字镐采石');return;}
      if(s.energy<5){toast('体力不足，睡一觉吧');return;}
      if(s.depleted[p.name]>s.day)return;
      s.depleted[p.name]=s.day+3;s.energy-=5;
      if(tree)s.wood+=3;else s.stone+=2;
      changed(tree?'获得木材 ×3':'获得石材 ×2');return;
    }
    if(p.kind==='Tank'){s.water=12;changed('水壶已装满');}
    if(p.kind==='Cottage')show('sleep');
    if(p.kind==='Chest')show('ship');
    if(p.kind==='Kitchen')show('kitchen');
    if(p.kind==='Coop'||p.kind==='Hive'){
      const egg=p.kind==='Coop',k=egg?'eggs':'honey',i=egg?5:6;
      if(!s[k]){toast('明天清晨再来吧');return;}
      const n=s[k];s.bag[i]+=n;s.harvests+=n;s[k]=0;changed(goods[i][1]+' +'+n);
    }
  }
  function select(n:number){
    if(n===3&&!s.built[0]){toast('在「建造」中解锁高压长水管');return;}
    if(n===1&&tool===1){show('seeds');return;}
    tool=n;dest=null;hud();tone(370);
    if(n===1)toast('再次点击种子格可换种子');
    if(n===4||n===5)toast(n===4?'点树干或走近树木砍伐':'点石块或走近岩石采集');
  }
  function date(){
    const m=Math.floor(s.minutes/5)*5;
    $('.date').innerHTML='<b>'+season(s.day)+'季 · 第 '+s.day+' 天</b><strong>'+(rain(s.day)?'🌧️':m>=1080?'🌙':'🌤️')+' '+pad(m/60)+':'+pad(m%60)+'</strong><small>🪵 '+s.wood+'　🪨 '+s.stone+'</small>';
  }
  function hud(){
    date();$('.rain').hidden=!rain(s.day);$('.bar i').style.width=s.energy+'%';
    $('.bar').title='体力 '+s.energy+'/100';$('.money').textContent='🪙 '+s.coins;$('.stars').textContent='★ '+s.rating/100;
    const goals=[s.dug>=3,s.watered,s.harvests>0,s.built[0],s.built[1]];
    $('.guide div').innerHTML=['用锄头开垦 3 块菜地','播下种子并浇水湿润','睡觉推进天数并收获作物','砍树建造【高压长水管】','建造【高脚鸡舍】养小白鸡'].map((v,i)=>'<div class="'+(goals[i]?'done':'')+'">'+(goals[i]?'☑ ':'☐ ')+v+'</div>').join('');
    $('.tools').innerHTML=[['⛏️','锄头',''],[goods[s.crop][0],goods[s.crop][1],'×'+s.seeds[s.crop]],['🚿','水壶',s.water],['🟢','长水管',s.built[0]?'':'🔒'],['🪓','斧头',''],['🔨','十字镐','']].map(([a,b,c],i)=>'<button data-do="tool:'+i+'" class="'+(tool===i?'selected':'')+'" title="'+(i+1)+' · '+b+'"><span>'+a+'</span>'+b+(c!==''?'<i>'+c+'</i>':'')+'</button>').join('');
  }
  form.onsubmit=e=>{e.preventDefault();void enter('form');};
  root.onclick=e=>{
    const button=(e.target as Element).closest('button');
    if(e.target===$('.shade'))show();
    if(!button||!button.dataset.do||busy)return;
    const [op,arg]=button.dataset.do.split(':'),i=Number(arg);
    if(op==='confirm'){authMode(op,'输入邮箱和验证码，若邮件中是链接，请先确认再点「登录」。');return;}
    if(op==='resend'){void sendAgain();return;}
    if(op==='login'||op==='register'){authMode(op);return;}
    if(op==='guest'){void enter('guest');return;}
    if(!ready)return;
    if(op==='guide'){$('.guide div').hidden=!$('.guide div').hidden;button.textContent='📋 牧场起步指南 '+($('.guide div').hidden?'▸':'▾');return;}
    if(op==='view'){close=!close;button.textContent=close?'🎥 第三人称':'🎥 斜俯视';return;}
    if(op==='sound'){sound=!sound;button.textContent=sound?'🔊':'🔇';tone();return;}
    if(op==='close'){show();return;}
    if(op==='reload'){w.location.reload();return;}
    if(op==='logout'){void logout();return;}
    if(op==='checkin'){void checkIn();return;}
    if(op==='ranks'){void rankings(arg);return;}
    if(op==='save'){void save().then(ok=>toast(ok?(local?'已保存到本机':'已同步到服务器'):'未同步，请稍后重试'));return;}
    if(op==='tool'){select(i);return;}
    if(op==='seed'){s.crop=i;tool=1;show();hud();file?.changed();return;}
    if(op==='next'){show();changed(sleep(s));return;}
    if(['buy','sell','build','deliver','cook'].includes(op)){
      const result=trade(s,op,i);
      if(result){if(op==='buy')tool=1;changed(result);show(modal);}
      return;
    }
    show(op);
  };
  const joy=$('.stick'),go=$('.go');
  function drag(e:PointerEvent){
    const rect=joy.getBoundingClientRect(),x=e.clientX-rect.left-rect.width/2,y=e.clientY-rect.top-rect.height/2;
    const k=Math.max(1,Math.hypot(x,y),rect.width*.34);
    stick=[x/k,-y/k];$('.stick i').style.transform='translate('+stick[0]*rect.width*.28+'px,'+-stick[1]*rect.width*.28+'px)';
  }
  joy.onpointerdown=e=>{joy.setPointerCapture(e.pointerId);drag(e);};
  joy.onpointermove=e=>{if(joy.hasPointerCapture(e.pointerId))drag(e);};
  joy.onlostpointercapture=()=>{stick=[0,0];$('.stick i').style.transform='';};
  go.onpointerdown=e=>{go.setPointerCapture(e.pointerId);dest=null;held=true;act();};
  go.onlostpointercapture=()=>{held=false;};
  w.addEventListener('blur',()=>{held=false;stick=[0,0];},opt);
  w.addEventListener('keydown',e=>{
    if(!ready||e.repeat||busy)return;
    if(e.code==='Escape'){show();return;}
    if(modal)return;
    if(/^Digit[1-6]$/.test(e.code))select(Number(e.key)-1);
    if(e.code==='KeyC')$('[data-do=view]').click();
    if(e.code==='KeyE'||e.code==='Space'){e.preventDefault();dest=null;held=true;act();}
  },opt);
  w.addEventListener('keyup',e=>{if(e.code==='Space'||e.code==='KeyE')held=false;},opt);
  host.canvas.addEventListener('pointerdown',e=>{
    if(!ready||modal||e.button!==0)return;
    const pos=view.pick(e);if(!pos)return;
    let rank=Infinity, target:Target|undefined;
    for(const p of view.targets){
      if(priority(p)>=9)continue;
      const d=Math.hypot(p.x-pos.x,p.z-pos.z);
      const radius=p.kind==='bed'?.92:p.kind==='Tree'||p.kind==='Cottage'?2.25:1.18;
      if(d<radius&&d<rank){target=p;rank=d;}
    }
    dest=target?{...target,target}:{x:Math.max(-12,Math.min(12,pos.x)),z:Math.max(-12,Math.min(12,pos.z))};
  },opt);
  function flush(){
    if(ready&&!conflict){void save(true);}
  }
  w.addEventListener('pagehide',flush,opt);
  doc.addEventListener('visibilitychange',()=>{if(doc.hidden)flush();timeAt=clock.now();},opt);
  let periodic=0,lastGo='',lastMinute=-1;
  function step(dt:number){
    if(!ready||busy||conflict)return;
    const now=clock.now(),delta=Math.min(1,(now-timeAt)/1000);timeAt=now;
    if(!doc.hidden){s.seconds+=Math.max(0,delta);periodic+=delta;}
    if(periodic>30){periodic=0;record('在线');}
    if(modal)return;
    elapsed+=dt;s.minutes+=dt*5;
    if(s.minutes>=1440)changed(sleep(s));
    if(Math.floor(s.minutes/5)!==lastMinute){date();lastMinute=Math.floor(s.minutes/5);}
    let [right,up]=input.axis2('move');
    if(stick[0]||stick[1])[right,up]=stick;
    if(up||right)dest=null;
    let dx=right*.771+up*.637,dz=right*.637-up*.771;
    if(dest){
      const d=dist(dest);
      if(d<(dest.target?1.24:.09)){const p=dest.target;dest=null;if(p)act(p);}
      else {dx=(dest.x-s.x)/d;dz=(dest.z-s.z)/d;}
    }
    const moving=Math.hypot(dx,dz)>.065;
    if(moving){
      angle=Math.atan2(dx,dz);
      s.x=Math.max(-12,Math.min(12,s.x+dx*dt*4.6));s.z=Math.max(-12,Math.min(12,s.z+dz*dt*4.6));
    }
    const near=nearest();swing=Math.max(0,swing-dt*3.45);
    if(held&&tool===3&&!swing)act();
    const label=near?.kind==='bed'?(mature(s.beds[near.i])?'🌾 收获':!unlocked(s,near.i)?'🪧 扩建':['⛏️ 耕作','🌱 播种','🚿 浇水','💦 喷洒','✨ 互动','✨ 互动'][tool]):
      ({Tree:'🪓 砍树',Rock:'🔨 采石',Tank:'💧 补水',Coop:'🥚 拾蛋',Hive:'🍯 采蜜',Chest:'📦 出货',Kitchen:'🍳 料理',Cottage:'🛌 睡觉'} as Record<string,string>)[near?.kind??'']??'✨ 互动';
    if(lastGo!==label){lastGo=label;go.innerHTML='<span>'+label.split(' ')[0]+'</span>'+label.split(' ')[1];}
    view.frame(s,elapsed,moving,angle,near,close,tool,swing);
  }
  $('[data-do=guest]').hidden=!flags?.guests;
  if(local)$('.login p').textContent='游戏进度保存在本机';
  authMode('login');
  void checkEmailSupport();
  void enter('resume');
  return {step,dispose(){cancelTick();file?.dispose();clearToast();abort.abort();void audio?.close();view.dispose();root.remove();}};
}

defineSystem({
  name:'homestead',phase:'logic',
  init(world){
    const host=web.current();
    if(host)world.runtimeData.set('farm',start(host,world));
  },
  update({world,dt}){(world.runtimeData.get('farm') as ReturnType<typeof start>|undefined)?.step(dt);},
  dispose(world){(world.runtimeData.get('farm') as ReturnType<typeof start>|undefined)?.dispose();world.runtimeData.delete('farm');},
});
