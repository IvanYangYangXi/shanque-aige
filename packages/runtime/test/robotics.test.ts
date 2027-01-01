import { expect, it } from 'vitest';
import init from '@mujoco/mujoco';
import { defaults, simulate, sweep, verify, csv, validate } from '../src/robotics';

const physics = init();
it('MuJoCo 四组基准、重置与输出限幅', async () => {
  const mj = await physics;
  const rows = verify(mj);
  expect(rows.map(r=>r.pass)).toEqual([true,true,true,true]);
  expect(rows[3].peak).toBe(0);
  expect(rows[2].saturation).toBe(2000);
  expect(simulate(mj,defaults).metrics.final).toEqual(rows[0].final);
});
it('物理、控制、延迟和转头独立', async () => {
  const mj = await physics;
  const fast = simulate(mj,defaults), slow = simulate(mj,{...defaults,hz:60});
  expect(fast.metrics.updates).toBe(2000);
  expect(slow.metrics.updates).toBe(120);
  expect(slow.angle[60]-fast.angle[60]).toBeCloseTo(1.02689,4);
  const dual = simulate(mj,{...defaults,dual:true,delay:5});
  expect(dual.yaw[2000]).toBeCloseTo(30,2);
  expect(dual.torque[5]).toBe(0);
  expect(dual.torque[6]).toBeCloseTo(.1);
  expect(csv(dual).trim().split('\n')).toHaveLength(2002);
  expect(simulate(mj,{...defaults,compensate:true}).metrics.final).toBeCloseTo(20,4);
});
it('扫描按 RMS 排序，无效参数拒绝进入模型', async () => {
  const rows = sweep(await physics,defaults);
  expect(rows.length).toBe(10);
  expect(rows.every((r,i)=>!i || r.rms>=rows[i-1].rms)).toBe(true);
  for (const bad of [{hz:0},{delay:1.5},{grams:NaN},{powered:1},{target:'"'}])
    expect(()=>validate({...defaults,...bad})).toThrow();
});
