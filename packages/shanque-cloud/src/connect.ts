// Public values only. The host agent owns the MCP connection and its OAuth lifecycle.
export const platforms = ['lightai','workbuddy','codebuddy','codex','claude','cursor','vscode','gemini','opencode','chatgpt','other'] as const;
export type Platform = typeof platforms[number];
export const platformLabels: Record<Platform,string> = {
  lightai:'Light AI', workbuddy:'WorkBuddy', codebuddy:'CodeBuddy', codex:'Codex', claude:'Claude Code',
  cursor:'Cursor', vscode:'VS Code', gemini:'Gemini CLI', opencode:'OpenCode', chatgpt:'ChatGPT', other:'其他平台',
};
export const refPattern = /^[a-z0-9]{20}$/;
export const docs = 'https://supabase.com/docs/guides/getting-started/mcp';
export function connectionPlan(ref:string, platform:Platform='other', readOnly=false) {
  if (!refPattern.test(ref)) throw new Error('项目编号应为 20 个小写字母或数字');
  if (!platforms.includes(platform)) throw new Error('未知 Agent 平台');
  const url = 'https://mcp.supabase.com/mcp?project_ref='+ref+'&features=database,functions,development,docs'+(readOnly?'&read_only=true':'');
  const api = 'https://'+ref+'.supabase.co';
  const pretty=(v:unknown)=>JSON.stringify(v,null,2);
  let config=url, steps='在当前平台的 MCP 管理入口新增远程服务器，选择 Streamable HTTP，完成 Supabase 浏览器授权。';
  const name='supabase-'+ref;
  switch(platform) {
    case 'lightai': steps='在 Light AI 当前版本的连接器或 MCP 管理入口查找 Supabase，使用支持 OAuth 的远程 HTTP 连接。若没有该入口，可展开下方的山雀临时授权。';break;
    case 'workbuddy': steps='在 WorkBuddy 连接器管理中查找 Supabase，或用自定义连接器添加远程 HTTP 地址。按界面完成信任、OAuth 和重载。';break;
    case 'codebuddy': steps='在当前 CodeBuddy 客户端的 MCP 设置中添加远程 HTTP 服务，按提示完成 OAuth。';break;
    case 'codex': config='codex mcp add '+name+' --url "'+url+'"\ncodex mcp login '+name;steps='在 Codex CLI 执行，按浏览器提示授权，使用 codex mcp list 确认。';break;
    case 'claude': config='claude mcp add --scope project --transport http '+name+' "'+url+'"';steps='在项目目录执行，然后在 Claude Code 的 /mcp 中选择该服务并授权。';break;
    case 'gemini': config='gemini mcp add -t http '+name+' "'+url+'"';steps='在 Gemini CLI 执行后使用 /mcp auth '+name+'。';break;
    case 'cursor': config=pretty({mcpServers:{[name]:{url}}});steps='合并到项目 .cursor/mcp.json 的 mcpServers，启用后在 Cursor 内授权。';break;
    case 'vscode': config=pretty({servers:{[name]:{type:'http',url}}});steps='合并到项目 .vscode/mcp.json 的 servers，在 MCP: List Servers 中启动并授权。';break;
    case 'opencode': config='opencode mcp add\nopencode mcp auth '+name;steps='在 OpenCode 添加 remote 服务，名称使用 '+name+'，地址见上方；完成后执行第二行授权。';break;
    case 'chatgpt': steps='在 ChatGPT 的应用目录中连接 Supabase。预置应用可能不支持指定项目或写操作，务必核对可用工具和目标项目。此授权只对 ChatGPT 生效。';break;
  }
  return { ref, platform, name, readOnly, url, config, steps, docs, api, endpoint:api+'/functions/v1/shanque-cloud',
    verify:'在当前会话重新发现工具，调用 Supabase 的 get_project_url 核对 '+api+'，再用 list_migrations 和 list_edge_functions 只读验证。' };
}

// Fallback for stdio clients: prefer explicit host information, never infer from installed apps.
export function detectPlatform(client=''):Platform {
  const id=client.toLowerCase().replace(/[^a-z0-9]/g,'');
  for(const p of ['lightai','workbuddy','codebuddy','cursor','opencode','codex','claude','gemini','chatgpt','vscode'] as const)
    if(id.includes(p))return p;
  return 'other';
}
