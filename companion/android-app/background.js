import * as Tasks from 'expo-task-manager';
import * as Background from 'expo-background-task';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
export const key='hb.mobile.check';
export const slot='hb.remote.session.v1';
const task='homebot-completion';
export const valid=url=>typeof url==='string'&&/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:8443$/.test(url);
export async function alertFor(job){
  if(!job||!['completed','stopped','failed'].includes(job.status)||await SecureStore.getItemAsync(key)===job.id)return;
  await Notifications.scheduleNotificationAsync({content:{title:'HomeBot Mobile',body:'Job '+job.status+'. Open the app for details.'},trigger:null});
  await SecureStore.setItemAsync(key,job.id);
}
Tasks.defineTask(task,async()=>{
 try{
  const session=JSON.parse(await SecureStore.getItemAsync(slot)||'null');
  if(session&&session.expires>Date.now()&&valid(session.url)){
   const res=await fetch(session.url+'/api/state',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-HomeBot-Client':'android',Authorization:'Bearer '+session.token},body:'{}'});
   if(res.ok)await alertFor((await res.json()).job);
  }
  return Background.BackgroundTaskResult.Success;
 }catch{return Background.BackgroundTaskResult.Failed}
});
export const enabled=()=>Tasks.isTaskRegisteredAsync(task);
export async function watch(on){
 if(on)await Background.registerTaskAsync(task,{minimumInterval:15});
 else if(await enabled())await Background.unregisterTaskAsync(task);
}
