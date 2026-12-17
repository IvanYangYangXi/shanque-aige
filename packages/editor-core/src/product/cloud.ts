import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { endpointOf, parseSettings, plugin, resolveCloud, type CloudDefaults } from '@aige/shanque-cloud/config';
import { atomicWrite } from '../fsutil';
import { userDir } from './logs';

export const newGameId = () => 'g_' + randomUUID().replaceAll('-','');
const defaultsPath = () => path.join(userDir(),'shanque-cloud.json');
const projectPath = (root:string) => path.join(root,plugin.config);
async function json(file:string) {
  try { return JSON.parse(await fs.readFile(file,'utf8')); }
  catch(e) { if((e as NodeJS.ErrnoException).code==='ENOENT')return null; throw new Error('山雀云：无法读取 '+file); }
}
export async function cloudInfo(root:string) {
  const local=await json(projectPath(root));
  const legacy=!local && (await json(path.join(root,'settings/build.json')))?.accounts===true;
  const fallback='g_'+createHash('sha256').update(path.resolve(root)).digest('hex').slice(0,32);
  const project=parseSettings(local??{enabled:legacy,mode:legacy?'standalone':'inherit'},fallback);
  const defaults: CloudDefaults={endpoint:endpointOf((await json(defaultsPath()))?.endpoint)};
  const runtime=legacy ? undefined : resolveCloud(project,defaults);
  return {plugin,project,defaults,runtime,legacy};
}
export async function configureCloud(root:string, params:Record<string,unknown>) {
  const current=await cloudInfo(root);
  const patch=params.project as Partial<typeof current.project>|undefined;
  const project=patch===undefined?undefined:parseSettings({...current.project,...patch,
    features:{...current.project.features,...patch.features}},current.project.gameId);
  const defaults=params.defaults as Partial<CloudDefaults>|undefined;
  const endpoint=defaults===undefined?undefined:endpointOf(defaults.endpoint);
  if(endpoint!==undefined)await atomicWrite(defaultsPath(),JSON.stringify({endpoint},null,2)+'\n');
  if(project)await atomicWrite(projectPath(root),JSON.stringify(project,null,2)+'\n');
  return cloudInfo(root);
}
export async function initializeCloud(root:string) {
  const c=await json(projectPath(root));
  if(c)await atomicWrite(projectPath(root),JSON.stringify(parseSettings({...c,gameId:newGameId()},''),null,2)+'\n');
}
