import { hubEnglish } from './hub-en';

export function launcherPage(o: { token: string; version: string; host: string; project: string }): string {
  const boot=JSON.stringify(o).replace(/</g,'\\u003c');
  return String.raw`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>山雀 Hub · 山雀 AIGE · 启动器</title>
<link rel="icon" href="./shanque-128.png">
<style>
*{box-sizing:border-box}body{margin:0;background:#10151d;color:#eef3fa;font:14px/1.55 "Segoe UI","Microsoft YaHei",sans-serif;color-scheme:dark}
header,.row,nav,.actions,.status,.brand{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
header{padding:18px 5%;background:#151d29;border-bottom:1px solid #293546;gap:16px}
.brand{font-size:20px;font-weight:650;letter-spacing:.3px}
nav{gap:4px}button,input,select{font:inherit;color:inherit;border:1px solid #344356;border-radius:7px;padding:8px 14px;background:#202b39}
button{cursor:pointer;white-space:nowrap}button:hover{border-color:#8abef7;background:#2b394c}button:disabled{opacity:.45;cursor:default}
button.primary{color:#0d2136;background:#92c8ff;border-color:transparent;font-weight:600}button.primary:hover{background:#badaff}
nav button{background:none;border-color:transparent;color:#adbed3}nav button[aria-selected=true]{background:#263950;color:#aad3ff}
.right{margin-left:auto}main{max-width:1230px;margin:auto;padding:36px 5%}
h1{margin:0;font-size:26px;letter-spacing:.3px}h2{font-size:17px;margin:0}p{margin:5px 0 18px}
small,.dim,.path{font-size:13px;color:#9cacc2}.path{overflow-wrap:anywhere;margin-top:6px;font-family:Consolas,monospace}
input{background:#101721;min-width:0;width:100%}input:focus,select:focus{outline:2px solid #87c4ff}
#online{margin:18px 0 28px;padding:18px 20px;border:1px solid #365575;border-radius:12px;background:linear-gradient(110deg,#1b3045,#16202e)}
.release{border-top:1px solid #344458;margin-top:12px;padding-top:12px}.release strong{min-width:76px}
#search{max-width:240px}#list{display:grid;gap:13px;margin:18px 0}
article{border-radius:12px;border:1px solid #2a3647;background:#18212e;padding:20px}
article.focus{border-color:#598abc}.badge{background:#243349;color:#b9d9ff;padding:3px 9px;border-radius:5px;font-size:12px}
.status{font-size:13px;color:#afbed1;gap:7px}.status:before{display:inline-block;content:'';width:7px;height:7px;border-radius:99px;background:currentColor}
.live{color:#7cddbe}.warn{color:#ffc17f}.actions{border-top:1px solid #2c3849;margin-top:17px;padding-top:15px}
code{color:#a4d0ff;font-size:13px}.info{flex:1;min-width:150px}dialog{background:#192432;color:inherit;border:1px solid #3d5369;border-radius:13px;width:min(92%,520px);padding:25px}
dialog::backdrop{background:#070b12b8}label{display:block;margin:16px 0 6px}select{width:100%}#message:empty,#error:empty{display:none}
#message,#error{margin-top:14px;padding:10px 14px;background:#203341;border-radius:7px;overflow-wrap:anywhere}
[hidden]{display:none!important}.empty{padding:38px 18px;text-align:center;border:1px dashed #354963;border-radius:10px}
@media(max-width:690px){header{gap:14px;padding:12px 4%}main{padding:22px 4%}header .right{display:none}#search{order:3;max-width:none}.actions .info{flex-basis:100%}article{padding:15px}button{padding:8px 11px}}
</style></head>
<body><header><div class="brand"><img src="./shanque-128.png" width="37" height="37" alt=""><span id="brand">山雀 Hub</span></div>
<nav><button id="projects">工程</button><button id="engines">引擎</button><button id="sites">工坊发布</button></nav><div class="dim right" id="host"></div><button id="language" type="button">EN</button></header>
<main><div class="row"><h1 id="heading"></h1><input class="right" id="search" type="search" aria-label="搜索" placeholder="搜索名称、目录或构建"><button class="primary" id="add"></button></div>
<p id="desc" class="dim"></p><div id="message" role="status"></div><section id="online" hidden></section><div id="list"></div><div class="dim" id="summary"></div></main>
<dialog id="dialog"><form id="form"><h2 id="title"></h2><p class="dim" id="help"></p><div id="fields"></div><div class="warn" id="error"></div><div class="actions"><button type="button" class="right" id="cancel">取消</button><button class="primary" id="save">保存</button></div></form></dialog>
<script>
const boot=${boot}, $=id=>document.getElementById(id);
const el=(tag,text,cls='')=>{const e=document.createElement(tag); e.textContent=text;e.className=cls;return e};
let source='zip',checked=false,releases=[],engines=[],projects=[],tab='projects',busy=false,serial=0;
const short=id=>id?.slice(0,10)||'';
const engineName=e=>e.host&&e.name==='当前引擎'?t(e.name):e.name;
const label=e=>engineName(e)+' · '+e.version+' · '+short(e.build);
const english=${JSON.stringify(hubEnglish)};
const storageKey='shanque.editor.locale';
const isLocale=v=>v==='en'||v==='zh-CN';
const pageUrl=new URL(location.href);
let locale=pageUrl.searchParams.get('lang');
if(isLocale(locale)){
  try{localStorage.setItem(storageKey,locale)}catch{}
  pageUrl.searchParams.delete('lang');
  history.replaceState(history.state,'',pageUrl);
}else{
  locale='zh-CN';
  try{if(localStorage.getItem(storageKey)==='en')locale='en'}catch{}
}
const t=key=>locale==='en'&&Object.hasOwn(english,key)?english[key]:key;
// The API also supplies progress and validation text. Match known templates only.
function diagnostic(msg){
  if(!msg||locale!=='en')return msg;
  if(Object.hasOwn(english,msg))return t(msg);
  const requirement=msg.match(/^工程要求 (.+)，所选版本为 (.+)。请使用“升级工程”备份并校验。$/);
  if(requirement)return 'Project requires '+requirement[1]+', selected version '+requirement[2]+'. Use Upgrade to back up and validate.';
  const pin=msg.match(/^工程需要 (.+)，请绑定匹配的引擎。$/);
  if(pin)return 'Project requires '+pin[1]+'. Pin a compatible engine.';
  const failure=msg.match(/^(.+?)失败：(.+)$/);
  if(failure&&failure[1]!=='预编译包安装')return diagnostic(failure[1])+' failed · '+diagnostic(failure[2]);
  for(const prefix of ['下载预编译 ZIP ·','下载源码 ·','预编译包安装失败：','目标引擎校验未通过：','需要真实目录，不支持链接：','工程含链接或特殊文件，无法完整备份：','工程正在维护或目录不可写：','不是山雀项目（目录里没有 project.json）：','未找到']){
    if(msg.startsWith(prefix)){
      const rest=msg.slice(prefix.length).trimStart();
      return t(prefix).trimEnd()+' '+(prefix==='预编译包安装失败：'?diagnostic(rest):rest);
    }
  }
  return msg;
}
function localize(){
  document.documentElement.lang=locale;
  document.title=t('山雀 Hub · 山雀 AIGE · 启动器');
  for(const [id,key] of Object.entries({brand:'山雀 Hub',projects:'工程',engines:'引擎',sites:'工坊发布',cancel:'取消',save:'保存'}))$(id).textContent=t(key);
  $('search').setAttribute('aria-label',t('搜索'));
  $('search').placeholder=t('搜索名称、目录或构建');
  $('host').textContent=t('本机  /  ')+location.port+'   ·   Hub '+boot.version;
  $('language').textContent=locale==='en'?'中文':'EN';
  $('language').lang=locale==='en'?'zh-CN':'en';
  $('language').title=locale==='en'?'Switch to Simplified Chinese':'切换为英语';
}
$('language').onclick=()=>{
  if(busy||$('dialog').open)return;
  const draft=tab==='sites'?[...$('list').querySelectorAll('input')].map(i=>i.value):[];
  locale=locale==='en'?'zh-CN':'en';
  try{localStorage.setItem(storageKey,locale)}catch{}
  localize();tell('');render();
  if(draft.length)$('list').querySelectorAll('input').forEach((i,n)=>i.value=draft[n]);
};
const tell=(s,w=false)=>{$('message').textContent=s;$('message').className=w?'warn':'live'};
async function api(route,data){
  const r=await fetch('/api/'+route,{method:data?'POST':'GET',headers:{'content-type':'application/json','x-aige-launcher-token':boot.token},body:data?JSON.stringify(data):undefined});
  const j=await r.json();if(!j.ok)throw Error(diagnostic(j.error?.message)||t('操作失败'));return j;
}
async function action(fn){
  if(busy)return;busy=true;$('language').disabled=true;serial++;$('save').disabled=$('cancel').disabled=true;
  const help=$('help').textContent;
  try{await fn();$('dialog').close();await refresh()}
  catch(e){if($('dialog').open){$('help').textContent=help;$('error').textContent=e.message}else tell(e.message,true)}
  finally{busy=false;$('language').disabled=false;$('save').disabled=$('cancel').disabled=false}
}
function button(text,fn,cls=''){const b=el('button',text,cls);b.onclick=()=>{if(!busy)fn()};return b}
function modal(title,help,fields,submit,save=t('保存')){
  $('fields').replaceChildren();$('error').textContent='';$('title').textContent=title;$('help').textContent=help;$('save').textContent=save;
  for(const [id,name,options] of fields){
    const l=el('label',name);l.htmlFor=id;
    const input=el(options?'select':'input','');input.id=id;input.name=id;input.required=id!=='name';
    if(options)for(const o of options) input.add(new Option(o.text||label(o),o.build));
    $('fields').append(l,input);
  }
  $('form').onsubmit=e=>{e.preventDefault();action(()=>submit(Object.fromEntries(new FormData($('form')))))};
  $('dialog').showModal();
}
$('dialog').oncancel=e=>{if(busy)e.preventDefault()};
$('cancel').onclick=()=>$('dialog').close();
$('add').onclick=()=>tab==='engines'?
  modal(t('登记本机引擎'),t('仅添加你信任的已构建目录。启动工程时会执行该目录内的程序。'),[['home',t('引擎根目录（绝对路径）')],['name',t('显示名称（选填）')]],async d=>{await api('hub/register',d);tell(t('已登记引擎，现可在工程中绑定。'))},t('登记')):
  modal(t('添加已有工程'),t('填写包含 project.json 的目录。添加后可以选择构建，不会立即打开工程。'),[['project',t('工程目录（绝对路径）')]],async d=>{await api('hub/add',d);tell(t('工程已添加。'))},t('添加'));
function bind(p){
  const available=engines.filter(e=>e.available);
  if(!available.length)return tell(t('请先登记可用引擎。'),true);
  modal(t('绑定引擎 · ')+p.name,t('工程要求 ')+(p.range||t('不限'))+t('。写入 shanque.engine.json，切换时保留上一份版本锁。切换运行中的工程前请先保存并停止后台。'),[['build',t('选择构建'),available]],async d=>{await api('hub/bind',{...d,project:p.path});tell(t('已保存工程版本绑定。'))},t('绑定'));
  $('build').value=available.find(e=>e.build===p.lock?.build)?.build||available.find(e=>e.preferred)?.build||available[0].build;
}
function online(){
  action(async()=>{
    tell(t('正在检查 GitHub 上的版本…'));
    const {versions}=await api('hub/online?source='+source);checked=true;
    releases=versions;tell(t('已检查 GitHub · ')+new Date().toLocaleTimeString(locale));render();
  });
}
function install(v){
  const zip=source==='zip';
  modal(t('安装 ')+v.ref+(zip?t(' · 预编译 ZIP'):' · '+short(v.commit)),zip?
    t('从 GitHub Releases 下载 Windows x64 便携包，校验 SHA-256 后独立安装。内含 Node.js，无需 Git 或 pnpm。'):
    t('从 IvanYangYangXi/shanque-aige 下载此提交，在独立目录安装依赖并构建。需要 Git、Node.js 24+ 和 pnpm 12。'),[],async()=>{
    const progress=async()=>{try{const r=await api('hub/progress');if(r.progress&&busy)$('help').textContent=diagnostic(r.progress)+'…'}catch{}};
    const timer=setInterval(progress,1000);
    try{
      $('help').textContent=t('正在核对版本…');
      const {engine}=await api('hub/install',{ref:v.ref,commit:v.commit,source});
      tell(t('已安装 ')+label(engine)+t('。可设为默认，或在工程页选择“升级工程”。'));render();
    }finally{clearInterval(timer)}
  },zip?t('下载并安装'):t('安装并构建'));
}
function upgrade(p,selected){
  const options=engines.filter(e=>e.available&&e.build!==p.lock?.build)
    .sort((a,b)=>Number(a.build===selected?.build)-Number(b.build===selected?.build)||b.version.localeCompare(a.version,'en',{numeric:true}));
  if(!options.length)return tell(t('请先在引擎页安装或登记另一份构建。'),true);
  modal(t('升级工程 · ')+p.name,t('当前：')+(selected?label(selected):p.range||t('未绑定'))+t('。先完整备份，再用目标引擎校验副本。通过后会将工程版本要求和版本锁更新为目标构建。请先保存并关闭外部编辑工具。'),[['build',t('目标引擎'),options]],async d=>{
    $('help').textContent=t('正在完整备份并验证工程副本，请勿修改工程文件…');
    const r=await api('hub/upgrade',{project:p.path,build:d.build,confirm:true});
    tell(t('已升级至 ')+label(r.engine)+t('，原工程已备份。')+(r.warnings?t('校验有 ')+r.warnings+t(' 条警告。'):''));
  },t('备份并升级'));
}
const size=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(1)+' MB';
function backup(p){
  action(async()=>{
    tell(t('正在备份并校验 ')+p.name+'…');
    const {snapshot:s}=await api('hub/backup',{project:p.path});
    tell(t('完整备份已保存 · ')+s.files+t(' 个文件 · ')+size(s.bytes)+t('。可在“回退”中查看。'));
  });
}
async function restore(p){
  try{
    const {snapshots}=await api('hub/history?project='+encodeURIComponent(p.path));
    if(!snapshots.length)return tell(t('还没有可用的备份。'),true);
    const reason={manual:t('手动备份'),upgrade:t('升级前'),restore:t('回退前')};
    const items=snapshots.map(s=>({build:s.id,text:new Date(s.at).toLocaleString(locale)+' · '+reason[s.reason]+' · '+(s.version||t('未知'))+' · '+size(s.bytes)}));
    modal(t('回退工程 · ')+p.name,t('将整体恢复选定时间的文件与版本锁。当前工程会另存为还原点，之后可以恢复。'),[['id',t('选择完整备份'),items]],async d=>{
      $('help').textContent=t('正在校验备份并恢复工程…');
      await api('hub/restore',{id:d.id,project:p.path,confirm:true});
      tell(t('已恢复完整工程，回退前的状态也已保存。'));
    },t('保存当前状态并回退'));
    const detail=el('div','','path');$('fields').append(detail);
    const show=()=>{const s=snapshots.find(s=>s.id===$('id').value);
      const after=engines.find(e=>s.pinned===false?e.preferred:e.build===s.build);
      detail.textContent=s.files+t(' 个文件 · 备份时构建 ')+(short(s.build)||t('未知'))+t(' · 回退后')+(s.pinned===false?t('跟随当前默认引擎'):t('使用原绑定'))+t('：')+(after?.available?label(after):t('需重新登记匹配的引擎'))+t(' · 备份编号 ')+s.id;};
    $('id').onchange=show;show();
  }catch(e){tell(e.message,true)}
}
function renderOnline(){
  const panel=$('online');panel.replaceChildren();panel.hidden=tab!=='engines';
  if(panel.hidden)return;
  const top=el('div','','row');
  top.append(el('h2',t('GitHub 在线安装')),el('span','IvanYangYangXi / shanque-aige','dim'),button(t('检查更新'),online,'right'));
  panel.append(top);
  const modes=el('div','','row release');
  for(const [key,name] of [['zip',t('预编译 ZIP')],['git',t('Git 源码')]]){
    const b=button(name,()=>{source=key;checked=false;releases=[];renderOnline();online()},source===key?'primary':'');
    b.setAttribute('aria-pressed',String(source===key));modes.append(b);
  }
  modes.append(el('span',source==='zip'?t('正式版 · Windows x64 · 免编译'):t('稳定主线、维护分支与标签 · 本机构建'),'dim'));
  panel.append(modes);
  if(checked&&!releases.length)panel.append(el('p',t('当前平台暂无正式 ZIP，请切换到 Git 源码。'),'warn'));
  for(const v of releases){
    const row=el('div','','row release'),tag=el('code',short(v.commit));tag.title=v.commit;
    const installed=engines.some(e=>e.available && (source==='zip'?e.source==='zip'&&e.ref===v.ref:e.source!=='zip'&&e.commit===v.commit));
    const update=engines.some(e=>source==='zip' ? e.source==='zip' && e.ref?.split('.').slice(0,2).join('.')===v.ref.split('.').slice(0,2).join('.') && e.ref.localeCompare(v.ref,'en',{numeric:true})<0 : e.source!=='zip' && e.ref===v.ref && e.commit!==v.commit);
    row.append(el('strong',v.ref),tag,el('span',source==='zip'?'GitHub Release':v.ref==='main'?t('稳定主线'):v.ref.startsWith('release/')?t('版本维护'):t('版本标签'),'dim'),
      installed?el('span',t('已安装'),'right live'):button(update?t('安装更新'):t('安装'),()=>install(v),'right primary'));
    panel.append(row);
  }
}
function run(p,cmd){
  if(cmd!=='start'&&!confirm((cmd==='stop'?t('停止'):t('重启'))+t('「')+p.name+t('」的后台？请先保存修改。')))return;
  action(async()=>{tell(t('正在处理 ')+p.name+'…');const r=await api(cmd,{project:p.path});
    if(cmd==='start'){const target=new URL(r.url,location.href);target.searchParams.set('lang',locale);location.assign(target);return}
    tell(cmd==='stop'?t('后台已停止。'):t('后台已重启。'));
  });
}
function card(name,dir,status,cls){
  const box=el('article',''),top=el('div','','row'),foot=el('div','','actions');
  top.append(el('h2',name),el('span',status,'right status '+cls));
  box.append(top,el('div',dir,'path'),foot);$('list').append(box);return {top,foot,box};
}
function project(p){
  const selected=p.lock?engines.find(e=>e.build===p.lock.build):engines.find(e=>e.preferred);
  const {top,foot,box}=card(p.name,p.path,p.running?t('运行中 · ')+p.pid:p.exists?t('未运行'):t('目录缺失'),p.running?'live':'');
  if(p.path===boot.project)box.className='focus';
  const ok=p.exists&&!p.error&&selected?.available;
  const text=diagnostic(p.error)||(!ok?t('构建不可用 · ')+short(p.lock?.build):(p.lock?t('已绑定 · '):t('使用默认 · '))+label(selected));
  foot.append(el('div',text,'info '+(ok?'dim':'warn')));
  if(p.range)top.insertBefore(el('span',p.range,'badge'),top.lastChild);
  if(!p.running){
    if(p.exists&&!p.error)foot.append(button(t('完整备份'),()=>backup(p)),button(t('升级工程'),()=>upgrade(p,selected)));
    foot.append(button(t('回退'),()=>restore(p)));
  }
  if(p.exists)foot.append(button(t('绑定版本'),()=>bind(p)));
  if(p.running)foot.append(button(t('停止'),()=>run(p,'stop')),button(t('重启'),()=>run(p,'restart')));
  const open=button(p.running?t('打开编辑器'):t('启动工程'),()=>run(p,'start'),'primary');open.disabled=!ok;foot.append(open);
}
function engine(e){
  const {top,foot}=card(engineName(e),e.home,e.available?t('可用'):t('缺失或已改变'),e.available?'live':'warn');
  top.insertBefore(el('span',e.version,'badge'),top.lastChild);
  if(e.preferred)top.insertBefore(el('span',t('默认'),'badge'),top.lastChild);
  const info=el('div','','info');const hash=el('code',short(e.build));hash.title=e.build;
  const bound=projects.filter(p=>p.lock?.build===e.build);
  info.append(hash,el('span','  ·  '+bound.length+t(' 个绑定工程'),'dim'));foot.append(info);
  if(!e.preferred&&e.available)foot.append(button(t('设为默认'),()=>action(async()=>{await api('hub/default',{build:e.build});tell(t('已更新默认引擎。已绑定工程不受影响。'))})));
  if(!e.host&&!e.preferred)foot.append(button(t('移除登记'),()=>{if(confirm(t('仅移除登记，保留磁盘文件。')+bound.length+t(' 个绑定工程将需要重新登记本构建。'))) action(async()=>{await api('hub/remove',{build:e.build});tell(t('已移除登记。'))})}));
}
function renderSites(){
  $('heading').textContent=t('工坊发布');
  $('desc').textContent=t('从已构建的公开静态站仓库发布。账号、存档及数据库结构不会随网页迁移。');
  $('online').hidden=true;$('list').replaceChildren();
  const repo=el('input',''),env=el('input','');
  for(const [id,input,title] of [['repo',repo,t('GitHub 所有者/仓库名')],['env',env,t('CloudBase 环境 ID')]]){
    input.value=localStorage.getItem('sq.site.'+id)||'';
    input.placeholder=title;input.style.width='100%';
    const label=el('label',title);label.append(input);$('list').append(label);
    input.onchange=()=>localStorage.setItem('sq.site.'+id,input.value.trim());
  }
  for(const [site,name,info] of [['cloudbase',t('国内站 · CloudBase'),t('仅上传至与仓库同名的子目录。请先在本机绑定环境与 CLI。')],['pages',t('海外站 · GitHub Pages'),t('仅快进更新 gh-pages 分支。保留 Supabase 后台。')]]){
    const {foot}=card(name,info,t('静态网站'),'');
    foot.append(button(t('预览发布'),async()=>{
      const args={repo:repo.value.trim(),env:env.value.trim(),site};
      busy=true;$('language').disabled=true;tell(t('正在核对主分支…'));
      try{
        const preview=await api('hub/workshop',{...args,action:'preview'});
        tell('');
        if(tab!=='sites')return;
        modal(t('确认发布到')+name,preview.target+' · '+args.repo+' · '+preview.sha+t('。将更新线上静态文件。'),[],async()=>{
          tell(t('正在发布…'));
          try{await api('hub/workshop',{...args,action:'deploy',sha:preview.sha,target:preview.target})}
          catch(e){tell(t('发布未确认，请核对线上文件。'),true);throw e}
          tell(t('已提交发布 · ')+preview.target+' · '+short(preview.sha)+t('，请检查线上页面。'));
        },t('发布此版本'));
      }catch(e){tell(e.message,true)}finally{busy=false;$('language').disabled=false}
    },'primary'));
  }
  $('summary').textContent=t('只填写公开标识，请勿填写令牌或私钥。');
}
function render(){
  const isProject=tab==='projects',all=isProject?projects:engines;
  for(const k of ['projects','engines','sites'])$(k).setAttribute('aria-selected',String(tab===k));
  $('search').hidden=$('add').hidden=tab==='sites';
  if(tab==='sites'){renderSites();return}
  $('heading').textContent=isProject?t('我的工程'):t('本机引擎');
  $('desc').textContent=isProject?t('停止后台后可备份、升级或回退工程。已绑定的工程按指定构建打开。'):t('同版本号的不同构建以指纹区分。默认引擎用于未绑定工程。');
  $('add').textContent=isProject?t('＋ 添加工程'):t('＋ 登记引擎');
  const q=$('search').value.trim().toLowerCase();
  const shown=all.filter(p=>[p.name,p.path,p.home,p.version,p.lock?.build,p.build].join(' ').toLowerCase().includes(q));
  renderOnline();$('list').replaceChildren();shown.forEach(isProject?project:engine);
  if(!shown.length)$('list').append(el('div',q?t('没有匹配项'):isProject?t('点击“添加工程”导入已有山雀工程。'):t('请登记已构建的引擎。'),'empty dim'));
  $('summary').textContent=projects.length+t(' 个工程   ·   ')+projects.filter(p=>p.running).length+t(' 个运行中   ·   ')+engines.length+t(' 个引擎构建');
}
async function refresh(){
  const n=++serial;
  try{const r=await api('hub/state'+(boot.project?'?project='+encodeURIComponent(boot.project):''));
    if(n!==serial)return;
    if(JSON.stringify([engines,projects])!==JSON.stringify([r.engines,r.projects])||!$('heading').textContent){
      engines=r.engines;projects=r.projects;if(tab!=='sites')render();
    }
  }catch(e){tell(e.message,true)}
}
for(const k of ['projects','engines','sites'])$(k).onclick=()=>{tab=k;$('search').value='';tell('');render()};
$('search').oninput=render;
localize();refresh();setInterval(()=>{if(!busy&&!$('dialog').open&&!document.hidden) refresh()},5000);
</script></body></html>`;
}
