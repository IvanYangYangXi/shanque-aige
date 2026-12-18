import {createLocalUsage} from '@aige/shanque-cloud/client';
import {createAssetCache} from '../src/asset-cache';
const app=(document.currentScript as HTMLScriptElement|null)?.dataset.app||'workshop';
const stats=createLocalUsage(window,app);
function show(){
  const el=document.createElement('dialog');
  el.setAttribute('aria-label','本机用量日志');
  el.style.cssText='margin:auto;width:min(92vw,530px);box-sizing:border-box;max-height:88dvh;overflow:auto;background:#102634;color:#fff5da;border:1px solid #cdb57b;border-radius:18px;padding:20px;text-align:left;font:14px/1.6 system-ui,sans-serif;box-shadow:0 16px 70px #0009;touch-action:pan-y';
  function render(){
    const {summary:s,rows,enabled,persistent}=stats.report();
    const mb=n=>(n/1048576).toFixed(2)+' MiB';
    el.replaceChildren();
    function line(value:string,style=''){
      const p=document.createElement('div');p.style.cssText=style;p.textContent=value;el.append(p);return p
    }
    line('本机用量日志','font-size:20px;color:#ffdf96;font-weight:bold');
    line('本站 · 近 7 天最近 '+rows.length+' 条 · '+(enabled?'记录中':'已暂停')+(persistent?'':' · 仅内存'),'color:#bbd3de;margin:4px 0 12px');
    line('云请求 '+s.calls+' 次　失败 '+s.failed+' 次');
    line('CloudBase 数据库请求覆盖 '+s.rpcFiveMinuteWindows+' 个五分钟时段');
    line('可测传输 '+mb(s.observedBytes)+'　浏览器缓存 '+s.browserHits+' 次');
    line('资源复用 '+s.memoryHits+' 次　传输未知 '+s.unknownTransfers+' 次');
    line('传输量较大的资源','color:#ffdf96;margin:12px 0 4px;font-weight:bold');
    const sizes=new Map();
    for(const r of rows)if(r.kind==='asset'&&r.bytes>0)sizes.set(r.name,(sizes.get(r.name)||0)+r.bytes);
    for(const [name,size] of [...sizes].sort((a,b)=>b[1]-a[1]).slice(0,5))line(name+'  ·  '+mb(size),'overflow-wrap:anywhere');
    if(!sizes.size)line('暂无可测流量');
    line('仅记录此浏览器观察到的请求和静态文件，不上传。五分钟时段按成功的数据库请求估算，不含其他设备和后台任务。实际扣点以云平台账单为准。','color:#bad1dc;font-size:12px;margin:12px 0');
    function button(title:string,action:()=>void){
      const b=document.createElement('button');b.type='button';b.textContent=title;b.onclick=action;
      b.style.cssText='display:inline-block;min-height:40px;cursor:pointer;padding:7px 11px;border-radius:9px;background:#274757;color:white;border:1px solid #77939d;margin:4px 6px 2px 0;font:inherit';el.append(b);return b;
    }
    const save=button('导出 JSON',()=>{
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob([JSON.stringify(stats.report(),null,2)],{type:'application/json'}));
      a.download='shanque-usage-'+Date.now()+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000)
    });
    save.style.background='#ffdf96';save.style.color='#102634';
    button(enabled?'暂停记录':'继续记录',()=>{stats.toggle(!enabled);render()});
    button('清空',()=>{if(confirm('清空本站的本机用量日志？游戏存档会保留。')){stats.clear();render()}});
    button('关闭',()=>el.close());
  }
  el.onclose=()=>el.remove();
  el.addEventListener('keydown',e=>e.stopPropagation());
  document.body.append(el);render();el.showModal()
}
Object.assign(window,{SQUsage:Object.assign(stats,{show,createAssetCache})});
document.querySelector('[data-usage]')?.addEventListener('click',show);