import assert from 'node:assert/strict';
import {request} from 'node:http';
import {once} from 'node:events';
import {companion} from '../widget/src/main/companion.ts';
import {companionPage} from '../widget/src/main/companion-page.ts';
import {Script} from 'node:vm';
new Script(companionPage.split('<script>')[1].split('</script>')[0]);
const host='pc.sample.ts.net:8443',origin='https://'+host,login='test@example.invalid';
import {available,dispatchWorkflow} from '../widget/src/main/mobile-routines.ts';
let assertions=0,workflowCalls=0,drafts=[];
const local={id:'auto-test',name:'[Mobile n8n] Test',enabled:true,trigger:'manual',instructions:'Check',n8nWebhookUrl:'http://localhost:5678/webhook/test'};
const visible=(change={},paid=true,enabled=true)=>available([{...local,...change}],paid,enabled);
check(visible().length===3);
for(const change of [{enabled:false},{trigger:'schedule'},{name:'[Remote] Not allowed'},...['https://example.org/webhook/test','http://localhost:5678/webhook/../admin','http://localhost:5678/webhook/test?token=1','http://localhost:5678/webhook/%20'].map(n8nWebhookUrl=>({n8nWebhookUrl}))])check(visible(change).length===2);
check(visible({},false).length===2&&visible({},true,false).length===2);
const webhook=visible()[2];
const ack=await dispatchWorkflow(webhook,{'X-HOMEBOT-Auth':'test'},new AbortController().signal,async(url,init)=>{
 check(url==='http://127.0.0.1:5678/webhook/test'&&init.redirect==='error');
 check(init.headers['X-HOMEBOT-Auth']==='test'&&JSON.parse(init.body).automation_id==='auto-test');
 return new Response('private',{status:202});
});
check(!ack.includes('private')&&ack.includes('accepted'));
await assert.rejects(dispatchWorkflow({...webhook,target:'https://example.org'}, {},new AbortController().signal,async()=>{throw Error('network')}),/Invalid local/);

function check(v){assert.ok(v);assertions++}
async function launch(){
 let clock=1000,code,token='',calls=0,done=0,aborted=false;
 let routine={id:'1',name:'sample',instructions:'Do this'};
 const service=companion({origin,login,page:companionPage,clock:()=>clock,
   saveDraft:async text=>{drafts.push(text)},workflow:async()=>{workflowCalls++;return 'accepted'},
   showCode:c=>{code=c},routines:()=>routine?[routine]:[],radio:async()=>'On air',projects:async()=>'Repo',
   reply:async(turns,signal)=>{
     calls++;const prompt=turns.at(-1).content;
     if(prompt==='wait')return new Promise(resolve=>signal.addEventListener('abort',()=>{aborted=true;resolve('late')}));
     if(prompt==='blank')return ' ';
     return 'reply '+prompt;
   },done:()=>{done++}});
 service.server.listen(0,'127.0.0.1');await once(service.server,'listening');
 const post=(action,data={},headers={})=>new Promise((resolve,reject)=>{
   const req=request({hostname:'127.0.0.1',port:service.server.address().port,path:'/api/'+action,method:'POST',
     headers:{host,'Tailscale-User-Login':login,'Content-Type':'application/json','X-HomeBot-Client':'android',Authorization:'Bearer '+token,...headers}},res=>{
       let raw='';res.on('data',b=>raw+=b);res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(raw),headers:res.headers}));
     });req.on('error',reject);req.end(JSON.stringify(data));
 });
 return {post,code,service,advance:n=>clock+=n,setToken:t=>token=t,change:s=>routine=s,stats:()=>({calls,done,aborted})};
}
for(const test of ['locked','timeout','web','native']){
 const h=await launch(),{post,code}=h;
 try{
  check(code.length===10);
  if(test==='locked'){for(let i=0;i<5;i++)check((await post('pair',{code:'x'})).status===401);check((await post('pair',{code})).status===401);continue}
  if(test==='timeout'){h.advance(300000);check((await post('pair',{code})).status===401);continue}
  check((await post('state')).status===401);
  for(const headers of [{Host:'other.example'},{Origin:'https://foreign.example'},{'Tailscale-User-Login':'wrong'}])
    check((await post('pair',{code},headers)).status===403);
  if(test==='web'){
    const web={'X-HomeBot-Client':'web',Origin:origin};
    const response=await post('pair',{code},web);
    check(response.status===200&&!response.data.token);
    const cookie=response.headers['set-cookie'][0];check(cookie.includes('Secure; HttpOnly; SameSite=Strict'));
    check((await post('state',{}, {...web,Cookie:cookie.split(';')[0]})).status===200);
    h.advance(28800000);check((await post('state',{}, {...web,Cookie:cookie.split(';')[0]})).status===401);continue;
  }
  const response=await post('pair',{code});check(response.data.token.length===64);h.setToken(response.data.token);
  const state=async()=>(await post('state')).data;
  check((await post('pair',{code})).status===401);
  check((await post('chat',{text:'a'.repeat(17000)})).status===413);
  check((await post('chat',{text:'Hi'})).status===202);check((await state()).job.output==='reply Hi');
  await post('chat',{text:'blank'});check((await state()).job.status==='failed');
  await post('chat',{text:'wait'});const j=(await state()).job;
  check((await post('chat',{text:'again'})).status===409);
  check((await post('stop',{id:'wrong'})).status===409);
  await post('stop',{id:j.id});check(h.stats().aborted&&(await state()).job.status==='stopped');
  check((await post('prepare',{id:'missing'})).status===403);
  const prepare=async()=>{await post('prepare',{id:'1'});return {id:(await state()).pending.id}};
  const rejected=await prepare();await post('reject',rejected);check((await post('approve',rejected)).status===409);
  const expired=await prepare();h.advance(90001);check((await post('approve',expired)).status===409);
  const changed=await prepare();h.change({id:'1',name:'changed',instructions:'different'});
  check((await post('approve',changed)).status===409);
  const live=await prepare();check((await post('approve',live)).status===202);
  check((await post('approve',live)).status===409);check(h.stats().done===1&&h.stats().calls===4);
  await post('projects');check((await state()).projects==='Repo');check((await state()).radio==='On air');
  check((await post('shell')).status===404);
  h.change(webhook);
  const ticket=async()=>{check((await post('prepare',{id:webhook.id})).status===200);const p=(await state()).pending;check(!JSON.stringify(p).includes('/webhook/'));return {id:p.id}};
  const first=await ticket();h.change({...webhook,target:webhook.target+'2'});
  check((await post('approve',first)).status===409&&workflowCalls===0);
  const next=await ticket();check((await post('approve',next)).status===202);
  check((await state()).job.output==='accepted'&&workflowCalls===1);
  check((await post('approve',next)).status===409&&workflowCalls===1);
  for(const demo of available([],false,false)){
    h.change(demo);await post('prepare',{id:demo.id});await post('approve',{id:(await state()).pending.id});
    check((await state()).job.output==='reply '+demo.instructions);
  }
  await post('chat',{text:'code draft test a function'});
  check((await state()).job.output.includes('Saved for review')&&drafts.length===1);
  await post('logout');check((await post('state')).status===401);
 }finally{h.service.server.close()}
}
console.log(assertions+' checks passed using real loopback HTTP and simulated service dependencies');
