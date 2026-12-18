// One explicitly paired phone. No shell, filesystem, generic IPC or arbitrary URL endpoints.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

import type {MobileRoutine as Routine} from './mobile-routines';
type Job = {id:string;name:string;status:'running'|'completed'|'failed'|'stopped';output:string};
type Turn = {role:'user'|'assistant';content:string};
export interface RemoteOptions {
  origin:string;
  login:string;
  page:string;
  routines:()=>Routine[];
  reply:(turns:Turn[], signal:AbortSignal)=>Promise<string>;
  radio:()=>Promise<string>;
  projects:()=>Promise<string>;
  showCode:(code:string)=>void;
  done?:(routine:Routine, job:Job)=>void;
  workflow?:(routine:Routine,signal:AbortSignal)=>Promise<string>;
  plan?:()=>string;
  saveDraft?:(text:string)=>Promise<void>;
  clock?:()=>number;
}
const random=()=>randomBytes(32).toString('hex');
function same(a:string,b:string){
  return !!a && !!b && a.length===b.length && /^[0-9a-f]+$/.test(a) &&
    timingSafeEqual(Buffer.from(a),Buffer.from(b));
}
export function companion(options:RemoteOptions){
  const {origin,login}=options;
  if(!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:8443$/.test(origin)||!login.trim())throw Error('Invalid private address or account');
  const host=new URL(origin).host;
  const now=options.clock||Date.now;
  let code='',until=0,attempts=0,token='',expires=0;
  let job:Job|null=null, pending:(Routine & {ticket:string;until:number})|null=null;
  let controller:AbortController|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let history:Turn[]=[];
  let projects='Tap refresh to read the desktop project dashboard.';
  let projectAt=-Infinity, radioAt=-Infinity, radio='Checking station…';
  function stop(){
    if(job?.status==='running'){job.status='stopped';job.output=job.name.startsWith('[Mobile n8n] ')?'Stopped waiting. Check n8n before retrying. The workflow may still run.':'Stopped on request.';}
    controller?.abort(); controller=undefined;
    clearTimeout(timer);
  }
  function revoke(){
    stop();token='';code='';pending=null;history=[];job=null;expires=0;
  }
  function begin(text:string,routine?:Routine){
    const draft=!routine&&options.saveDraft&&/^code draft\s+/i.test(text);
    if(draft)text='Draft a code change for human review. Include a test and any assumptions. Do not claim to have modified files. Request: '+text.slice(11);
    const work:Job={id:random(),name:routine?.name||'HomeBot chat',status:'running',output:''};
    job=work;
    const control=new AbortController(); controller=control;
    const turns:Turn[]=[...(routine?[]:history),{role:'user',content:text}];
    function finish(status:'failed'|'completed',output:string){
      if(work.status!=='running'||work!==job)return;
      clearTimeout(timer);
      work.status=status;work.output=output.slice(0,12000);
      if(!routine&&status==='completed')history=[...turns,{role:'assistant' as const,content:work.output}].slice(-8);
      if(routine)options.done?.(routine,{...work});
    }
    timer=setTimeout(()=>{control.abort();finish('failed',routine?.target?'Timed out. Check n8n before retrying.':'Model timed out.');},120000);
    void Promise.resolve().then(()=>{
      if(!routine?.target)return options.reply(turns,control.signal);
      if(!options.workflow)throw Error('Disabled');
      return options.workflow(routine,control.signal);
    }).then(async result=>{
      if(work.status!=='running'||work!==job)return;
      if(!result.trim())throw Error('blank');
      if(draft&&options.saveDraft){
        try{await options.saveDraft(result.slice(0,12000));result='Saved for review in HomeBot Mobile Drafts on the PC. No code was executed.\n'+result;}
        catch{result='Could not save to PC. Draft follows.\n'+result;}
      }
      finish('completed',result.trim());
    }).catch(()=>finish('failed',routine?.target?'Workflow status unknown. Check n8n before retrying.':'No usable local model response. Check Ollama and the selected model on the PC.'));
  }
  async function handle(req:IncomingMessage,res:ServerResponse){
    const headers=req.headers;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    function send(status:number,data:unknown={}){
      res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));
    }
    if(req.socket.remoteAddress!=='127.0.0.1'||headers.host!==host||
       headers['tailscale-user-login']!==login||(headers.origin&&headers.origin!==origin))return send(403);
    if(req.method==='GET'&&req.url==='/'){
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(options.page);return;
    }
    const native=headers['x-homebot-client']==='android';
    if(req.method!=='POST'||(!native&&headers.origin!==origin)||
      headers['content-type']?.split(';')[0]!=='application/json')return send(403);
    const parts:Buffer[]=[];let size=0;
    for await(const chunk of req){size+=chunk.length;if(size>16384)return send(413);parts.push(chunk);}
    let data:Record<string,unknown>;
    try{data=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{return send(400);}
    if(!data||typeof data!=='object'||Array.isArray(data))return send(400);
    if(req.url==='/api/pair'){
      if(!code||now()>=until||attempts>=5||typeof data.code!=='string'||!same(data.code,code)){
        attempts++;return send(401);
      }
      code=''; token=random(); expires=now()+8*3600000;
      if(!native)res.setHeader('Set-Cookie','__Host-hb='+token+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=28800');
      return send(200,native?{token,expires}:{expires});
    }
    const given=native?headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]:
      headers.cookie?.match(/(?:^|;\s*)__Host-hb=([a-f0-9]{64})(?:;|$)/)?.[1];
    if(now()>=expires||!same(given||'',token))return send(401);
    if(pending&&now()>=pending.until)pending=null;
    const id=data.id;
    switch(req.url){
      case '/api/logout':
        revoke();res.setHeader('Set-Cookie','__Host-hb=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0');return send(200);
      case '/api/state': {
        if(now()-radioAt>=10000){
          radioAt=now();
          void options.radio().then(s=>{radio=s;}).catch(()=>{radio='Station unavailable';});
        }
        return send(200,{plan:options.plan?.(),routines:options.routines().map(r=>({id:r.id,name:r.name})),radio,projects,job,
          pending:pending?{id:pending.ticket,name:pending.name,instructions:(pending.target?'This triggers a local n8n webhook. It can take external actions. Stopping only ends the wait.\n':'')+pending.instructions}:null});
      }
      case '/api/projects': {
        if(now()-projectAt<30000)return send(429);
        projectAt=now();projects='Refreshing…';
        void options.projects().then(s=>{projects=s.slice(0,12000);}).catch(()=>{projects='Refresh failed. Check the desktop dashboard.';});
        return send(202);
      }
      case '/api/chat':
        if(job?.status==='running'||pending)return send(409);
        if(typeof data.text!=='string'||!data.text.trim()||data.text.length>3000)return send(400);
        begin(data.text.trim());return send(202);
      case '/api/stop':
        if(!job||job.id!==id||job.status!=='running')return send(409);
        stop();return send(200);
      case '/api/prepare':{
        if(job?.status==='running'||pending)return send(409);
        const routine=options.routines().find(r=>r.id===id);
        if(!routine)return send(403);
        pending={...routine,ticket:random(),until:now()+90000};return send(200);
      }
      case '/api/approve':
      case '/api/reject':{
        if(!pending||id!==pending.ticket)return send(409);
        const decision=pending;pending=null;
        if(req.url==='/api/reject')return send(200);
        const r=options.routines().find(x=>x.id===decision.id);
        if(!r||r.target!==decision.target||r.name!==decision.name||r.instructions!==decision.instructions)return send(409);
        begin(r.instructions,r);return send(202);
      }
      default:return send(404);
    }
  }
  const server=createServer((req,res)=>{void handle(req,res).catch(()=>{if(!res.headersSent)res.writeHead(500);res.end();});});
  server.requestTimeout=15000;
  server.maxConnections=12;
  server.once('listening',()=>{
    code=String(randomInt(0,10000000000)).padStart(10,'0');until=now()+300000;
    options.showCode(code);
  });
  const expiry=setInterval(()=>{if(token&&now()>=expires)revoke();},5000);
  expiry.unref();
  server.once('close',()=>{clearInterval(expiry);revoke();});
  return {server,revoke};
}
