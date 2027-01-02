import http from 'node:http';
import { isIPv4 } from 'node:net';

export function privateAddress(ip: string) {
  if (!isIPv4(ip)) return false;
  const [a,b] = ip.split('.').map(Number);
  return a===10 || (a===192 && b===168) || (a===172 && b>=16 && b<=31);
}

const numeric = (v: unknown) => typeof v==='number' && Number.isFinite(v) ? v : null;
function vector(v: unknown) {
  return Array.isArray(v) && v.length===3 && v.every(Number.isFinite) ? v : null;
}

// Publish only dashboard measurements. Never pass arbitrary device JSON to the client.
export function snapshot(s: any) {
  if (!Array.isArray(s?.motors) || !Array.isArray(s.servo_ids) ||
      !Number.isSafeInteger(s.mcu_seq) || numeric(s.feedback_age_ms)===null || s.feedback_age_ms<0)
    throw Error('Invalid XGO status');
  const i=s.motors.indexOf(31);
  const online=i>=0 && i<31 && s.servo_ids.includes(31);
  const valid=online && Number.isInteger(s.raw_mask) && s.raw_mask>=0 && !!(s.raw_mask & (1<<i));
  const imu=s.imu_ok===true;
  return {
    seq:s.mcu_seq, age:s.feedback_age_ms, hz:numeric(s.feedback_hz),
    enabled:typeof s.enabled==='boolean'?s.enabled:null, voltage:numeric(s.voltage_v),
    online, raw:valid?numeric(s.raw_pos?.[i]):null, calibrated:valid && s.cal_done?.[i]===true,
    angle:valid?numeric(s.angles?.[i]):null, imuSeq:numeric(s.mcu_runtime?.imu_seq),
    imuHz:numeric(s.mcu_runtime?.imu_hz), acc:imu?vector(s.acc):null,
    gyro:imu?vector(s.gyro):null, gravity:imu?vector(s.gravity):null,
  };
}

export function readDuck(ip:string, signal:AbortSignal) {
  if(!privateAddress(ip)) throw Error('Invalid LAN address');
  return new Promise<ReturnType<typeof snapshot>>((resolve,reject)=>{
    const request=http.get({hostname:ip,port:9527,path:'/api/status',agent:false,
      signal:AbortSignal.any([signal,AbortSignal.timeout(1500)])},response=>{
      response.on('error',reject);
      if(response.statusCode!==200){response.destroy();reject(Error('Status unavailable'));return}
      const chunks:Buffer[]=[];
      let size=0;
      response.on('data',(chunk:Buffer)=>{
        size+=chunk.length;
        if(size>1048576){response.destroy(Error('Oversized response'));return}
        chunks.push(chunk);
      });
      response.on('end',()=>{
        try {resolve(snapshot(JSON.parse(Buffer.concat(chunks).toString('utf8'))))}
        catch(error){reject(error)}
      });
    });
    request.on('error',reject);
  });
}
