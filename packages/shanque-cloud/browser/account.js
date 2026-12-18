(()=>{
const api=window.workshop,$=s=>document.querySelector(s),dialog=$('#account'),form=dialog.querySelector('form'),msg=$('#feedback'),login=$('#signin'),join=$('#join');
if(!api){login.hidden=join.hidden=true;return}
let me=null, mode='', challenge, busy=false;
const titles={login:'登录',register:'注册账号',forgot:'忘记密码',reset:'重设密码',verify:'验证邮箱',profile:'我的工坊',pending:'查收确认邮件'};
function draw(){
  const signed=me&&!me.guest;
  login.textContent=signed?me.nickname:'登录';join.hidden=!!signed;
}
function panel(next,message=''){
  mode=next;$('#formTitle').textContent=titles[next];msg.textContent=message;
  for(const el of dialog.querySelectorAll('[data-for]')){
    el.hidden=!el.dataset.for.split(' ').includes(mode);
    const input=el.querySelector('input');if(input)input.disabled=el.hidden
  }
  $('#submit').textContent=({forgot:'发送重置邮件',verify:'确认注册',profile:'保存用户名',pending:'重新发送',reset:'确认重设'})[mode]||titles[mode];
  $('#password').autocomplete=mode==='login'?'current-password':'new-password';
  $('#password').value='';$('#otp').value='';
  if(mode==='profile'){$('#accountEmail').textContent=me.account;$('#nickname').value=me.nickname}
  if(!dialog.open)dialog.showModal()
}
login.onclick=()=>!busy&&panel(me&&!me.guest?'profile':'login');
join.onclick=()=>!busy&&panel('register');
dialog.onclick=e=>{if(busy)return;const action=e.target.dataset.mode;if(action)panel(action);if(e.target.id==='close')dialog.close()};
dialog.onclose=()=>{challenge=null;form.reset()};
dialog.oncancel=e=>{if(busy)e.preventDefault()};
async function run(fn){
 if(busy)return;busy=true;$('#submit').disabled=true;msg.textContent='请稍候…';
 try{await fn()}catch(e){msg.textContent=e.name==='TypeError'?'服务连接失败，请稍后重试':e.message}
 finally{busy=false;$('#submit').disabled=false}
}
$('#logout').onclick=()=>run(async()=>{await api.logout();me=null;draw();dialog.close()});
form.onsubmit=e=>{
 e.preventDefault();
 run(async()=>{
 const email=$('#email').value.trim(),pass=$('#password').value,code=$('#otp').value.trim();
 if(mode==='register'){
   const result=await api.register(email,pass);
   if(typeof result==='function'){challenge=result;return panel('verify','请输入邮箱收到的验证码')}
   if(!result)return panel('pending','点击邮件中的确认链接后，返回这里登录并设置用户名。');
   me=result
 }else if(mode==='pending'){await api.resend(email);msg.textContent='请检查邮箱及垃圾邮件。';return}
 else if(mode==='verify'){me=await challenge(code)}
 else if(mode==='forgot'){
   challenge=await api.recover(email);
   return challenge?panel('reset','请填写邮件验证码和新密码。'):panel('login','如邮箱已注册，请打开邮件中的重置链接。')
 }else if(mode==='reset'){await challenge(code,pass);await api.logout();return panel('login','密码已更新，请重新登录。')}
 else if(mode==='profile'){me=await api.rename(me,$('#nickname').value)}
 else me=await api.login(email,pass);
 draw();
 if(mode!=='profile'&&me.nickname==='玩家'+me.id.slice(0,6))return panel('profile','为你的游戏角色取一个默认名字。');
 dialog.close()
 })
};
async function refresh(){
 if(busy||dialog.open)return;
 try{const u=await api.current();if(!busy&&!dialog.open){me=u;draw();$('#network').textContent=''}}
 catch(e){
   me=null;draw();
   const reason=e.message==='云开发组件加载失败'?'登录组件加载失败':e.status===401?'登录已过期':e.name==='TypeError'?'浏览器连接失败':e.message==='工坊云服务连接失败，请重新登录或重试'?'玩家资料暂不可用':'账号服务暂未连接';
   $('#network').textContent=reason+'，仍可游客试玩';
 }
}
// Coalesce focus storms. No polling while a game is open.
let lastFocus=Date.now(), focusBusy=false;
window.addEventListener('focus',async()=>{
 if(document.hidden||busy||dialog.open||focusBusy||Date.now()-lastFocus<30000)return;
 lastFocus=Date.now();focusBusy=true;
 try{await refresh()}finally{focusBusy=false}
});
refresh().then(()=>{if(location.hash==='#forgot')panel('forgot');else if(location.hash==='#account')login.click()})
})();