import {expect,test,vi} from 'vitest';
import {emailAuth} from '../src/email';
import {deployWithMcp} from '../src/oauth';

test('signup, resend, and verification use separate GoTrue calls; no session from an unconfirmed signup', async()=>{
  const email='example@example.org', target='https://example.org/confirm/';
  const send=vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({user:{email}}))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json({access_token:'test-only',user:{id:'user',email}}));
  const auth=emailAuth('https://example.supabase.co',()=>({}),send);
  await expect(auth('register',email,'placeholder',target)).rejects.toMatchObject({code:'email_pending'});
  expect(await auth('resend',email,'',target)).toBeNull();
  const user=await auth('verify',email,'012345');
  expect(user).toEqual({id:'user',name:email,guest:false});
  expect(send.mock.calls.map(([url])=>new URL(String(url)).pathname)).toEqual(['/auth/v1/signup','/auth/v1/resend','/auth/v1/verify']);
  expect(new URL(String(send.mock.calls[0][0])).searchParams.get('redirect_to')).toBe(target);
  expect(new URL(String(send.mock.calls[1][0])).searchParams.get('redirect_to')).toBe(target);
  expect(JSON.parse(String(send.mock.calls[1][1]?.body))).toEqual({type:'signup',email});
  expect(JSON.parse(String(send.mock.calls[2][1]?.body))).toEqual({type:'email',email,token:'012345'});
});
test('differentiate pending, invalid, expired and rate limited without exposing provider responses',async()=>{
  for(const [error_code,status,code] of [['email_not_confirmed',400,'email_unconfirmed'],['invalid_credentials',400,'invalid_credentials'],['otp_expired',403,'otp_expired'],['over_email_send_rate_limit',429,'rate_limited']] as const){
    const auth=emailAuth('https://example.supabase.co',()=>({}),async()=>Response.json({error_code,msg:'private detail'},{status}));
    await expect(auth('login','player@example.org','placeholder')).rejects.toMatchObject({code});
  }
});
test('an incorrect upgrade hash never overwrites a deployed function', async()=>{
  const ref='abcdefghijklmnopqrst',invoke=vi.fn(async(name:string)=>{
    if(name==='get_project_url')return {url:'https://'+ref+'.supabase.co'};
    if(name==='list_edge_functions')return [{slug:'shanque-cloud'}];
    if(name==='get_edge_function')return {verify_jwt:false,files:[{content:'different release'}]};
    return [];
  });
  await expect(deployWithMcp({ref,games:[{gameId:'first'}],origins:['https://play.example.org'],code:'release',previousSha256:'0'.repeat(64),name:'test'},invoke)).rejects.toThrow('未覆盖');
  expect(invoke.mock.calls.map(x=>x[0])).not.toContain('deploy_edge_function');
});
