import { CloudError } from './features';

type Identity = {id:string;name:string;guest:boolean};
export type EmailAction = 'login'|'register'|'resend'|'verify';
export type Authenticate = (mode:EmailAction,email:string,value:string,redirect?:string)=>Promise<Identity|null>;

/** One Supabase request per action. Never retry a single-use code automatically. */
export function emailAuth(base:string, headers:()=>Record<string,string>, send=fetch):Authenticate {
  return async (mode,email,value,redirect)=>{
    const path={login:'token?grant_type=password',register:'signup',resend:'resend',verify:'verify'}[mode];
    const target=new URL(base+'/auth/v1/'+path);
    if(redirect&&(mode==='register'||mode==='resend'))target.searchParams.set('redirect_to',redirect);
    const body=mode==='resend'?{type:'signup',email}:mode==='verify'?{type:'email',email,token:value}:{email,password:value};
    const res=await send(target,{method:'POST',headers:{...headers(),'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
    const data=await res.json().catch(()=>null);
    if(res.status===429)throw new CloudError(429,'发送或验证次数过多，请稍后再试。','rate_limited');
    if(!res.ok){
      switch(data?.error_code??data?.code){
        case 'email_not_confirmed':throw new CloudError(403,'邮箱尚未确认。请输入最新邮件里的验证码，或点击邮件链接后用密码登录。','email_unconfirmed');
        case 'user_already_exists':throw new CloudError(409,'该邮箱已注册，请直接登录。','already_registered');
        case 'weak_password':throw new CloudError(400,'密码不符合要求，请增加长度或使用多种字符。','weak_password');
        case 'email_address_not_authorized':throw new CloudError(403,'当前邮件服务不能向此邮箱发信，请联系管理员配置 SMTP。','mail_restricted');
        case 'otp_expired':throw new CloudError(400,'验证码无效或已过期，请使用最新邮件或重新发送。','otp_expired');
      }
      if(res.status>=500)throw new CloudError(503,'认证或邮件服务暂时不可用，请稍后重试。','auth_unavailable');
      if(mode==='verify')throw new CloudError(400,'验证码不正确或已过期，请使用最新邮件。','otp_invalid');
      if(mode==='resend')throw new CloudError(400,'未能重发，请检查邮箱或直接用密码登录。','resend_failed');
      throw new CloudError(400,mode==='register'?'注册失败，请检查邮箱和密码。':'邮箱或密码不正确，请检查输入。','invalid_credentials');
    }
    if(mode==='resend')return null;
    if(mode==='register'&&!data?.access_token)
      throw new CloudError(403,'请查收注册邮件。输入验证码，或点击邮件链接后返回密码登录。','email_pending');
    if(!data?.access_token||!data.user?.id||data.user.email?.toLowerCase()!==email)throw new CloudError(401,'未能确认邮箱身份，请重新登录。');
    return {id:data.user.id,name:email,guest:false};
  };
}
