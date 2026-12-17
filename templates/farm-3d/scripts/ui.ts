import { type GameUser } from '@aige/sdk';
import { buildings, goods, costs, recipes, orders, type Farm } from './rules';
import { css } from './skin';
export const markup = `<style>${css}</style>
<div class="hud" hidden>
<div class="rain" hidden></div>
<div class="tl"><div class="row"><div class="pill">⚡<div class="bar"><i></i></div></div><div class="pill money"></div><div class="pill stars"></div></div>
<div class="guide"><button data-do="guide">📋 牧场起步指南 ▾</button><div></div></div></div>
<div class="tr"><div class="date"></div><div class="row">
<button data-do="view">🎥 斜俯视</button><button data-do="sound" title="开关音效">🔊</button><button data-do="profile"></button></div><small class="sync"></small></div>
<div class="stick"><i></i><small>拖动行走</small></div>
<div class="actions row"><button data-do="shop">🛒 商店</button><button data-do="buildings">🔨 建造</button><button data-do="orders">🍳 订单</button><button data-do="sleep">🛌 睡觉</button></div>
<button class="go" title="空格 / E"></button><div class="tools row"></div></div>
<div class="shade" hidden><div class="card panel"></div></div>
<div class="sky"><form class="card login">
<h2>🦊🌱 暖阳牧场物语 3D</h2><p>登录后自动同步存档，并记录你的牧场日常</p>
<div class="tabs"><button type="button" class="active" data-do="login">登录</button><button type="button" data-do="register">注册</button></div>
<label>邮箱<input type="email" name="account" placeholder="请输入邮箱地址" required autocomplete="email" inputmode="email" maxlength="254"></label>
<label class="password">密码<input name="password" type="password" required placeholder="至少 6 位" autocomplete="current-password" minlength="6" maxlength="128"></label>
<div class="confirmation" hidden><label>注册验证码<input name="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="10" pattern="[0-9]{6,10}" placeholder="输入最新邮件中的数字" disabled></label>
<button type="button" class="link" data-do="resend">重新发送确认邮件</button></div>
<button class="green enter" type="submit">进入牧场</button>
<button type="button" class="link" data-do="confirm" hidden>已有验证码 / 未收到确认邮件</button>
<button type="button" class="link" data-do="guest">免登录游玩</button>
<div class="error" role="status"></div>
<p class="legal">山雀云 · 邮箱账号可跨设备续玩。<br>免登录进度与邮箱存档分开。</p>
</form></div>
<div class="toast" hidden></div>`;
const btn=(op:string,label:string,ok=true,style='green')=>'<button class="'+style+'" data-do="'+op+'" '+(ok?'':'disabled')+'>'+label+'</button>';
const item=(name:string,desc:string,action:string)=>'<div class="item"><div>'+name+'<small>'+desc+'</small></div>'+action+'</div>';
const tag=(i:number)=>goods[i][0]+' '+goods[i][1];
const escape=(text:string)=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
export const pad=(n:number)=>String(Math.floor(n)).padStart(2,'0');
export function panel(s:Farm,user:GameUser,what:string,flags?:Record<string,boolean>) {
  let title='',body='',tabs='';
  const pair=(a:string,b:string,one:string,two:string)=>'<div class="tabs">'+btn(a,one,true,what===a?'active':'')+btn(b,two,true,what===b?'active':'')+'</div>';
  if(what==='shop'||what==='ship'){
    title='🛒 暖阳种子店与出货箱'; tabs=pair('shop','ship','🌱 购买种子','📦 农场出货');
    if(what==='shop') goods.slice(0,5).forEach((g,i)=>body+=item(tag(i)+'种子（持有 '+s.seeds[i]+'）',g[4]+' 天成熟 · '+(i===3?'可持续采摘 · ':'')+'果实售价 🪙'+g[2],btn('buy:'+i,'🪙 '+g[3]+' 买1包',s.coins>=g[3]!)));
    else {
      s.bag.forEach((n,i)=>{if(n)body+=item(tag(i)+' ×'+n,'单价 🪙'+goods[i][2],btn('sell:'+i,'全部出货 +'+n*goods[i][2]));});
      body||='<p>背包里还没有农产或料理，快去菜园收获吧！</p>';
    }
  } else if(what==='buildings'||what==='land'){
    title='🔨 牧场建造与土地扩建';tabs=pair('buildings','land','🏡 牧场设施','🪧 扩建菜园');
    buildings.forEach(([icon,name,c,w,r,desc],i)=>{
      if((i>=4)!==(what==='land'))return;
      const price='🪙'+c+(w?' 🪵'+w:'')+(r?' 🪨'+r:'');
      body+=item(icon+' '+name,desc,btn('build:'+i,s.built[i]?'已建成':price,!s.built[i]&&s.coins>=c&&s.wood>=w&&s.stone>=r));
    });
  } else if(what==='orders'||what==='kitchen'){
    title='🍳 农场餐厅订单与料理';tabs=pair('orders','kitchen','📋 今日订单','🥘 田园烹饪');
    if(what==='orders')orders(s.day).forEach(([who,id,n,c,score],i)=>body+=item(who+'：'+tag(id)+' ×'+n,'持有 '+s.bag[id]+' · 奖励 🪙'+c+' + ★'+score/100,btn('deliver:'+i,s.delivered[i]?'已交付':'交付订单',!s.delivered[i]&&s.bag[id]>=n)));
    else {
      if(!s.built[3])body+=item('🔒 尚未建造红砖田园料理台','先建料理台，再把农产加工为美食。',btn('buildings','去建造'));
      recipes.forEach((_,i)=>body+=item(tag(7+i)+' · 🪙'+goods[7+i][2],costs(i).map(c=>tag(c.id)+' '+s.bag[c.id]+'/'+c.n).join(' + '),btn('cook:'+i,'烹饪',s.built[3]&&costs(i).every(c=>s.bag[c.id]>=c.n))));
    }
  } else if(what==='seeds'){
    title='🌱 选择种子';
    goods.slice(0,5).forEach((g,i)=>body+=item(tag(i),g[4]+' 天成熟 · 剩余 '+s.seeds[i],s.seeds[i]?btn('seed:'+i,'选用'):btn('shop','去商店')));
  } else if(what==='board'){
    title='🏆 牧场排行榜';
    body='<div class="tabs">'+btn('ranks:wealth','财富榜')+btn('ranks:harvest','收获榜')+'</div><p>按个人最高纪录排名 · 同分并列</p><div class="scores"></div>';
  } else if(what==='profile'){
    title='📊 我的牧场数据';
    body='<p>'+escape(user.name)+' · '+(user.guest?'游客牧场':'账号牧场')+' · '+(flags?.saves?'服务器存档':'本机存档')+'</p><div class="row">'+
      (flags?.leaderboard?btn('board','🏆 排行榜'):'')+(flags?.rewards?btn('checkin','📅 每日签到',true,''):'')+'</div><br><div class="stats">'+
      ['游戏天数','金币','收获次数','操作总数','游玩时长','记录条数'].map((k,i)=>'<div><b>'+['第 '+s.day+' 天',s.coins,s.harvests,s.actions,Math.floor(s.seconds/60)+' 分',s.history.length][i]+'</b>'+k+'</div>').join('')+'</div><h4>最近动态</h4><div class="records">'+
      s.history.slice(0,12).map(([ts,msg])=>{const d=new Date(ts);return (d.getMonth()+1)+'/'+d.getDate()+' '+pad(d.getHours())+':'+pad(d.getMinutes())+' · '+escape(msg);}).join('<br>')+'</div>'+
      '<div class="row">'+btn('close','继续经营')+btn('save','立即保存',true,'')+(flags?btn('logout',user.guest?'返回登录页':'退出登录',true,''):'')+'</div>';
  } else if(what==='sleep'){
    title='🌙 结束这一天';
    body='<p>已浇水的作物会生长一天，体力将恢复，今日订单会刷新。还有 '+s.beds.filter(b=>b.plant>=0&&!b.wet).length+' 块种植地没浇水。</p><div class="row">'+btn('next','睡到明天')+btn('close','再逛逛',true,'')+'</div>';
  } else if(what==='conflict'){
    title='存档版本已变化';body='<p>当前账号已切换或其他窗口已保存。为避免覆盖，新进度尚未写入。请重新载入服务器存档。</p>'+btn('reload','重新载入');
  }
  return '<div class="title">'+title+(what==='conflict'?'':btn('close','✕',true,''))+'</div>'+tabs+(tabs?'<div class="summary">🪙 '+s.coins+'　🪵 '+s.wood+'　🪨 '+s.stone+'　★ '+s.rating/100+'</div>':'')+body;
}
