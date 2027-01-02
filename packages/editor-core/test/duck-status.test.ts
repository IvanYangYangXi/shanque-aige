import {it,expect} from 'vitest';
import {snapshot,privateAddress} from '../src/duck-status';

const sample={motors:[30,31],servo_ids:[31],raw_mask:2,raw_pos:[2047,2048],angles:[0,-.08],
  feedback_age_ms:10,mcu_seq:34,imu_ok:true,acc:[1,2,3],gyro:[4,5,6],extra:'private'};

it('only accepts literal LAN addresses',()=>{
  for(const ip of ['10.1.2.3','172.31.0.1','192.168.1.2'])expect(privateAddress(ip)).toBe(true);
  for(const ip of ['172.32.0.1','localhost','127.0.0.1','10.1.2.3:80','192.168.1.1/','169.254.0.1','::1'])
    expect(privateAddress(ip)).toBe(false);
});
it('looks up ID 31 by index and suppresses stale placeholders',()=>{
  expect(snapshot(sample)).toMatchObject({online:true,raw:2048,angle:-.08,acc:[1,2,3]});
  expect(snapshot(sample)).not.toHaveProperty('extra');
  expect(snapshot({...sample,servo_ids:[]})).toMatchObject({online:false,raw:null,angle:null});
  expect(snapshot({...sample,raw_mask:1})).toMatchObject({online:true,raw:null});
  expect(snapshot({...sample,imu_ok:false})).toMatchObject({acc:null,gyro:null});
  expect(snapshot({...sample,acc:[1,null,2]}).acc).toBeNull();
  expect(()=>snapshot({})).toThrow();
});
