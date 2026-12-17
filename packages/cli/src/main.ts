// aige 命令行：new / core / open / mcp / status / version（docs/03 第 2 节）。
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ENGINE_VERSION } from '@aige/core';
import { addRecentProject, createProject, createProjectShortcut, CoreError, installCrashLogging, probeSession, readSession, startCore } from '@aige/editor-core';
import { cloudCommand } from './cloud';
import { publishWeb } from './publish';
import { runProductCommand } from './product';
import { runShareCommand } from './share-cli';
import { openInBrowser, parseAigeUrl, runLauncherCommand, runProtocolCommand } from './launcher-cli';
import { ensureCore, runMcpServer, Hub, OnlineEngines } from '@aige/mcp';

const HELP = `山雀-AI游戏编辑器（AIGE）${ENGINE_VERSION}

用法：
  aige new <项目名> [--dir <父目录>] [--display-name <显示名>] [--template blank-3d]
  aige open [项目目录] [--idle-exit 秒] [--browser]   启动（或复用）编辑器核心，打印编辑器地址（--browser 用默认浏览器打开）
  aige open --url aige://open?project=<目录>   aige:// 链接的处理命令（启动后台并在浏览器打开编辑器）
  aige engine list --source git|zip
  aige engine install <main|release/X.Y|vX.Y.Z> --source git|zip [--commit SHA]   下载并登记，输出 JSON
  aige launcher [--port N] [--open]   运行启动器（默认 http://127.0.0.1:7210/，不用终端启动 / 停止项目后台）
  aige protocol install|uninstall|status   注册 aige:// 链接（Windows，当前用户）
  aige core --project <目录> [--port N] [--idle-exit 秒] [--log-file] [--detach]
  aige status [项目目录]
  aige mcp [--project <目录>] [--projects-root <目录>]
  aige build web [项目目录] [--out <目录>] [--scene <场景>]... [--serve] [--multiplayer]
  aige serve <目录> [--port N] [--multiplayer]   本机静态服务（试玩 Web 构建）；--multiplayer 同时跑联机服务器（docs/15）
  aige report [项目目录] [--note <描述>] [--upload]   导出问题报告（zip，不含资产）
  aige share <web|web-multiplayer|wechat-link|wechat-miniprogram|xiaohongshu> [项目目录] [--url <已发布的链接>]   生成分享产物（不发布）
  aige publish fly <Web 构建目录> --app <已有应用> --region <三字区域> [--dry-run]
  aige cloud connect --ref <项目编号> [--platform lightai|workbuddy|codebuddy|codex|claude|cursor|vscode|gemini|opencode|chatgpt|other] [--read-only]
  aige cloud setup <项目或Web目录...> [--ref <项目编号>] [--origin <游戏来源>] [--return-url <确认页>] [--host <Session pooler 主机>] [--read-only]   Windows 配置窗口
  aige cloud db-check --ref <项目编号>   只读检查本机 AIGE_DATABASE_URL
  aige cloud authorize <项目或Web目录...> --ref <项目编号> --origin <游戏来源> [--read-only] [--no-open] [--env] [--previous-sha256 <已部署入口哈希>]
  aige cloud prepare|verify <项目或Web目录...> --ref <项目编号> --origin <游戏来源> [--out <输出目录>]
  aige cloud serve <Web 目录...> [--port 7390] [--data <目录>] [--origin gameId=https://站点]
  aige cloud info|enable|disable [项目目录] [--endpoint <服务器根地址>]
  aige version
`;

const cliPath = fileURLToPath(import.meta.url);

/** 引擎根目录：AIGE_HOME 环境变量，或从 dist/aige.mjs 往上三级（engine/packages/cli/dist）。 */
function engineHome(): string {
  const env = process.env.AIGE_HOME;
  if (env) return path.resolve(env);
  return path.resolve(path.dirname(cliPath), '..', '..', '..');
}

function die(e: unknown): never {
  if (e instanceof CoreError) {
    process.stderr.write('错误 [' + e.code + ']：' + e.message + '\n');
    for (const d of e.details) process.stderr.write('  - ' + d.path + '：' + d.reason + '\n');
    for (const h of e.hints) process.stderr.write('  提示：' + h + '\n');
  } else {
    process.stderr.write('错误：' + ((e as Error)?.stack ?? String(e)) + '\n');
  }
  process.exit(1);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const home = engineHome();
  switch (cmd) {
    case 'new': {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { dir: { type: 'string' }, 'display-name': { type: 'string' }, template: { type: 'string', default: 'blank-3d' } } });
      const name = positionals[0];
      if (!name) throw new CoreError('VALIDATION_FAILED', '缺少项目名：aige new <项目名>');
      const dest = await createProject({ templateDir: path.join(home, 'templates', values.template!), dest: path.join(values.dir ? path.resolve(values.dir) : process.cwd(), name), name, displayName: values['display-name'] });
      const shortcut = await createProjectShortcut({ projectDir: dest, cliPath });
      process.stdout.write('已创建：' + dest + '\n' + (shortcut ? '快捷方式：' + shortcut + '（双击启动后台并打开编辑器）\n' : '') + '下一步：aige open ' + dest + '\n');
      return;
    }
    case 'core': {
      const { values } = parseArgs({ args: rest, options: { project: { type: 'string' }, port: { type: 'string' }, 'idle-exit': { type: 'string' }, 'log-file': { type: 'boolean' }, detach: { type: 'boolean' } } });
      if (!values.project) throw new CoreError('VALIDATION_FAILED', '缺少 --project');
      if (values.detach) {
        // 中间进程：启动真正的 Core 后立即退出，让 Core 脱离调用方的进程树
        const args = process.argv.slice(2).filter((a) => a !== '--detach');
        spawn(process.execPath, [cliPath, ...args], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        return;
      }
      const root = path.resolve(values.project);
      installCrashLogging('core', root);
      if (values['log-file']) {
        const { mkdirSync } = await import('node:fs');
        mkdirSync(path.join(root, '.aige'), { recursive: true });
        const log = createWriteStream(path.join(root, '.aige', 'core.log'), { flags: 'a' });
        const w = (s: string | Uint8Array) => { log.write(s); return true; };
        process.stdout.write = w as typeof process.stdout.write;
        process.stderr.write = w as typeof process.stderr.write;
      }
      const options = { projectDir: root, uiDir: path.join(home, 'packages', 'editor-ui', 'dist'), port: values.port ? Number(values.port) : undefined, idleExitSec: values['idle-exit'] ? Number(values['idle-exit']) : 0 };
      let server = await startCore(options);
      if (!existsSync(path.join(home, 'packages', 'editor-ui', 'dist', 'index.html'))) process.stdout.write('警告：编辑器界面还没有构建，请先在 engine 目录执行 pnpm build\n');
      process.stdout.write('[' + new Date().toISOString() + '] AIGE Core 已启动 pid=' + process.pid + '\n编辑器地址：' + server.url + '\n');
      function supervise() {
        server.onStop = () => process.exit(0);
        server.onRestart = () => {
          const active = server.project.activeScene;
          void startCore({ ...options, port: server.port, token: server.token }).then(async next => {
            if (active && active !== next.project.activeScene) {
              try { await next.project.setActiveScene(active); }
              catch (e) { console.warn('恢复场景失败，已回到启动场景', e); }
            }
            server = next;
            supervise();
            process.stdout.write('[' + new Date().toISOString() + '] Core 重启完成，端口 ' + server.port + '\n');
          }).catch(error => { console.error(error); process.exit(1); });
        };
      }
      supervise();
      const bye = () => { void server.stop('shutdown'); };
      process.on('SIGINT', bye);
      process.on('SIGTERM', bye);
      return;
    }
    case 'open': {
      const { values: ov, positionals: op } = parseArgs({ args: rest, allowPositionals: true, options: { 'idle-exit': { type: 'string' }, url: { type: 'string' }, browser: { type: 'boolean' } } });
      // aige:// 链接（浏览器或资源管理器调起）：只接受含 project.json 的目录，空闲退出用默认值，打开浏览器
      const link = ov.url !== undefined ? parseAigeUrl(ov.url) : null;
      if (ov.url !== undefined && !link) throw new CoreError('VALIDATION_FAILED', '不认识的链接：' + ov.url, [], ['格式：aige://open?project=<项目目录>']);
      const dir = path.resolve(link?.project ?? op[0] ?? process.cwd());
      if (!existsSync(path.join(dir, 'project.json'))) throw new CoreError('NOT_FOUND', '不是山雀项目（没有 project.json）：' + dir);
      const c = await ensureCore(dir, { cliPath, idleExitSec: ov['idle-exit'] ? Number(ov['idle-exit']) : link ? undefined : 0 });
      addRecentProject(dir);
      process.stdout.write('编辑器地址：' + c.session.url + '\n');
      c.close();
      if (link || ov.browser) openInBrowser(c.session.url);
      return;
    }
    case 'status': {
      const dir = path.resolve(rest[0] ?? process.cwd());
      const s = await readSession(dir);
      if (!s || !(await probeSession(s))) { process.stdout.write('Core 未运行：' + dir + '\n'); return; }
      process.stdout.write('Core 运行中 pid=' + s.pid + ' 端口=' + s.port + '\n编辑器地址：' + s.url + '\n');
      return;
    }
    case 'mcp': {
      const { values } = parseArgs({ args: rest, options: { project: { type: 'string' }, 'projects-root': { type: 'string' } } });
      await runMcpServer({ engineHome: home, cliPath, projectsRoot: values['projects-root'] ? path.resolve(values['projects-root']) : process.env.AIGE_PROJECTS_ROOT ? path.resolve(process.env.AIGE_PROJECTS_ROOT) : undefined, project: values.project, version: ENGINE_VERSION });
      return;
    }
    case 'engine': {
      const {values,positionals:[action,ref]}=parseArgs({args:rest,allowPositionals:true,
        options:{source:{type:'string'},commit:{type:'string'}}});
      const source=values.source;
      if(source!=='git' && source!=='zip') throw new CoreError('VALIDATION_FAILED','请指定 --source git 或 --source zip');
      // 根目录启动器使用独立登记表；显式指定的配置目录优先。
      process.env.AIGE_USER_DIR ||= path.join(home,'.aige','hub');
      const service=new OnlineEngines(new Hub(home,ENGINE_VERSION));
      if(action==='list') {console.log(JSON.stringify(await service.catalog(source),null,2));return;}
      if(action!=='install' || !ref) throw new CoreError('VALIDATION_FAILED','用法：aige engine install <版本> --source git|zip');
      let commit=values.commit;
      if(source==='git' && !commit) commit=(await service.catalog(source)).find(r=>r.ref===ref)?.commit;
      console.log(JSON.stringify(await service.install(ref,commit??'',source),null,2));
      return;
    }
    case 'launcher':
      await runLauncherCommand(rest, { cliPath, version: ENGINE_VERSION });
      return;
    case 'protocol':
      await runProtocolCommand(rest, { cliPath, version: ENGINE_VERSION });
      return;
    case 'build':
    case 'serve':
    case 'report':
      await runProductCommand(cmd, rest, { home, cliPath });
      return;
    case 'share':
      await runShareCommand(rest, { home, cliPath });
      return;
    case 'cloud':
      await cloudCommand(rest, home);
      return;
    case 'publish':
      await publishWeb(rest);
      return;
    case 'version':
    case '--version':
    case '-v':
      process.stdout.write(ENGINE_VERSION + '\n');
      return;
    default:
      process.stdout.write(HELP);
      if (cmd && cmd !== 'help' && cmd !== '--help' && cmd !== '-h') process.exit(1);
  }
}

main().catch(die);