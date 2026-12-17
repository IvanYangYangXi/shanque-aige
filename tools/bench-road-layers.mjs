// 同一块 256 m 地形，固定每条路 2048 个覆盖采样；只计合成，不含磁盘、网格重建和 GPU。
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { readFileSync } from 'node:fs';
const file='packages/editor-core/src/world/height-layers.ts';
async function compile(source) {
  const r=await build({stdin:{contents:source,loader:'ts'},bundle:true,platform:'node',format:'esm',write:false,external:['@aige/core']});
  // 仅调用不依赖外部函数的 composeHeight。
  const js=r.outputFiles[0].text.replace(/^import .*? from "@aige\/core";$/gm,'');
  return (await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'))).composeHeight;
}
const current=await compile(readFileSync(file,'utf8'));
const base=process.argv[2] ? await compile(execFileSync('git',['show',process.argv[2]+':'+file],{encoding:'utf8'})) : null;
const n=513*513;
for(const count of [0,10,50,100,200]){
  const layers=[],active=new Set(),patches={sculpt:[0,1]};
  layers.push({id:'sculpt',opacity:1,visible:true});
  for(let k=0;k<count;k++){
    const id='road'+k;
    layers.push({id,owner:id,opacity:1,visible:true});active.add(id);
    const patch=patches[id]=[];
    for(let j=0;j<2048;j++) patch.push((k*1800+j)%n,17000+k,j%5===0?.375:1);
  }
  const c={heights:new Uint16Array(n),stack:{base:new Uint16Array(n).fill(16000),patches}};
  const digest=()=>createHash('sha256').update(c.heights).digest('hex');
  const bench=fn=>{
    const ms=[];
    for(let i=0;i<17;i++){
      const start=performance.now();fn(c,layers,active);
      if(i>=4)ms.push(performance.now()-start);
    }
    return +ms.sort((a,b)=>a-b)[6].toFixed(2);
  };
  const old=base?bench(base):null,expected=digest();
  const visible=bench(current);
  if(base && expected!==digest()) throw Error('合成结果不一致');
  for(const l of layers)if(l.owner)l.visible=false;
  console.log({count,old,visible,hidden:bench(current)});
}
