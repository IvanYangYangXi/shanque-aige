// PoC 服务：模拟“编辑器核心进程”。引擎代码在 engine/，项目数据在 projects/，两者只通过路径参数关联。
const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');

const PORT = +process.env.PORT || 5199;
const ENGINE_DIR = __dirname;
const WORKSPACE = path.resolve(__dirname, '../../..');
const PROJECT_DIR = path.resolve(process.env.PROJECT_DIR || path.join(WORKSPACE, 'projects', 'poc-sandbox'));
const RESULTS_DIR = path.join(__dirname, 'results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream', '.wasm': 'application/wasm', '.css': 'text/css' };

function safeJoin(base, rel) {
  const p = path.resolve(base, '.' + path.sep + decodeURIComponent(rel));
  return p === base || p.startsWith(base + path.sep) ? p : null;
}
function sendFile(res, file) {
  fs.stat(file, (e, st) => {
    if (e || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
}
function readBody(req, limit = 300 * 1024 * 1024) {
  return new Promise((ok, ko) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limit) { ko(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => ok(Buffer.concat(chunks))); req.on('error', ko);
  });
}
function json(res, code, obj) { res.writeHead(code, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function logEvent(ev) { fs.appendFileSync(path.join(RESULTS_DIR, 'events.log'), new Date().toISOString() + ' ' + JSON.stringify(ev) + '\n'); }

// ---------- 项目（与引擎分离） ----------
function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function ensureProject() {
  fs.mkdirSync(path.join(PROJECT_DIR, 'scenes'), { recursive: true });
  fs.mkdirSync(path.join(PROJECT_DIR, 'assets', '_inbox'), { recursive: true });
  const pj = path.join(PROJECT_DIR, 'project.json');
  if (!fs.existsSync(pj)) fs.writeFileSync(pj, JSON.stringify({ name: 'poc-sandbox', engine: { minVersion: '0.0.0-poc' }, defaultScene: 'scenes/main.scene.json' }, null, 2));
  const sc = path.join(PROJECT_DIR, 'scenes', 'main.scene.json');
  if (!fs.existsSync(sc)) {
    const r = rng(20261211), prims = ['box', 'box', 'cylinder', 'cone', 'sphere'];
    const palette = ['#7d8a96', '#a89f91', '#6f8f72', '#b5835a', '#8c6f9a', '#c9b37e', '#5f7f99'];
    const entities = [];
    for (let i = 0; i < 500; i++) {
      const prim = prims[Math.floor(r() * prims.length)];
      const sy = prim === 'box' ? 0.6 + r() * 3.5 : 0.8 + r() * 1.6, sx = prim === 'box' ? 0.8 + r() * 2.2 : 0.6 + r() * 1.2;
      entities.push({ id: 'e_' + String(i + 1).padStart(4, '0'), name: prim + '_' + (i + 1), prim,
        color: palette[Math.floor(r() * palette.length)],
        pos: [+(r() * 100 - 50).toFixed(2), +(sy / 2).toFixed(3), +(r() * 100 - 50).toFixed(2)],
        rot: [0, +(r() * Math.PI * 2).toFixed(3), 0], scale: [+sx.toFixed(2), +sy.toFixed(2), +sx.toFixed(2)] });
    }
    fs.writeFileSync(sc, JSON.stringify({ format: 'poc.scene/0', entities }, null, 1));
  }
}
ensureProject();

// ---------- HTTP ----------
const pending = new Map(); let cmdSeq = 0;
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname;
  try {
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) return sendFile(res, path.join(ENGINE_DIR, 'index.html'));
    if (req.method === 'GET' && p.startsWith('/node_modules/')) { const f = safeJoin(path.join(ENGINE_DIR, 'node_modules'), p.slice(14)); return f ? sendFile(res, f) : json(res, 403, {}); }
    if (req.method === 'GET' && p.startsWith('/project-files/')) { const f = safeJoin(PROJECT_DIR, p.slice(15)); return f ? sendFile(res, f) : json(res, 403, {}); }
    if (req.method === 'GET' && p === '/api/project') {
      const project = JSON.parse(fs.readFileSync(path.join(PROJECT_DIR, 'project.json'), 'utf8'));
      const scene = JSON.parse(fs.readFileSync(path.join(PROJECT_DIR, project.defaultScene), 'utf8'));
      return json(res, 200, { projectDir: PROJECT_DIR, project, scene });
    }
    if (req.method === 'POST' && p === '/api/scene') {
      const body = await readBody(req); const scene = JSON.parse(body.toString('utf8'));
      const project = JSON.parse(fs.readFileSync(path.join(PROJECT_DIR, 'project.json'), 'utf8'));
      fs.writeFileSync(path.join(PROJECT_DIR, project.defaultScene), JSON.stringify(scene, null, 1));
      logEvent({ type: 'scene-saved', entities: scene.entities.length });
      return json(res, 200, { ok: true, file: project.defaultScene, entities: scene.entities.length });
    }
    if (req.method === 'POST' && p === '/api/import') {
      const name = path.basename(u.searchParams.get('name') || 'file.bin').replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
      const buf = await readBody(req); const rel = 'assets/_inbox/' + name;
      fs.writeFileSync(path.join(PROJECT_DIR, rel), buf);
      logEvent({ type: 'import', file: rel, bytes: buf.length });
      return json(res, 200, { ok: true, path: rel, url: '/project-files/' + rel, bytes: buf.length });
    }
    if (req.method === 'POST' && p === '/api/screenshot') {
      const buf = await readBody(req); fs.writeFileSync(path.join(RESULTS_DIR, 'screenshot.png'), buf);
      return json(res, 200, { ok: true, bytes: buf.length });
    }
    if (req.method === 'POST' && p === '/api/report') {
      const body = (await readBody(req)).toString('utf8');
      fs.writeFileSync(path.join(RESULTS_DIR, 'latest.json'), body);
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/event') { logEvent(JSON.parse((await readBody(req)).toString('utf8'))); return json(res, 200, { ok: true }); }
    // 外部（未来的 MCP 适配进程）→ 编辑器 UI 的命令通道
    if (req.method === 'POST' && p === '/api/command') {
      const cmd = JSON.parse((await readBody(req)).toString('utf8')); const id = 'c' + (++cmdSeq);
      const clients = [...wss.clients].filter(c => c.readyState === 1);
      if (!clients.length) return json(res, 409, { ok: false, error: '编辑器 UI 未连接' });
      const msg = JSON.stringify({ type: 'command', id, op: cmd.op, args: cmd.args || {} });
      clients.forEach(c => c.send(msg));
      const timer = setTimeout(() => { pending.delete(id); json(res, 504, { ok: false, error: 'UI 未在 8s 内应答（面板可能被隐藏或节流）' }); }, 8000);
      pending.set(id, { res, timer }); return;
    }
    if (req.method === 'GET' && p === '/api/health') return json(res, 200, { ok: true, clients: wss.clients.size, projectDir: PROJECT_DIR });
    json(res, 404, { error: 'not found' });
  } catch (e) { json(res, 500, { error: String(e && e.message || e) }); }
});

const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', ws => {
  logEvent({ type: 'ws-connect', clients: wss.clients.size });
  ws.send(JSON.stringify({ type: 'hello', projectDir: PROJECT_DIR }));
  ws.on('message', data => {
    let m; try { m = JSON.parse(data.toString()); } catch { return; }
    if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong', t: m.t }));
    if (m.type === 'ack' && pending.has(m.id)) { const pd = pending.get(m.id); clearTimeout(pd.timer); pending.delete(m.id); json(pd.res, 200, m); }
  });
  ws.on('close', () => logEvent({ type: 'ws-close', clients: wss.clients.size }));
});

server.listen(PORT, '127.0.0.1', () => console.log('PoC editor core on http://localhost:' + PORT + '  project=' + PROJECT_DIR));
