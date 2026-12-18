import React,{useEffect,useState,useRef} from 'react';
import {AppState,Alert,ScrollView,StatusBar,View,Text,TextInput,TouchableOpacity,StyleSheet} from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Notifications from 'expo-notifications';

import {CameraView,useCameraPermissions} from 'expo-camera';
import {startActivityAsync} from 'expo-intent-launcher';
import {watch,enabled,slot,valid,alertFor} from './background';
Notifications.setNotificationHandler({handleNotification:async()=>({
  shouldShowBanner:true,shouldShowList:true,shouldPlaySound:false,shouldSetBadge:false
})});
async function post(session,action,body={}){
  if(!valid(session.url))throw Error('Use the exact HTTPS address displayed by HomeBot.');
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),10000);
  try{
  const res=await fetch(session.url+'/api/'+action,{
    signal:controller.signal,method:'POST',headers:{'Content-Type':'application/json','X-HomeBot-Client':'android',
      ...(session.token?{Authorization:'Bearer '+session.token}:{})},
    body:JSON.stringify(body),redirect:'error'
  });
  if(!res.ok)throw Error(res.status===401?'Pairing expired or refused. Check the code and Tailscale account.':
    res.status===409?'The request changed or a job is busy. Refresh first.':'Request declined. Check HomeBot on the PC.');
  return await res.json();
  }finally{clearTimeout(timer)}
}
const Button=({children,click,disabled})=><TouchableOpacity accessibilityRole="button" disabled={disabled} onPress={click} style={[s.button,disabled&&{opacity:.4}]}><Text style={s.bt}>{children}</Text></TouchableOpacity>;
const Line=({children})=><Text selectable style={s.line}>{children}</Text>;
export default function App(){
  const [url,U]=useState(''),[code,C]=useState(''),[session,S]=useState(null),[state,D]=useState(null);
  const [msg,M]=useState(''),[error,E]=useState(''),[busy,B]=useState(false),[alerts,A]=useState(false);
  const [scanning,scan]=useState(false),[permission,askCamera]=useCameraPermissions();
  const [tab,setTab]=useState('Chat');
  useEffect(()=>{enabled().then(A).catch(()=>{})},[]);
  async function dictate(){
    const result=await startActivityAsync('android.speech.action.RECOGNIZE_SPEECH',{extra:{'android.speech.extra.LANGUAGE_MODEL':'free_form','android.speech.extra.PREFER_OFFLINE':true}});
    const phrase=result.extra?.['android.speech.extra.RESULTS']?.[0];
    if(typeof phrase==='string')M(phrase.slice(0,3000));
    else E('Use the keyboard microphone if speech recognition is unavailable.');
  }
  const last=useRef(''),epoch=useRef(0),seq=useRef(0);
  async function refresh(current){
    const generation=epoch.current,n=++seq.current;
    try{
      const data=await post(current,'state');
      if(generation!==epoch.current||n!==seq.current)return;
      E('');D(data);
      const job=data.job;
      if(job&&job.status!=='running'&&last.current!==job.id){
        last.current=job.id;
        if(alerts)await alertFor(job).catch(()=>E('Check notification settings.'));
      }
    }catch(e){if(generation===epoch.current&&n===seq.current){E(e.message+' Retrying automatically.');D(null)}}
  }
  useEffect(()=>{SecureStore.getItemAsync(slot).then(v=>{if(v&&!epoch.current){const saved=JSON.parse(v);if(valid(saved.url)&&saved.expires>Date.now())S(saved)}}).catch(()=>E('Pair again to continue.'))},[]);
  useEffect(()=>{
    if(!session)return;
    refresh(session);
    const listener=AppState.addEventListener('change',v=>{if(v==='active')refresh(session)});
    const timer=setInterval(()=>{
      if(Date.now()>=session.expires){epoch.current++;S(null);D(null);M('');E('Session expired. Pair again.');return}
      if(AppState.currentState==='active')refresh(session)
    },12000);
    return ()=>{listener.remove();clearInterval(timer)};
  },[session,alerts]);
  async function act(fn){
    if(busy)return;
    B(true);E('');
    try{await fn()}catch(e){E(e.message)}finally{B(false)}
  }
  const command=(action,args={})=>act(async()=>{await post(session,action,args);await refresh(session)});
  const pair=()=>act(async()=>{
    epoch.current++;
    const endpoint=url.trim().toLowerCase().replace(/\/$/,'');
    const pair=await post({url:endpoint},'pair',{code:code.trim()});
    const next={url:endpoint,token:pair.token,expires:pair.expires};
    await SecureStore.setItemAsync(slot,JSON.stringify(next));C('');S(next);
  });
  const forget=()=>act(async()=>{
    epoch.current++;S(null);D(null);M('');A(false);last.current='';
    await SecureStore.deleteItemAsync(slot);await watch(false).catch(()=>{});
    try{await post(session,'logout')}catch{E('Local session removed. Revoke on the PC too.')}
  });
  const notify=()=>act(async()=>{
    if(alerts){await watch(false);A(false);return}
    await Notifications.setNotificationChannelAsync('default',{name:'Jobs',importance:Notifications.AndroidImportance.DEFAULT});
    if(!(await Notifications.requestPermissionsAsync()).granted)throw Error('Enable notifications in Android settings.');await watch(true);A(true);
  });
  const pending=state?.pending,job=state?.job;
  return <ScrollView style={s.page} contentContainerStyle={{padding:20,paddingTop:54,paddingBottom:60}} keyboardShouldPersistTaps="handled">
    <StatusBar barStyle="light-content"/>
    <Text style={s.kicker}>HOMEBOT    /    MOBILE</Text>
    <Text style={s.title}>{session?(state?'Connected':'Checking PC'):'Pair your PC'}</Text>
    {error?<Line>{error}</Line>:null}
    {!session?<View>
      <Line>Start HomeBot Mobile on your PC. Use the same private Tailscale account on both devices.</Line>
      <Button click={()=>act(async()=>{if(scanning)return scan(false);if(permission?.granted||(await askCamera()).granted)scan(true);else E('Enter the address manually or allow the camera.')})}>{scanning?'Close camera':'Scan PC address'}</Button>
      {scanning&&<CameraView style={{height:235}} barcodeScannerSettings={{barcodeTypes:['qr']}} onBarcodeScanned={({data})=>{scan(false);if(valid(data)){U(data);E('Check the address matches your PC before pairing.')}else E('Unrecognised PC address.')}}/>}
      <TextInput autoCapitalize="none" autoCorrect={false} value={url} onChangeText={U} style={s.input} placeholder="https://pc.example.ts.net:8443" placeholderTextColor="#9bb6c4"/>
      <TextInput keyboardType="number-pad" secureTextEntry value={code} onChangeText={C} style={s.input} maxLength={10} placeholder="One-time code" placeholderTextColor="#9bb6c4"/>
      <Button click={pair} disabled={busy||code.length!==10}>Pair device</Button>
    </View>:<View>
      <Line>{session.url}</Line>
      {state&&<>
        <View style={{flexDirection:'row',gap:6}}>{['Chat','Routines','Status'].map(t=><TouchableOpacity key={t} style={[s.button,{flex:1,paddingHorizontal:2,backgroundColor:tab===t?'#81ecd2':'#b3c8d6'}]} onPress={()=>setTab(t)}><Text style={s.bt}>{t}</Text></TouchableOpacity>)}</View>
        {tab==='Chat'&&<View style={s.card}><Text style={s.h}>Local chat</Text>
          <Line>Try “daily plan”, “radio review”, “project status” or “radio status”. Voice uses Android speech services. Review before sending.</Line>
          <Button disabled={busy} click={()=>act(dictate)}>Dictate</Button><Line>Type or edit your request.</Line>
          <TextInput value={msg} onChangeText={M} style={s.input} multiline maxLength={3000} placeholder="Ask about a project or paste code…" placeholderTextColor="#9bb6c4"/>
          <Button disabled={busy||!msg.trim()||job?.status==='running'} click={()=>act(async()=>{
            const input=msg.trim().toLowerCase().replace(/[.!?]+$/,'');
            const r=state.routines.find(x=>x.name.replace(/^\[Remote\] /,'').toLowerCase()===input.replace(/^run /,''));
            if(r){await post(session,'prepare',{id:r.id});setTab('Routines')}
            else if(input==='radio status'||input==='project status'){setTab('Status');if(input==='project status')await post(session,'projects')}
            else await post(session,'chat',{text:msg});
            M('');await refresh(session)})}>Ask HomeBot</Button>
        </View>}
        {job&&<View style={s.card}><Text style={s.h}>{job.name} · {job.status}</Text>
          <Line>{job.output||'Working…'}</Line>
          {job.status==='running'&&<Button disabled={busy} click={()=>command('stop',{id:job.id})}>Stop this job</Button>}
        </View>}
        {(pending||tab==='Routines')&&<View style={s.card}><Text style={s.h}>Manual routines</Text>
          <Line>Check the details before approving. Linked workflows can affect other systems.</Line>
          {state.routines.map(r=><Button key={r.id} disabled={busy||pending!=null||job?.status==='running'} click={()=>command('prepare',{id:r.id})}>Review · {r.name}</Button>)}
          {!state.routines.length&&<Line>No eligible routines</Line>}
          {pending&&<View><Line>{pending.name} — {pending.instructions}</Line>
            <Button disabled={busy} click={()=>command('approve',{id:pending.id})}>Approve one run</Button>
            <Button disabled={busy} click={()=>command('reject',{id:pending.id})}>Reject</Button></View>}
        </View>}
        {tab==='Status'&&<View style={s.card}><Text style={s.h}>Nuvu Radio</Text><Line>{state.radio}</Line>
          <Text style={s.h}>Projects</Text><Line>{state.projects}</Line>
          <Button disabled={busy} click={()=>Alert.alert('Refresh project sources?','Use the connected sources configured on your PC.',[{text:'Cancel'},{text:'Refresh',onPress:()=>command('projects')}])}>Refresh project status</Button>
          <Line>{state.plan||'Desktop account'} · Manage your licence in PC settings.</Line>
        </View>}
        <Button click={notify} disabled={busy}>{alerts?'Disable':'Enable'} job alerts</Button>
        {alerts&&<Line>Android schedules background checks. Alerts can be delayed and only cover the latest job.</Line>}
      </>}
      <Button click={()=>refresh(session)}>Reconnect</Button>
      <Button disabled={busy} click={forget}>Disconnect and forget</Button>
    </View>}
  </ScrollView>;
}
const s=StyleSheet.create({
  page:{backgroundColor:'#0a1928'},card:{padding:16,borderRadius:20,backgroundColor:'#142c40',marginVertical:9},
  kicker:{fontSize:13,letterSpacing:2,color:'#81ecd2',fontWeight:'700'},title:{fontSize:32,color:'white',fontWeight:'800',marginVertical:12},
  h:{fontSize:20,color:'white',fontWeight:'700',marginTop:6},line:{fontSize:15,color:'#d3e5ee',marginVertical:8,lineHeight:23},
  input:{fontSize:16,backgroundColor:'#071625',color:'white',padding:15,marginVertical:8,borderWidth:1,borderColor:'#375568',borderRadius:14},
  button:{backgroundColor:'#81ecd2',padding:14,borderRadius:14,marginVertical:6},bt:{color:'#0a2337',fontWeight:'700',textAlign:'center',fontSize:16}
});
