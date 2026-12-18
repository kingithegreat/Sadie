import { app, dialog } from 'electron';
import { companion } from './companion';
import { companionPage } from './companion-page';
import { getRadioStationStatus } from './radio-station';
import { runDashboardRefresh } from './project-dashboard/ipc';
import { getSettings } from './config-manager';
import { getCurrentTier } from './licensing';

import { available,dispatchWorkflow,type Saved } from './mobile-routines';
import { homebotWebhookHeaders } from './webhook-auth';
import { mkdir,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
export function enableCompanion(read:()=>Saved[],write:(rows:Saved[])=>void){
  const origin=process.env.HOMEBOT_REMOTE_ORIGIN;
  const login=process.env.HOMEBOT_REMOTE_LOGIN;
  if(!origin||!login)return;
  const workflows=process.env.HOMEBOT_MOBILE_WORKFLOWS==='1';
  const list=()=>available(read(),getCurrentTier()==='pro',workflows);
  const {server,revoke}=companion({
    origin,login,page:companionPage,
    showCode(code){
      void dialog.showMessageBox({
        type:'info',title:'HomeBot Mobile',message:'Pair one phone • '+code,
        detail:origin+'\nOnly enter the code on your own phone. Expires in five minutes. Access lasts eight hours. Quit HomeBot to revoke access.\n\nLocal chat, code drafts, project summaries, radio and manual prompts.'+(workflows?' Local n8n triggers enabled.':''),
        buttons:['Keep available','Disable remote'],defaultId:0,cancelId:1
      }).then(({response})=>{if(response!==0){revoke();server.close();}});
    },
    routines:list,
    plan:()=>getCurrentTier()==='pro'?'HomeBot Pro':'HomeBot Free',
    workflow:(r,signal)=>dispatchWorkflow(r,homebotWebhookHeaders(),signal),
    async saveDraft(text){
      const dir=join(app.getPath('documents'),'HomeBot Mobile Drafts');
      await mkdir(dir,{recursive:true});
      await writeFile(join(dir,randomUUID()+'.txt'),text,{flag:'wx'});
    },
    async reply(turns,signal){
      const model=process.env.HOMEBOT_REMOTE_MODEL||getSettings().chatModel;
      if(!model||/cloud/i.test(model))throw Error('Select a local model.');
      const base='http://127.0.0.1:11434';
      const list=await fetch(base+'/api/tags',{signal,redirect:'error'});
      if(!list.ok)throw Error('Model list unavailable.');
      const models=await list.json() as {models:{name:string;remote_host?:string;remote_model?:string}[]};
      const selected=models.models.find(m=>m.name===model||m.name===model+':latest');
      if(!selected||selected.remote_host||selected.remote_model)throw Error('Local model not found.');
      const result=await fetch(base+'/api/chat',{method:'POST',signal,redirect:'error',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({
          model:selected.name,stream:false,options:{num_predict:1200},
          messages:[{role:'system',content:'You are HomeBot Mobile. You can only answer and draft. No tools, live data or side effects. Never claim to have performed actions.'},...turns]
        })});
      if(!result.ok)throw Error('Local inference failed.');
      const data=await result.json() as {message?:{content?:string}};
      return data.message?.content||'';
    },
    async radio(){
      const s=await getRadioStationStatus();
      if(!s.running)return s.available?'Station stopped':'Station unavailable';
      return [s.stationName,s.nowPlaying?s.nowPlaying.title+' — '+s.nowPlaying.artist:'No track reported',
        s.listenerCount+' listeners',s.trackCount+' tracks'].join('\n');
    },
    async projects(){
      const {snapshot}=await runDashboardRefresh();
      if(!snapshot)throw Error('Dashboard unavailable');
      return ['Updated '+snapshot.refreshedAt,...snapshot.cards.slice(0,25).map(c=>[
        c.name+' • '+c.status,c.nextStep,c.blocker&&'Blocked: '+c.blocker,
        c.repo&&c.repo.fullName+' • '+c.repo.openPulls.length+' open PRs'
      ].filter(Boolean).join('\n'))].join('\n\n');
    },
    done(routine,job){
      if(!routine.id.startsWith('auto-')||!list().some(r=>r.id===routine.id&&r.target===routine.target))return;
      const rows=read();
      const row=rows.find(r=>r.id===routine.id&&r.name===routine.name&&r.instructions===routine.instructions);
      if(!row||getCurrentTier()!=='pro')return;
      row.lastRun=new Date().toISOString();row.lastResult=job.output;
      row.lastStatus=job.status==='completed'?'success':'error';
      write(rows);
    }
  });
  app.once('before-quit',()=>{revoke();server.close();});
  server.on('error',()=>{revoke();dialog.showErrorBox('HomeBot Mobile','Could not start the private bridge. Check local port 47821.');});
  server.listen(47821,'127.0.0.1');
}
