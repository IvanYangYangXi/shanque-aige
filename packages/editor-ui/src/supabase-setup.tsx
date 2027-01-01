import { useText } from './i18n';
import { useEffect, useState } from 'react';
import { connectionPlan, platformLabels, platforms, refPattern, type Platform } from '@aige/shanque-cloud/connect';
import { getRpc } from './actions';

type Props={gameId:string;endpoint:string;useEndpoint:(url:string)=>void};
export function SupabaseSetup({gameId,endpoint,useEndpoint}:Props) {
  const tx = useText();
  const detected=/^https:\/\/([a-z0-9]{20})\.supabase\.co(?:\/|$)/.exec(endpoint)?.[1]??'';
  const [ref,setRef]=useState(detected);
  const [host,setHost]=useState<Platform>('other');
  const [readOnly,setReadOnly]=useState(false);
  const [origin,setOrigin]=useState(location.origin);
  const [message,say]=useState(''),[busy,setBusy]=useState(false);
  const [verified,mark]=useState('');
  const [authorizeUrl,setUrl]=useState('');
  useEffect(()=>{
    if(!authorizeUrl)return;
    const timer=setInterval(async()=>{
      try{
        const status=await getRpc().call<{pending:boolean;result?:{ok:boolean;message:string}}>('cloud.supabase.authorize',{status:true});
        if(!status.pending){say(status.result?.message??tx('授权已结束'));setUrl('');setBusy(false);}
      }catch{say(tx('连接中断，重连后请核对云端状态'));setUrl('');setBusy(false);}
    },2000);
    return ()=>clearInterval(timer);
  },[authorizeUrl]);
  async function setup(){
    setBusy(true);
    try{
      await getRpc().call('cloud.supabase.setup',{ref,origin,gameId,readOnly});
      say(tx('已打开本机连接助手。'));
    }catch(e){say((e as Error).message);}
    finally{setBusy(false);}
  }
  async function authorize(){
    setBusy(true);say(tx('正在向 Supabase 申请授权地址…'));
    try{
      const result=await getRpc().call<{url:string}>('cloud.supabase.authorize',{ref,origin,readOnly,gameId});
      setUrl(result.url);say(tx('请在浏览器完成授权。入口 10 分钟有效。'));
      window.open(result.url,'_blank','noopener,noreferrer');
    }catch(e){say((e as Error).message);setBusy(false);}
  }
  const plan=refPattern.test(ref)?connectionPlan(ref,host,readOnly):null;
  const signature=[ref,origin,gameId].join('|');
  const copy=async(text:string)=>{
    try{await navigator.clipboard.writeText(text);say(tx('已复制'));}
    catch{say(tx('请选中文本手动复制'));}
  };
  async function verify(){
    setBusy(true);say(tx('正在检查游戏服务…'));mark('');
    try{
      const result=await getRpc().call<{healthy:boolean;checks:{status:number;gameId:string}[]}>('cloud.supabase.verify',{ref,origin});
      if(result.checks[0].gameId!==gameId){say(tx('请先保存当前游戏 ID，再验证。'));return;}
      if(result.healthy){mark(signature);say(tx('项目、游戏 ID 和来源匹配。保存后重新构建，另行验证邮件送达、重发和回跳。'));}
      else say(tx('尚未验证通过（')+(result.checks[0].status||tx('连接失败'))+tx('）。请核对部署和站点来源。'));
    }catch(e){say((e as Error).message);}
    finally{setBusy(false);}
  }
  return <section className="sq-setup" onChange={()=>say('')}>
    {detected?<p>{tx('已识别项目 ·')} {ref||detected}</p>:<label>{tx('Supabase 项目编号')}<input disabled={busy} value={ref} placeholder={tx('Project Ref · 20 位')} onChange={e=>setRef(e.target.value.trim())}/></label>}
    <button className="primary" disabled={busy||!plan} onClick={setup}>{tx('连接数据库（Windows）')}</button>
    <details><summary>{tx('邮箱注册 · 确认链接与重发')}</summary>
      <p>{tx('在 Supabase Authentication 启用邮箱注册和 Confirm email。牧场使用邮件确认链接，点击后返回游戏用密码登录。')}</p>
      <p>{tx('先发布确认页。在 URL Configuration 设置可访问的 Site URL，并把完整确认页网址加入 Redirect URLs，保留末尾斜杠。公网部署请检查默认地址是否还指向 localhost。')}</p>
      <p>{tx('例如游戏位于 https://play.example.com/games/farm/，站点来源填 https://play.example.com，注册和重发的确认页为 https://play.example.com/games/confirm/。')}</p>
      <p>{tx('未收到邮件时，用原邮箱重发。按钮冷却 60 秒。内置邮件仅供团队测试，公开注册前请在 Emails → SMTP Settings 配置自定义 SMTP 并检查发信额度。')}</p>
      <a target="_blank" rel="noreferrer" href="https://supabase.com/docs/guides/auth/auth-smtp">{tx('发信配置说明 ↗')}</a>
    </details>
    <details><summary>{tx('更多选项 · 线上管理与授权')}</summary>
    <div className="sq-setup">
    {detected&&<label>{tx('Supabase 项目编号')}<input disabled={busy} value={ref} placeholder={tx('Project Ref · 20 位')} onChange={e=>setRef(e.target.value.trim())}/></label>}
    <label>{tx('当前 Agent 平台')}<select value={host} onChange={e=>setHost(e.target.value as Platform)}>
      {platforms.map(p=><option key={p} value={p}>{platformLabels[p]}</option>)}
    </select></label>
    <label className="check"><input type="checkbox" disabled={busy} checked={readOnly} onChange={e=>setReadOnly(e.target.checked)}/>{tx('只读检查（不部署）')}</label>
    {plan&&<>
      <label>{tx('游戏站点来源（协议、域名及端口，不含游戏或确认页路径）')}<input disabled={busy} value={origin} onChange={e=>setOrigin(e.target.value.trim())}/></label>
      <b>{tx('浏览器 OAuth · 无需配置环境变量')}</b><p>{plan.steps}</p>
      <textarea aria-label={tx('MCP 配置')} readOnly value={plan.config} rows={plan.config===plan.url?3:5}/>
      <div className="share-actions"><button onClick={()=>copy(plan.url)}>{tx('复制地址')}</button>
        {plan.config!==plan.url&&<button onClick={()=>copy(plan.config)}>{tx('复制配置')}</button>}
        <a target="_blank" rel="noreferrer" href={plan.docs}>{tx('官方说明 ↗')}</a></div>
      <b>{tx('授权后回到同一个 Agent')}</b>
      <button onClick={()=>copy(tx('使用 aige-cloud，先检查当前平台的 Supabase MCP。')+plan.verify+
        (readOnly?tx('只读检查，勿修改。'):tx('请为游戏') + ' '+gameId+' ' + tx('和来源') + ' '+origin+' ' + tx('准备迁移与函数，检查已有部署，按我的授权范围执行并验证。若启用邮箱注册，请核对确认页、Site URL、Redirect URLs 和 SMTP，单独列出重发、收信与登录的验收结果。')))}>{tx('复制给 Agent 的指令')}</button>
      <details><summary>{tx('当前平台没有 Supabase 连接器？')}</summary>
        <p>{tx('由山雀临时连接官方 MCP。')}{readOnly?tx('只检查目标项目。'):tx('授权后将为此游戏初始化数据表并部署边缘函数，不自动覆盖不同版本的同名函数。')}</p>
        <button disabled={busy||!origin} onClick={authorize}>{readOnly?tx('浏览器授权并检查'):tx('浏览器授权并部署')}</button>
        {authorizeUrl&&<a href={authorizeUrl} target="_blank" rel="noreferrer">　{tx('打开授权页面 ↗')}</a>}
      </details>
      <b>{tx('验证云端服务')}</b>
      <div className="share-actions"><button disabled={busy||!origin} onClick={verify}>{tx('检查连接')}</button>
        {!readOnly&&verified===signature&&<button className="primary" onClick={()=>useEndpoint(plan.endpoint)}>{tx('应用到当前游戏')}</button>}</div>
    </>}
    </div>
    </details>
    <div role="status">{message}</div>
  </section>;
}
