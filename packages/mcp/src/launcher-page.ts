// 启动器页面（单文件 HTML，暗色紧凑，和编辑器风格一致）。token 内联在页面里：别的网站读不到这个页面（没有对它们开放 CORS）。
export function launcherPage(o: { token: string; version: string; host: string; project: string }): string {
  const boot = JSON.stringify({ token: o.token, version: o.version, host: o.host, project: o.project }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>山雀 AIGE · 启动器</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
:root { --bg: #16191e; --panel: #1d2026; --line: #2c3038; --text: #d6d9de; --muted: #8b919b; --accent: #4c8dff; --ok: #3fb67a; --err: #e5534b; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 12px/1.5 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; }
header { display: flex; align-items: center; gap: 10px; padding: 8px 14px; border-bottom: 1px solid var(--line); background: var(--panel); }
header b { font-size: 13px; }
.muted { color: var(--muted); }
main { max-width: 920px; margin: 0 auto; padding: 12px 14px 40px; }
.row { display: flex; gap: 6px; align-items: center; }
input { flex: 1; background: #111317; border: 1px solid var(--line); color: var(--text); border-radius: 4px; padding: 5px 8px; font: inherit; }
button { background: #2a2f37; border: 1px solid var(--line); color: var(--text); border-radius: 4px; padding: 4px 10px; font: inherit; cursor: pointer; white-space: nowrap; }
button:hover { border-color: #4a505b; }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
button:disabled { opacity: .5; cursor: default; }
h2 { font-size: 12px; font-weight: 600; margin: 16px 0 6px; color: var(--muted); }
.list { border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
.item { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-top: 1px solid var(--line); background: var(--panel); }
.item:first-child { border-top: 0; }
.item.focus { box-shadow: inset 3px 0 0 var(--accent); }
.info { flex: 1; min-width: 0; }
.name { font-weight: 600; }
.path { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #555b66; margin-right: 4px; }
.state.on .dot { background: var(--ok); }
.state { min-width: 120px; color: var(--muted); }
.state.on { color: #9fe3bf; }
.msg { margin-top: 8px; min-height: 18px; }
.msg.err { color: #ffb4b4; }
.empty { padding: 14px; color: var(--muted); background: var(--panel); }
code { background: #111317; border: 1px solid var(--line); border-radius: 3px; padding: 0 4px; }
</style>
</head>
<body>
<header><b>山雀 AIGE · 启动器</b><span class="muted" id="ver"></span><span style="flex:1"></span><span class="muted" id="hostinfo"></span></header>
<main>
  <h2>打开项目文件夹</h2>
  <div class="row"><input id="dir" placeholder="项目目录的完整路径（里面有 project.json），例如 D:\\games\\my-game" spellcheck="false"><button class="primary" id="openDir">启动并打开编辑器</button></div>
  <div class="msg" id="msg"></div>
  <h2>最近项目</h2>
  <div class="list" id="list"><div class="empty">读取中…</div></div>
  <p class="muted">后台（编辑器核心）关闭后，编辑器页面会显示“后台已停止”，在那里点“启动后台”也可以。没有连接器时也可以在终端运行 <code>aige launcher</code> 打开这个页面。</p>
</main>
<script>
const BOOT = ${boot};
const $ = (id) => document.getElementById(id);
$('ver').textContent = BOOT.version;
const api = async (method, p, body) => {
  const r = await fetch(p, { method, headers: { 'content-type': 'application/json', 'x-aige-launcher-token': BOOT.token }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({ ok: false, error: { message: 'HTTP ' + r.status } }));
  if (!j.ok) throw new Error(j.error?.message ?? ('HTTP ' + r.status));
  return j;
};
const msg = (t, err) => { const m = $('msg'); m.textContent = t || ''; m.className = 'msg' + (err ? ' err' : ''); };
const norm = (p) => String(p || '').replace(/\\//g, '\\\\').replace(/\\\\+$/, '').toLowerCase();
let busy = false;
async function start(project, btn) {
  if (busy) return;
  busy = true; if (btn) btn.disabled = true;
  msg('正在启动后台：' + project + ' …（第一次可能要几秒）');
  try {
    const r = await api('POST', '/api/start', { project });
    msg((r.reused ? '后台已在运行' : '后台已启动') + '，正在打开编辑器…');
    location.href = r.url;
  } catch (e) { msg('启动失败：' + e.message, true); }
  finally { busy = false; if (btn) btn.disabled = false; }
}
async function stop(project, btn) {
  btn.disabled = true;
  msg('正在停止后台：' + project);
  try { const r = await api('POST', '/api/stop', { project }); msg(r.stopped ? '已停止：' + project : '本来就没在运行'); }
  catch (e) { msg('停止失败：' + e.message, true); }
  await refresh();
}
const EXIT = { idle: '空闲退出', stopped: '已停止', restart: '重启中', shutdown: '已关闭' };
function render(list) {
  const box = $('list');
  box.textContent = '';
  if (!list.length) { const d = document.createElement('div'); d.className = 'empty'; d.textContent = '还没有最近项目。在 WorkBuddy 里新建或打开过的项目会出现在这里，也可以在上面输入项目目录。'; box.appendChild(d); return; }
  for (const p of list) {
    const it = document.createElement('div');
    it.className = 'item' + (BOOT.project && norm(BOOT.project) === norm(p.path) ? ' focus' : '');
    it.dataset.path = p.path;
    const info = document.createElement('div'); info.className = 'info';
    const n = document.createElement('div'); n.className = 'name'; n.textContent = p.name;
    const pa = document.createElement('div'); pa.className = 'path'; pa.textContent = p.path; pa.title = p.path;
    info.append(n, pa);
    const st = document.createElement('div'); st.className = 'state' + (p.running ? ' on' : '');
    const dot = document.createElement('span'); dot.className = 'dot';
    st.append(dot, document.createTextNode(p.running ? '运行中 · pid ' + p.pid : !p.exists ? '目录不存在' : '未运行' + (p.lastExit ? '（' + (EXIT[p.lastExit] || p.lastExit) + '）' : '')));
    const b1 = document.createElement('button'); b1.className = 'primary start'; b1.textContent = p.running ? '打开编辑器' : '启动并打开编辑器'; b1.disabled = !p.exists;
    b1.onclick = () => start(p.path, b1);
    const b2 = document.createElement('button'); b2.className = 'stop'; b2.textContent = '停止后台'; b2.disabled = !p.running;
    b2.onclick = () => stop(p.path, b2);
    it.append(info, st, b1, b2);
    box.appendChild(it);
  }
}
async function refresh() {
  try {
    const r = await api('GET', '/api/projects');
    let list = r.projects;
    if (BOOT.project && !list.some((p) => norm(p.path) === norm(BOOT.project))) {
      const s = await api('GET', '/api/status?project=' + encodeURIComponent(BOOT.project)).catch(() => null);
      if (s) list = [s.project, ...list];
    }
    if (BOOT.project) list = [...list].sort((a, b) => (norm(b.path) === norm(BOOT.project)) - (norm(a.path) === norm(BOOT.project)));
    render(list);
    $('hostinfo').textContent = '托管：' + ({ mcp: 'WorkBuddy 连接器', cli: 'aige launcher', desktop: '桌面版' }[r.launcher.host] || r.launcher.host) + ' · pid ' + r.launcher.pid;
  } catch (e) { msg('读取项目列表失败：' + e.message, true); }
}
$('openDir').onclick = () => { const v = $('dir').value.trim().replace(/^"(.*)"$/, '$1'); if (!v) { msg('先输入项目目录', true); return; } void start(v, $('openDir')); };
$('dir').onkeydown = (e) => { if (e.key === 'Enter') $('openDir').click(); };
if (BOOT.project) $('dir').value = BOOT.project;
refresh();
setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 3000);
</script>
</body>
</html>`;
}
