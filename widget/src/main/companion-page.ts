export const companionPage = String.raw`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0c1b2d"><title>HomeBot Mobile</title>
<style>
*{box-sizing:border-box}body{background:#0c1b2d;color:#ecf4fa;margin:0 auto;padding:20px 16px 80px;max-width:660px;font:16px/1.5 system-ui}
header,nav{display:flex;align-items:center;justify-content:space-between;gap:5px}header{color:#87ebd0;font-weight:700;letter-spacing:2px;font-size:13px}
h1{margin:22px 0 8px;font-size:30px}h2{font-size:20px;margin:4px 0}p,small{color:#bad0df}
article{margin:14px 0;background:#162f45;padding:16px;border-radius:18px}
textarea,input,button{font:inherit;border:0;border-radius:12px;padding:13px;width:100%;margin:5px 0}
textarea,input{background:#091829;color:white;border:1px solid #496479}button{font-weight:650;background:#86e9cf;color:#0c2838;cursor:pointer}
button:disabled{opacity:.52}nav button,.alt{background:#223f59;color:white}nav button{padding:11px 4px;font-size:14px}nav button[aria-pressed=true]{color:#86e9cf;box-shadow:inset 0 -3px #86e9cf}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}#error{color:#ffca83}#status{letter-spacing:0}
[hidden]{display:none!important}#feed{max-height:42vh;overflow:auto}
</style>
<header>HOMEBOT / MOBILE <span id="status">Pairing</span></header>
<p id="error" role="status"></p>
<section id="connect"><h1>Pair with this PC</h1><p>Enter the one-time code from HomeBot. Codes expire after five minutes or five failed attempts.</p>
<form id="pair"><label>10-digit code<input id="pin" inputmode="numeric" type="password" maxlength="10" pattern="[0-9]{10}" required autocomplete="off"></label><button>Pair phone</button></form></section>
<div id="desk" hidden>
<nav><button data-tab="Chat">Chat</button><button data-tab="Routines">Routines</button><button data-tab="Projects">Projects</button><button data-tab="Radio">Radio</button></nav>
<section id="Chat"><h1>Local chat</h1><small>Use your keyboard microphone to dictate. Responses come from Ollama on your PC. Start with “code draft” to save a proposal in Documents on the PC.</small>
<div id="feed"></div><form id="ask"><textarea rows="3" id="message" maxlength="3000" required placeholder="Ask HomeBot or paste a coding question"></textarea><button id="send">Ask HomeBot</button></form></section>
<section id="Routines" hidden><h1>Manual routines</h1><p>Review each prompt. Approved n8n workflows can take external actions.</p><div id="routines"></div>
<article id="pending" hidden><h2 id="previewName"></h2><pre id="preview"></pre><small>Approve within 90 seconds.</small><button id="approve">Approve one run</button><button class="alt" id="reject">Reject</button></article></section>
<section id="Projects" hidden><h1>Project dashboard</h1><p>Refresh reads the connected sources on your desktop.</p><button id="refresh">Refresh projects</button><pre id="projectText"></pre></section>
<section id="Radio" hidden><h1>Nuvu Radio</h1><pre id="station"></pre></section>
<article id="job" hidden><h2 id="jobName"></h2><pre id="output"></pre><button id="stop">Stop this job</button></article>
<p><small>Keep this page open for status updates. Closing HomeBot on the PC ends access.</small></p><button class="alt" id="logout">Disconnect phone</button>
</div>
<script>
const el=id=>document.getElementById(id);
let state={},busy=false,paired=false,version=0,last='';
function switchTo(id){
  for(const b of document.querySelectorAll('[data-tab]')){
    el(b.dataset.tab).hidden=b.dataset.tab!==id;b.setAttribute('aria-pressed',String(b.dataset.tab===id));
  }
}
for(const button of document.querySelectorAll('[data-tab]'))button.onclick=()=>switchTo(button.dataset.tab);
switchTo('Chat');
async function call(action,body={}){
  const r=await fetch('/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
  if(r.status===401){paired=false;el('desk').hidden=true;el('connect').hidden=false;throw Error('No session. Check your code or restart Mobile on the PC.');}
  if(!r.ok)throw Error(r.status===409?'Request expired or job busy. Refresh and retry.':r.status===429?'Wait 30 seconds between refreshes.':'Request declined. Check the desktop connection.');
  return r.json();
}
function render(data){
  state=data;paired=true;el('desk').hidden=false;el('connect').hidden=true;el('status').textContent='Connected';
  el('station').textContent=data.radio;el('projectText').textContent=data.projects;
  const j=data.job,p=data.pending,active=j?.status==='running';
  el('send').disabled=!!active||!!p;
  el('job').hidden=!j;el('stop').hidden=!active;
  if(j){
    el('jobName').textContent=j.name+' · '+j.status;
    el('output').textContent=j.output||'Working…';
    if(!active&&last!==j.id){last=j.id;document.title='HomeBot · '+j.status;if(navigator.vibrate)navigator.vibrate(80);}
  }
  el('pending').hidden=!p;
  if(p){el('previewName').textContent=p.name;el('preview').textContent=p.instructions;}
  el('routines').replaceChildren();
  if(!data.routines.length)el('routines').textContent='No eligible routines on the PC.';
  for(const row of data.routines){const b=document.createElement('button');b.textContent='Review · '+row.name;b.disabled=!!p||!!active;b.onclick=()=>act('prepare',{id:row.id});el('routines').append(b);}
}
function problem(e){el('status').textContent='Check connection';el('error').textContent=e.message;}
async function sync(){
  const n=++version;
  try{const data=await call('state');if(n===version)render(data);}catch(e){if(n===version)problem(e);}
}
async function act(action,body){
  if(busy)return;busy=true;version++;el('error').textContent='';
  try{
    await call(action,body);
    if(action==='logout'){location.reload();return;}
    if(action==='chat'){
      const item=document.createElement('pre');
      item.textContent=(state.job?.output?'HomeBot · '+state.job.output+'\\n\\n':'')+'You · '+body.text;
      el('feed').append(item);el('feed').scrollTop=el('feed').scrollHeight;el('message').value='';
    }
    if(action==='pair')el('pin').value='';
    await sync();
  }catch(e){problem(e)}finally{busy=false;}
}
el('pair').onsubmit=e=>{e.preventDefault();act('pair',{code:el('pin').value});};
el('ask').onsubmit=e=>{e.preventDefault();act('chat',{text:el('message').value});};
for(const key of ['approve','reject'])el(key).onclick=()=>act(key,{id:state.pending?.id});
el('refresh').onclick=()=>act('projects');el('stop').onclick=()=>act('stop',{id:state.job?.id});
el('logout').onclick=()=>act('logout');
setInterval(()=>{if(paired&&!busy&&!document.hidden)sync();},4000);
call('state').then(render).catch(()=>{el('status').textContent='Pairing';});
</script></html>`;
