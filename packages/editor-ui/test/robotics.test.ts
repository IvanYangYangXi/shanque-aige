import {expect,it} from 'vitest';
import {sampleMotion,validMotion} from '@aige/core';
import {bakeTrack,duckOps} from '../src/robotics/bake';
import {parseRecording} from '../src/robotics/record';

it('烘焙 1 ms 的记录为山雀可编辑轨道，包含端点并保留瞬态',()=>{
  const input=Float64Array.from({length:2001},(_,i)=>23*Math.sin(i/76)*Math.exp(-i/230));
  const m=bakeTrack(input,'rz');
  expect(validMotion(m)).toBe(true);
  expect(m.keys.length).toBeLessThan(256);
  let error=0;
  input.forEach((n,i)=>{error=Math.max(error,Math.abs(sampleMotion(m,i/2000).rz-n))});
  expect(error).toBeLessThanOrEqual(.020001);
  expect(duckOps(input,input).length).toBe(20);
  expect(()=>bakeTrack(new Float64Array(13),'ry')).toThrow();
  expect(()=>bakeTrack(Float64Array.from(input,(_,i)=>i%2),'ry')).toThrow();
});

it('时间戳插值、缺失值与旧对照记录',()=>{
  const r=parseRecording('record.csv','time_s,angle_1khz_deg,torque_1khz_Nm\r\n0.01,5,0\r\n0.02,7,0.1\r\n');
  expect(r.angle[0]).toBeNaN();
  expect(r.angle[15]).toBeCloseTo(6);
  expect(r.torque[15]).toBeCloseTo(.05);
  expect(r.yaw[15]).toBeNaN();
  expect(r.angle[21]).toBeNaN();
  for (const rows of ['0,2\n0,3','0,1\n0.1,','0,3\n0.2,Infinity','3,0\n4,2'])
    expect(()=>parseRecording('a','time_s,angle_deg\n'+rows)).toThrow();
});
