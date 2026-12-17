/** Server-rendered catalogue; no script, no external resources and no account details. */
export function cloudLobby(games:Map<string,string>) {
  const escape = (s:string) => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const cards = Array.from(games,([id,name],i) => `<a href="/g/${id}/">
    <span class="art"><svg viewBox="0 0 360 148" aria-hidden="true">
      <circle cx="255" cy="54" r="29" fill="#fff3c2"/>
      <path d="M0 94 Q75 9 186 95 T360 52 V148H0Z" fill="var(--back)"/>
      <path d="M0 65 Q85 136 181 98 T360 91 V148H0Z" fill="var(--front)"/>
      <path d="M0 114 Q66 76 162 126 T360 98 V148H0Z" fill="var(--base)"/>
      <path d="M70 110V69M86 108V77M302 120V84" stroke="var(--base)" stroke-width="5"/>
      <path d="M51 87L70 38L89 87ZM74 91L87 56L100 91ZM284 108L302 54L320 108Z" fill="var(--tree)"/>
      <path d="M194 37q6 -5 12 1q4 -7 10 -5M168 47q5 -3 9 1q2 -4 7 -4" stroke="var(--tree)" fill="none" stroke-width="2.5" stroke-linecap="round"/>
    </svg></span>
    <span class="caption"><span><small>GAME　${String(i+1).padStart(2,'0')}</small><b>${escape(name)}</b></span><em>进入游戏　↗</em></span></a>`).join('');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>山雀云 · 游戏大厅</title>
  <style>
  *{box-sizing:border-box}body{margin:0;background:#f7f7ef;color:#1e433c;font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif}
  main{width:min(870px,90%);margin:8vh auto}header{border-bottom:1px solid #cad8cf;padding-bottom:18px;font-weight:800}
  header span{color:#3d806a;font-size:13px;letter-spacing:2px}h1{font-size:clamp(30px,5vw,46px);letter-spacing:-1px;margin:46px 0 2px}p{margin:0 0 30px;color:#5a7069}
  section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(310px,100%),1fr));gap:22px}
  a{display:block;background:white;color:inherit;text-decoration:none;border-radius:20px;overflow:hidden;box-shadow:0 8px 30px #1d443712;border:1px solid #e1e7de;transition:transform .2s;--sky:#b1e4e6;--back:#90c7a3;--front:#6aaa83;--base:#41856a;--tree:#235e50}
  a:nth-child(even){--sky:#aebfe7;--back:#959fd4;--front:#717fb6;--base:#58659a;--tree:#3a477c}
  a:hover{transform:translateY(-4px)}svg{display:block;background:var(--sky);width:100%}
  .caption{display:flex;padding:20px 24px;align-items:center;justify-content:space-between;gap:14px}b{display:block;font-size:21px;overflow-wrap:anywhere}small{font:700 11px system-ui;color:#788d84;letter-spacing:1px}em{white-space:nowrap;font:600 13px system-ui;color:var(--tree)}
  </style><main><header>山雀云　<span>SHANQUE CLOUD</span></header><h1>游戏大厅</h1><p>一个账号畅玩 ${games.size} 款游戏，每款游戏独立保存进度。</p><section>${cards}</section></main></html>`;
}
