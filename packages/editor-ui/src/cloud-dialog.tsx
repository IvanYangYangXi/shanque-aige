import { useText } from './i18n';
import { useRef, useState } from 'react';
import { SupabaseSetup } from './supabase-setup';
import { getRpc } from './actions';
import { toast } from './store';

const labels = { guests:'游客登录',saves:'云存档',leaderboard:'排行榜',stats:'游玩统计',rewards:'每日签到',achievements:'成就',friends:'跨游戏好友' };
type Settings = {
  enabled:boolean; emailOnly:boolean; gameId:string; mode:'inherit'|'standalone'|'remote'; endpoint:string;
  features:Record<keyof typeof labels,boolean>;
};
type Info = { project:Settings; defaults:{endpoint:string}; legacy:boolean };
export function CloudButton() {
  const tx = useText();
  const dialog=useRef<HTMLDialogElement>(null);
  const [info,set]=useState<Info>(), [error,fail]=useState(''), [busy,lock]=useState(false);
  const [setup,showSetup]=useState(false);
  const [global,editGlobal]=useState(false);
  const p=info?.project;
  const change=(patch:Partial<Settings>)=>info&&set({...info,project:{...info.project,...patch}});
  async function request(save=false) {
    fail('');lock(true);
    try {
      const result=await getRpc().call<Info>('cloud.settings',save && info
        ? global ? {defaults:info.defaults} : {project:info.project} : {});
      set(result);
      if(save) { toast(global?tx('已更新本机默认服务'):tx('山雀云设置已保存，下次运行或构建生效'));dialog.current?.close(); }
    } catch(e) { fail((e as Error).message); }
    finally {lock(false);}
  }
  const local=p?.mode==='standalone'||(p?.mode==='inherit'&&!info?.defaults.endpoint);
  return <>
    <button onClick={()=>{showSetup(false);editGlobal(false);set(undefined);dialog.current?.showModal();void request();}}><img src="./shanque-128.png" width="16" height="16" style={{verticalAlign:"middle",marginRight:4}} alt=""/>{tx('山雀云')}</button>
    <dialog ref={dialog} className="sqcloud" onKeyDown={e=>e.stopPropagation()}>
      <header><img src="./shanque-128.png" width="24" height="24" alt=""/><strong>{tx('山雀云')}</strong><span className="muted">Shanque Cloud</span><span className="grow"/><button onClick={()=>dialog.current?.close()}>{tx('关闭')}</button></header>
      {info&&p&&<>
        <div className="switches">
          <button className={!global&&!setup?'on':''} onClick={()=>{showSetup(false);editGlobal(false)}}>{tx('当前游戏')}</button>
          <button className={global&&!setup?'on':''} onClick={()=>{showSetup(false);editGlobal(true)}}>{tx('引擎默认服务')}</button>
          <button className={setup?'on':''} onClick={()=>showSetup(true)}>{tx('连接 Supabase')}</button>
        </div>
        {setup?<SupabaseSetup gameId={p.gameId} endpoint={p.mode==='inherit'?info.defaults.endpoint:p.endpoint} useEndpoint={endpoint=>{
          change({mode:'remote',endpoint,enabled:true,emailOnly:true});
          editGlobal(false);showSetup(false);
        }}/>:global?<section>
          <label>{tx('共享服务根地址')}<input type="url" placeholder="https://games.example.com" value={info.defaults.endpoint} onChange={e=>set({...info,defaults:{endpoint:e.target.value.trim()}})}/></label>
          <p>{tx('本机所有选择“继承”的游戏都会使用此地址。留空时随游戏打包独立服务。这里只填站点地址，不填数据库连接或密钥。')}</p>
          <p>{tx('服务端可用 SQLite，或连接 Supabase / 自建 PostgreSQL。更改存储不会自动迁移玩家数据。')}</p>
        </section>:<section>
          <label className="check"><input type="checkbox" checked={p.enabled} onChange={e=>change({enabled:e.target.checked})}/>{tx('启用账号与云服务')}</label>
          {info.legacy&&<p>{tx('此项目使用旧版账号库。启用新版游戏 ID 会创建独立存档空间，旧档保留。')}</p>}
          <fieldset disabled={!p.enabled}>
            <label className="check"><input type="checkbox" checked={p.emailOnly} onChange={e=>change({emailOnly:e.target.checked})}/>{tx('仅允许邮箱注册和登录')}</label>
            <label>{tx('游戏 ID')}<input value={p.gameId} maxLength={48} onChange={e=>change({gameId:e.target.value})}/></label>
            <p>{tx('存档、排行和成就按 ID 分开。上线后请保持 ID 不变。')}</p>
            <label>{tx('服务来源')}<select value={p.mode} onChange={e=>change({mode:e.target.value as Settings['mode']})}>
              <option value="inherit">{tx('继承引擎默认服务')}</option><option value="standalone">{tx('随游戏打包')}</option><option value="remote">{tx('指定独立地址')}</option>
            </select></label>
            {p.mode==='remote'&&<label>{tx('服务根地址')}<input type="url" value={p.endpoint} placeholder="https://games.example.com" onChange={e=>change({endpoint:e.target.value.trim()})}/></label>}
            <p>{local?tx('将生成 Node 服务。多个游戏可用 aige cloud serve 一起托管。'):tx('构建为静态网站，连接') + ' '+(p.mode==='inherit'?info.defaults.endpoint:p.endpoint)}</p>
            <div className="flags">{(Object.keys(labels) as (keyof typeof labels)[]).map(key=><label className="check" key={key}><input type="checkbox" checked={p.features[key]} onChange={e=>change({features:{...p.features,[key]:e.target.checked}})}/>{tx.label(labels[key])}</label>)}</div>
          </fieldset>
        </section>}
      </>}
      <footer><span role="alert">{error}</span><span className="grow"/><button hidden={setup} disabled={busy||!info} className="primary" onClick={()=>void request(true)}>{busy?tx('请稍候…'):global?tx('保存引擎默认值'):tx('保存项目设置')}</button></footer>
    </dialog>
  </>;
}
