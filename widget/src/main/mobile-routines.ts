export interface MobileRoutine {
  id:string; name:string; instructions:string;
  // Internal only. Never serialize this field to a client.
  target?:string;
}
export interface Saved extends MobileRoutine {
  trigger:string;enabled:boolean;n8nWebhookUrl?:string;n8nWorkflowId?:string;
  lastRun?:string;lastResult?:string;lastStatus?:string;
}
export function available(rows:Saved[],pro:boolean,workflows:boolean):MobileRoutine[]{
  const result:MobileRoutine[]=[
    {id:'demo-plan',name:'Daily plan',instructions:'Draft a 30-minute plan for testing HomeBot Mobile chat and reconnection. Include a pass criterion and a fallback. Do not claim tests have run.'},
    {id:'demo-radio',name:'Radio review',instructions:'Draft a short human review checklist for a Nuvu Radio submission covering rights, audio quality and metadata. Do not claim rights are cleared or publish anything.'}
  ];
  if(!pro)return result;
  for(const r of rows){
    if(!r||typeof r.id!=='string'||!r.id.startsWith('auto-')||r.trigger!=='manual'||r.enabled!==true||
       typeof r.name!=='string'||typeof r.instructions!=='string'||!r.instructions.trim()||r.instructions.length>6000)continue;
    if(r.name.startsWith('[Remote] ')&&!r.n8nWebhookUrl&&!r.n8nWorkflowId)
      result.push({id:r.id,name:r.name,instructions:r.instructions});
    if(workflows&&r.name.startsWith('[Mobile n8n] ')&&typeof r.n8nWebhookUrl==='string'&&
       /^http:\/\/(?:localhost|127\.0\.0\.1):5678\/webhook\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(r.n8nWebhookUrl)){
      result.push({id:r.id,name:r.name,target:r.n8nWebhookUrl.replace('localhost:','127.0.0.1:'),instructions:r.instructions});
    }
  }
  return result;
}
export async function dispatchWorkflow(r:MobileRoutine,headers:Record<string,string>,signal:AbortSignal,send:typeof fetch=fetch){
  if(!r.target||!/^http:\/\/127\.0\.0\.1:5678\/webhook\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(r.target))throw Error('Invalid local workflow');
  const res=await send(r.target,{method:'POST',headers,signal,redirect:'error',body:JSON.stringify({
    message:r.instructions,automation_id:r.id,automation_name:r.name
  })});
  await res.body?.cancel();
  if(!res.ok)throw Error('Workflow request failed');
  return 'Request accepted by local n8n. Check Executions on the PC to verify the outcome.';
}
