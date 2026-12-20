'use strict';
const {spawn,spawnSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const readline=require('node:readline/promises');
const net=require('node:net');
const root=path.resolve(__dirname,'..');
const widget=path.join(root,'widget');
function get(exe,args,dir=root){
  const r=spawnSync(exe,args,{cwd:dir,encoding:'utf8',timeout:15000,windowsHide:true});
  if(r.status!==0)throw Error('Unable to run '+exe+' '+args.join(' ')+'. Check installation and sign-in.');
  return r.stdout.trim();
}
async function main(){
  if(process.platform!=='win32'||+process.versions.node.split('.')[0]<22)throw Error('Use Windows and Node 22 or newer.');
  const ts=path.join(process.env.ProgramFiles,'Tailscale','tailscale.exe');
  if(!fs.existsSync(ts))throw Error('Install Tailscale for Windows and sign in first.');
  const status=JSON.parse(get(ts,['status','--json']));
  const login=status.User?.[status.Self?.UserID]?.LoginName;
  const dns=status.Self?.DNSName?.replace(/\.$/,'').toLowerCase();
  if(!login||!dns||status.BackendState!=='Running'||!/^[-a-z0-9]+\.[-a-z0-9]+\.ts\.net$/.test(dns))
    throw Error('Use a signed-in, user-owned Tailscale PC with MagicDNS.');
  const origin='https://'+dns+':8443';
  const current=get(ts,['serve','status','--json']);
  if(current.includes('8443'))throw Error('Port 8443 is already configured. Existing service left unchanged.');
  await new Promise((resolve,reject)=>{
    const probe=net.createServer();
    probe.once('error',()=>reject(Error('Port 47821 is busy. Quit the previous app.')));
    probe.listen(47821,'127.0.0.1',()=>probe.close(resolve));
  });
  const local=await fetch('http://127.0.0.1:11434/api/tags',{signal:AbortSignal.timeout(5000),redirect:'error'});
  const models=(await local.json()).models.filter(m=>m.name&&!m.remote_host&&!m.remote_model&&!/cloud/i.test(m.name));
  if(!models.length)throw Error('No local model. Start Ollama and install a local chat model.');
  const electron=path.join(widget,'node_modules','electron','dist','electron.exe');
  if(!fs.existsSync(electron)||!fs.existsSync(path.join(widget,'out','main','index.js')))throw Error('Build the companion branch first with Build.cmd.');
  console.log('Close other HomeBot windows. Private address:',origin,'\nTailscale account:',login);
  console.log('This starts a temporary Tailscale Serve proxy. No Funnel. Quit HomeBot to disconnect.\nChoose your local model or press Enter to cancel.');
  models.forEach((m,i)=>console.log(i+1,m.name));
  try{
    console.log('Scan this PC address in HomeBot Mobile or type the HTTPS address above.');
    require('./qr/node_modules/qrcode-terminal').generate(origin,{small:true});
  }catch{console.log('QR unavailable. Enter the address by hand.');}
  const ui=readline.createInterface({input:process.stdin,output:process.stdout});
  const index=Number(await ui.question('Model number: '))-1;
  if(!models[index]){ui.close();return;}
  const allow=await ui.question('Enable [Mobile n8n] local workflow triggers for this session? These may take external actions. Type YES or press Enter to leave off: ');
  ui.close();
  const env={...process.env,HOMEBOT_MOBILE_WORKFLOWS:allow.trim()==='YES'?'1':'0',HOMEBOT_REMOTE_MODEL:models[index].name,HOMEBOT_REMOTE_LOGIN:login,HOMEBOT_REMOTE_ORIGIN:origin};
  delete env.ELECTRON_RUN_AS_NODE;
  const homebot=spawn(electron,['.'],{cwd:widget,env,stdio:'inherit'});
  let proxy;
  homebot.once('exit',()=>{if(proxy&&!proxy.killed)proxy.kill();});
  for(let tries=0;tries<90&&homebot.exitCode===null;tries++){
    await new Promise(resolve=>setTimeout(resolve,500));
    try{
      const result=await fetch('http://127.0.0.1:47821/',{redirect:'error',signal:AbortSignal.timeout(1200)});
      if(result.status!==403)continue;
      console.log('Open this URL on your paired Tailscale phone:',origin);
      proxy=spawn(ts,['serve','--https=8443','http://127.0.0.1:47821'],{stdio:'inherit'});
      proxy.once('exit',()=>console.log('Proxy stopped. Quit HomeBot before starting a new session.'));
      return;
    }catch{/* HomeBot is still starting. */}
  }
  throw Error('Remote did not start. Close all instances of HomeBot, including the system tray, then retry.');
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
