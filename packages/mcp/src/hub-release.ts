import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';

export const repo='IvanYangYangXi/shanque-aige';
export const target=process.platform+'-'+process.arch;
const asset='shanque-engine-'+target;
const releases='https://github.com/'+repo+'/releases/';
const maxZip=256*1024*1024;
const tagPattern=/^v\d+\.\d+\.\d+$/;
function invalid(message:string):never{throw new Error(message);}
export interface PackageInfo {
  format:string;tag:string;commit:string;target:string;version:string;release:boolean;bytes:number;sha256:string;
}

async function download(url:string,limit:number,timeout:number,progress?:(s:string)=>void){
  const resp=await fetch(url,{signal:AbortSignal.timeout(timeout),headers:{'User-Agent':'Shanque-Hub'}});
  if(!resp.ok || !resp.body) throw Error('GitHub HTTP '+resp.status);
  if(Number(resp.headers.get('content-length'))>limit) invalid('下载文件超过限制');
  const parts:Buffer[]=[];
  let size=0;
  for await(const chunk of resp.body){
    size+=chunk.length;
    if(size>limit) invalid('下载文件超过限制');
    parts.push(Buffer.from(chunk));
    progress?.('下载预编译 ZIP · '+Math.floor(size*100/limit)+'%');
  }
  return Buffer.concat(parts);
}
export function checkInfo(info:PackageInfo,official=true){
  if(!info || typeof info.version!=='string' || typeof info.tag!=='string' || typeof info.commit!=='string' || typeof info.sha256!=='string' || info.format!=='shanque.engine-package/1' || info.target!==target ||
    !tagPattern.test(info.tag) || info.tag!=='v'+info.version || (official && info.release!==true) ||
    !/^[0-9a-f]{40}$/.test(info.commit) || !/^[0-9a-f]{64}$/.test(info.sha256) ||
    !Number.isSafeInteger(info.bytes) || info.bytes<=0 || info.bytes>maxZip) invalid('发布清单与当前平台或版本不匹配');
  return info;
}
async function manifest(tag?:string){
  if(tag && !tagPattern.test(tag)) invalid('请选择正式版本标签');
  const url=releases+(tag?'download/'+tag:'latest/download')+'/'+asset+'.json';
  const info=checkInfo(JSON.parse((await download(url,16384,15000)).toString('utf8')));
  if(tag && info.tag!==tag) invalid('发布标签与清单不一致');
  return info;
}

// 无 Git 环境也可获取正式版本。API 限流时退到最新正式包清单。
export async function listReleases(){
  if(target!=='win32-x64') return [];
  try {
    const url='https://api.github.com/repos/'+repo+'/releases?per_page=50';
    const list=JSON.parse((await download(url,4*1024*1024,10000)).toString('utf8'));
    const tags:string[]=list.filter((r:{draft:boolean;prerelease:boolean;tag_name:string;assets:{name:string}[]})=>
      !r.draft && !r.prerelease && tagPattern.test(r.tag_name) &&
      ['.zip','.json'].every(ext=>r.assets.some(a=>a.name===asset+ext))).map((r:{tag_name:string})=>r.tag_name);
    return tags.sort((a,b)=>b.localeCompare(a,'en',{numeric:true}));
  } catch {
    try {return [(await manifest()).tag];}
    catch(e){if((e as Error).message==='GitHub HTTP 404') return [];throw e;}
  }
}

// 仅读取本仓库 createZip 生成的扁平普通文件条目。禁止链接、盘符、路径越界和重名覆盖。
export async function unpackEngine(zip:Buffer,dir:string,meta:PackageInfo,official=true){
  checkInfo(meta,official);
  if(zip.length!==meta.bytes || createHash('sha256').update(zip).digest('hex')!==meta.sha256)
    invalid('ZIP 的 SHA-256 或长度不匹配，请重新下载');
  const end=zip.length-22;
  if(end<0 || zip.readUInt32LE(end)!==0x06054b50) invalid('ZIP 目录缺失');
  let cursor=0,expanded=0;
  const count=zip.readUInt16LE(end+10),central=zip.readUInt32LE(end+16);
  if(!count || count>30000 || central+zip.readUInt32LE(end+12)!==end) invalid('ZIP 目录无效');
  for(let i=0;i<count;i++){
    if(cursor+30>central || zip.readUInt32LE(cursor)!==0x04034b50 || zip.readUInt16LE(cursor+6)!==0x800)
      invalid('ZIP 条目无效');
    const method=zip.readUInt16LE(cursor+8),crc=zip.readUInt32LE(cursor+14);
    const size=zip.readUInt32LE(cursor+18),raw=zip.readUInt32LE(cursor+22);
    const len=zip.readUInt16LE(cursor+26),start=cursor+30+len;
    if(start+size>central || zip.readUInt16LE(cursor+28)!==0 || ![0,8].includes(method) ||
      raw>192*1024*1024 || (expanded+=raw)>768*1024*1024) invalid('ZIP 条目过大或格式不支持');
    const name=zip.toString('utf8',cursor+30,start);
    if(name.split('/').some(p=>!p || /[. ]$|[\\:*?"<>|\x00-\x1f]|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)))
      invalid('ZIP 文件名无效');
    const file=path.join(dir,name);
    const body=zip.subarray(start,start+size);
    const data=method===8?inflateRawSync(body,{maxOutputLength:raw||1}):body;
    if(data.length!==raw || crc32(data)!==crc) invalid('ZIP 文件内容损坏');
    await mkdir(path.dirname(file),{recursive:true});
    await writeFile(file,data,{flag:'wx'});
    cursor=start+size;
  }
  if(cursor!==central) invalid('ZIP 文件数不匹配');
  const info=JSON.parse(await readFile(path.join(dir,'shanque-package.json'),'utf8'));
  for(const key of ['format','target','version','commit','tag','release'] as const)
    if(info[key]!==meta[key]) invalid('ZIP 内外清单不一致');
}

export async function downloadEngine(tag:string,dir:string,progress:(s:string)=>void){
  const meta=await manifest(tag);
  const zip=await download(releases+'download/'+meta.tag+'/'+asset+'.zip',meta.bytes,300000,progress);
  progress('校验 SHA-256 并解压');
  await unpackEngine(zip,dir,meta);
  return meta;
}
