// 只操作临时配置，验证通用 MCP 与 Skills 安装，不依赖特定 Agent。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir=mkdtempSync(path.join(tmpdir(),'aige-agent-'));
const cwd=fileURLToPath(new URL('../',import.meta.url));
const config=path.join(dir,'mcp.json');
const env={...process.env,AIGE_USER_DIR:path.join(dir,'profile'),AIGE_LAUNCHER_PORT:'19237'};
const run=(script,...args)=>execFileSync(process.execPath,['tools/'+script+'.mjs',...args],{cwd,env,encoding:'utf8',windowsHide:true});
const mcp=(...args)=>run('mcp-install',...args);
const skills=cmd=>run('skills/aige-skills',cmd,'--skills-dir',path.join(dir,'skills'));
try {
  const spec=JSON.parse(mcp('print','--hub')).mcpServers['shanque-aige'];
  assert.equal(spec.command,process.execPath);
  assert.equal(spec.args[1],'mcp');
  assert.equal(spec.env.AIGE_LAUNCHER_PORT,process.env.SHANQUE_HUB_PORT||'7274');
  assert.equal(JSON.parse(mcp('print','--format','vscode')).servers['shanque-aige'].type,'stdio');
  assert.equal(JSON.parse(mcp('print','--format','opencode')).mcp['shanque-aige'].type,'local');
  assert.match(mcp('print','--format','toml'),/\[mcp_servers.shanque-aige\]/);
  const original={mcpServers:{other:{command:'other'}}};
  writeFileSync(config,JSON.stringify(original));
  mcp('install','--config',config);
  assert.deepEqual(JSON.parse(readFileSync(config+'.bak-aige','utf8')),original);
  const status=mcp('status','--config',config);
  assert.match(status,/project_status/);
  console.log(status.match(/\d+ 个工具/)?.[0]);
  mcp('uninstall','--config',config);
  assert.deepEqual(JSON.parse(readFileSync(config,'utf8')),original);
  skills('install');
  const installed = skills('status');
  const entries = JSON.parse(readFileSync(path.join(dir,'skills/aige-guide/references/catalog.json'),'utf8')).groups.flatMap(g => g.items);
  assert.equal(entries.filter(e => e.name.startsWith('aige-design-')).length, 20);
  for (const {name} of entries) {
    assert.match(installed, new RegExp(name + '\\s+ok'));
    const source = readFileSync(path.join(dir,'skills',name,'SKILL.md'),'utf8');
    assert.ok(source.split(/\r?\n/).includes('name: ' + name), name);
  }
  skills('uninstall');
  skills('export');
  assert.match(skills('status'), /aige-guide\s+ok/);
  assert.equal(run('skills/aige-skills','check','--platform','workbuddy','--hook'), '');
  console.log('4 种配置、stdio 工具发现、通用配置增删、Skills 安装与校验通过');
} finally { rmSync(dir,{recursive:true,force:true,maxRetries:3}); }
