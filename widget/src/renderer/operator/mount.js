import { packs, evaluate, diagnosis } from './desk.js';

export function mountDesk(host, runs = [], chat) {
  const node = (tag, text = '', cls = '') => {
    const el = document.createElement(tag);
    el.textContent = text;
    if (cls) el.className = cls;
    return el;
  };
  const btn = (text, fn, cls = '') => {
    const el = node('button', text, cls);
    el.type = 'button';
    el.onclick = fn;
    return el;
  };
  const input = (field, label, parent) => {
    const wrap = node('label', label);
    wrap.append(field);
    parent.append(wrap);
    return field;
  };
  const box = node('section', '', 'hbdesk');
  host.replaceChildren(box);
  const key = 'homebot.operator.v1';
  const info = node('p', '', 'hb-notice');
  info.setAttribute('role', 'status');
  let history = [];
  let remember = false;
  try {
    const saved = localStorage.getItem(key);
    if (saved) {
      const data = JSON.parse(saved);
      if (!Array.isArray(data) || !data.every(valid)) throw Error();
      history = data.slice(0, 50);
      remember = true;
    }
  } catch { info.textContent = 'Local history unavailable. Using temporary storage.'; }
  function valid(item) {
    return item && typeof item.id === 'string' && typeof item.role === 'string' &&
      typeof item.text === 'string' && typeof item.date === 'string' &&
      item.text.length <= 55000 && item.role.length <= 80 &&
      ['Pending','Reviewed','Needs changes'].includes(item.state);
  }
  function persist() {
    try {
      if (remember) localStorage.setItem(key, JSON.stringify(history));
    } catch { info.textContent = 'Could not save. Export your review before closing.'; }
  }
  const title = node('div', '', 'hb-top');
  title.append(node('strong', 'HomeBot  /  Operator desk'), node('span','LOCAL RULES'));
  const metrics = node('div','','hb-metrics');
  const layout = node('div','','hb-layout');
  const pane = node('div','','hb-card');
  const review = node('div','','hb-card');
  const select = input(node('select'), 'Workflow library', pane);
  packs.forEach(([id,name]) => select.add(new Option(name,id)));
  const role = input(node('input'), 'Assistant name', pane);
  role.maxLength = 80;
  const guide = node('p','','hb-hint');
  pane.append(guide);
  const raw = input(node('textarea'), 'Rows to process', pane);
  raw.maxLength = 12000;
  raw.rows = 6;
  let sample = true;
  raw.oninput = () => { sample = false; };
  const run = btn('Preview sample', preview, 'hb-primary');
  raw.addEventListener('input', () => { run.textContent = 'Prepare draft'; });
  const fill = () => {
    const p = packs[select.selectedIndex];
    role.value = p[2];
    guide.textContent = p[3];
    raw.value = p[4];
    sample = true;
    run.textContent = 'Preview sample';
  };
  select.onchange = fill;
  fill();
  const actions = node('div','','hb-actions');
  actions.append(run, btn('Reset sample',fill));
  pane.append(actions);
  function download(record,name) {
    const link=node('a');
    link.href=URL.createObjectURL(new Blob([JSON.stringify(record,null,2)],{type:'application/json'}));
    link.download=name;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),5000);
  }
  const library=node('details');
  library.append(node('summary','Assistant presets'),node('p','Share the assistant name and workflow only. Inputs and draft history stay here. Presets cannot include code or commands.'));
  library.append(btn('Export preset',()=>{
    if (!role.value.trim()) { info.textContent='Enter an assistant name.'; return; }
    download({format:'operator-1',workflow:select.value,name:role.value.trim()},'HomeBot-preset.json');
  }));
  const preset=node('input');
  preset.type='file';preset.accept='.json';
  preset.onchange=async()=>{
    try {
      const f=preset.files[0];
      if (!f || f.size>2000) throw Error();
      const obj=JSON.parse(await f.text());
      if (obj.format!=='operator-1'||!packs.some(x=>x[0]===obj.workflow)||
        typeof obj.name!=='string'||!obj.name.trim()||obj.name.length>80) throw Error();
      if (!window.confirm('Load this preset and replace the input with example rows?')) return;
      select.value=obj.workflow; fill(); role.value=obj.name;
      info.textContent='Preset loaded with fictional rows. Review the assistant name before using chat.';
    } catch { info.textContent='Invalid preset. Use an exported HomeBot preset file.'; }
    finally { preset.value=''; }
  };
  input(preset,'Load preset',library);
  pane.append(library);
  const task = node('details');
  task.append(node('summary','Build a reusable chat automation'));
  const prompt = input(node('textarea'), 'Editable prompt • use fictional inputs only', task);
  prompt.rows = 5;
  task.append(btn('Generate prompt', () => {
    prompt.value = 'Build a manual automation named "' + role.value.trim() +
      '" with create_automation. Set deploy_to_n8n false and run_now false. Do not schedule or publish. Instructions: ' +
      packs[select.selectedIndex][1] + '. Ask for input in this format: ' + guide.textContent +
      '. If none is available, say what is missing. Return a draft for review. Do not call external tools or send anything.';
  }));
  if (chat) task.append(btn('Send prompt to chat', () => {
    if (prompt.value.trim() && window.confirm('Send now to HomeBot chat? This can create an automation and use your configured AI provider. Temporary drafts will close when you leave.')) chat(prompt.value);
  }));
  else task.append(btn('Select to copy', () => { prompt.focus(); prompt.select(); }));
  task.append(node('p','Chat uses the selected provider and Automation Center permissions. The local preview does not.','hb-hint'));
  pane.append(task);
  const list = node('div','','hb-list');
  const queue = node('select');
  const result = node('pre','Preview a sample to inspect its draft here.');
  const buttons = node('div','','hb-actions');
  review.append(node('h3','Review inbox'),queue,result,buttons);
  queue.setAttribute('aria-label','Choose draft');
  queue.onchange = () => paint(queue.value);
  function preview() {
    try {
      const name = role.value.trim();
      if (!name) throw Error('Enter an assistant name.');
      const text = evaluate(select.value,raw.value);
      if (history.length >= 50) throw Error('Remove a reviewed item before adding another.');
      const item = {id:crypto.randomUUID(),role:name,text,state:'Pending',date:new Date().toISOString(),sample};
      history.unshift(item);
      info.textContent = 'Draft prepared locally. Nothing sent, scheduled or published.';
      persist();
      paint(item.id);
    } catch (err) { info.textContent = err.message; }
  }
  const evidence=node('details');
  evidence.append(node('summary','Pilot results'),node('p','For a reviewed draft with your own inputs, record minutes spent and attributable NZD actually received. Exclude sample data, outstanding quotes and duplicate payments.'));
  const measures=['Usual minutes','Actual minutes including review','NZD received'].map((label,i)=>{
    const field=input(node('input'),label,evidence);
    field.type='number'; field.min='0';field.max=i===2?'99999999':'10080';field.step=i===2?'0.01':'1';
    return field;
  });
  const report=node('p');
  evidence.append(btn('Record result',()=>{
    const current=history.find(x=>x.id===queue.value);
    if (!current||current.sample||current.imported||current.state!=='Reviewed') {
      info.textContent='Select a reviewed, locally prepared draft using your own rows.';return;
    }
    if (!measures.every(el=>el.value!==''&&el.checkValidity())) {
      info.textContent='Enter all three non-negative amounts. Use zero if no money was received.';return;
    }
    current.measures=measures.map(el=>Number(el.value));
    info.textContent='Self-reported pilot result recorded for this draft.';
    persist();paint(current.id);
  }),report);
  review.append(evidence);
  function paint(id) {
    const current = history.find(x => x.id === id) || history[0];
    const actual=history.filter(i=>i.state==='Reviewed'&&!i.sample&&!i.imported&&Array.isArray(i.measures)&&i.measures.length===3&&i.measures.every(Number.isFinite));
    report.textContent=actual.length+' measured • '+actual.reduce((v,i)=>v+i.measures[0]-i.measures[1],0)+' net minutes saved • NZ$'+(actual.reduce((v,i)=>v+Math.round(i.measures[2]*100),0)/100).toFixed(2)+' received (self-reported)';
    measures.forEach((el,i)=>{el.value=String(current?.measures?.[i]??'');});
    metrics.replaceChildren();
    for (const [label,value] of [['Workflows',packs.length],['Awaiting review',history.filter(i=>i.state==='Pending').length],['Reviewed',history.filter(i=>i.state==='Reviewed').length],['Run errors',runs.filter(i=>i.lastStatus==='error').length]]) {
      const cell = node('div');
      cell.append(node('b',String(value)),node('span',label));
      metrics.append(cell);
    }
    queue.replaceChildren(...history.map(x => new Option((x.sample?'Sample · ':'') + x.role + ' · ' + x.state + ' · ' + new Date(x.date).toLocaleString(),x.id)));
    queue.hidden = !current;
    buttons.replaceChildren();
    result.textContent = current ? current.text : 'Preview a sample to inspect its draft here.';
    if (!current) return;
    queue.value = current.id;
    for (const state of ['Reviewed','Needs changes']) {
      buttons.append(btn(state, () => {
        current.state = state;
        info.textContent = 'Review recorded locally. No external action taken.';
        persist(); paint(current.id);
      },state==='Reviewed'?'hb-primary':''));
    }
    buttons.append(btn('Export review', () => {
      const {id,role,text,date,state,sample}=current;
      download({id,role,text,date,state,sample},'HomeBot-review.json');
    }),btn('Remove', () => {
      if (!window.confirm('Remove this local draft?')) return;
      history = history.filter(i=>i!==current);
      persist(); paint();
    }));
  }
  const file = node('input');
  file.type='file'; file.accept='.json';
  file.onchange=async () => {
    try {
      const selected=file.files[0];
      if (!selected || selected.size>250000) throw Error();
      const item=JSON.parse(await selected.text());
      if (!valid(item)) throw Error();
      const old=history.find(i=>i.id===item.id);
      if (old && (old.text!==item.text || old.role!==item.role)) throw Error();
      if (!old && history.length>=50) throw Error();
      if (!old) history.unshift({imported:true,id:item.id,role:item.role,text:item.text,date:item.date,state:'Pending',sample:!!item.sample});
      info.textContent='Imported review says “'+item.state+'”. Verify the sender and review it yourself. No decision applied.';
      persist(); paint(item.id);
    } catch { info.textContent='Cannot import this review. Check its format, matching text and inbox capacity.'; }
    file.value='';
  };
  const transfer=node('details');
  transfer.append(node('summary','Phone review & storage'),node('p','Open this page on your phone and import a review JSON file. Export your decision and bring it back. Files are plain text. Share privately. Imported decisions are advisory only.'));
  input(file,'Import review',transfer);
  const keep=node('input');
  keep.type='checkbox';keep.checked=remember;
  keep.onchange=()=>{
    remember=keep.checked;
    if (remember) persist();
    else {
      try { localStorage.removeItem(key); }
      catch { info.textContent='Unable to clear saved history on this device.'; }
    }
  };
  input(keep,'Remember up to 50 drafts on this device in plain text ',transfer);
  review.append(transfer);
  const diag=node('details');
  diag.append(node('summary','Automation diagnostics ('+runs.length+')'));
  function refresh() {
    list.replaceChildren();
    diag.firstChild.textContent = 'Automation diagnostics (' + runs.length + ')';
    for (const r of runs) list.append(node('p',diagnosis(r.name,r.lastStatus,r.lastResult)));
    if (!runs.length) list.append(node('p','No saved runs connected. Use Run diagnostics with sample rows or open HomeBot and refresh Automation Center.'));
  }
  refresh();
  const update = event => {
    if (!Array.isArray(event.detail)) return;
    runs = event.detail;
    refresh();
    paint(queue.value);
  };
  host.addEventListener('operator-refresh', update);
  diag.append(list);
  layout.append(pane,review);
  box.append(title,node('h2','Prepare work. Review every draft.'),node('p','Six local workflows • No model calls or external actions during preview. Switching workflows replaces input.','hb-hint'),metrics,info,layout,diag);
  paint();
  return () => { host.removeEventListener('operator-refresh', update); box.remove(); };
}
