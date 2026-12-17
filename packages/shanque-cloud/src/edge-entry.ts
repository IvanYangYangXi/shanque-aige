// Built for Supabase Edge Runtime. Only the server reads the platform's built-in environment.
import postgres from 'postgres';
import { edgeHandler } from './edge';
import { pgStatement } from './schema';
import { emailAuth } from './email';
import type { Store } from './database';
declare const Deno:{env:{get(k:string):string|undefined};serve(handler:(req:Request)=>Promise<Response>):unknown};
const url=Deno.env.get('SUPABASE_URL')!;
const sql=postgres(Deno.env.get('SUPABASE_DB_URL')!,{prepare:false,max:1,idle_timeout:15,connect_timeout:8,onnotice:()=>{}});
const store:Store={
  query:async (text,params=[])=>Array.from(await sql.unsafe(pgStatement(text),params)),
  close:()=>sql.end({timeout:1}),
};
Deno.serve(edgeHandler(store,new URL(url).hostname.split('.')[0],
  emailAuth(url,()=>({apikey:Deno.env.get('SUPABASE_ANON_KEY')!}))));
