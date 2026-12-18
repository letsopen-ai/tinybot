const $ = s => document.querySelector(s);
const dialog = $('dialog');
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const themes = {'Mint Deep':'#17A673','Apricot':'#F6A35D','Citron':'#C0D956','Honey':'#E8BE47'};
const groups = ['Screen','Folders','Commands','Local agent CLI'];
const symbols = ['screen','folder','commands','cli'];
const machines = [
  {name:'MacBook Pro',id:'mbp',os:'macOS',online:true,tools:[true,true,false,true],bots:null,notes:[
    {author:0,example:true,text:'Safari is signed in to the airline account.'},
    {author:1,example:true,text:'The Projects folder holds the latest drafts and design assets.'}
  ]},
  {name:'Studio PC',id:'win',os:'Windows',online:false,tools:[false,true,false,false],bots:null,notes:[]},
  {name:'Office PC',id:'office',os:'Windows',online:true,tools:[false,true,false,false],bots:null,notes:[]},
  {name:'Travel Mac',id:'travel',os:'macOS',online:true,tools:[false,true,false,false],bots:null,notes:[]},
  {name:'Home PC',id:'home',os:'Windows',online:true,tools:[false,true,false,false],bots:null,notes:[]},
  {name:'Archive Mac',id:'archive',os:'macOS',online:true,tools:[false,false,false,false],bots:null,notes:[]}
];
const computerIconLimit=4;
const hoursAgo=n=>Date.now()-n*3600000;
function makeSession(title,question,reply,sample=false){
  return {title,history:[{me:true,text:question},reply],draft:'',blocked:false,sample};
}
// Each bot keeps its sessions in last-opened order. The first is the one to resume.
const bots = [
  {name:'Sunny',role:'Travel helper',glyph:'sun',model:'gateway',theme:'Apricot',
    lastUsed:new Map([['mbp',hoursAgo(1)],['win',hoursAgo(6)],['travel',hoursAgo(12)],['office',hoursAgo(24)]]),
    sessions:[
      makeSession('Tokyo flight','Can you find my flight to Tokyo tomorrow?',
        {text:'You’re flying nonstop to Haneda. Check-in is open.',ticket:true},true),
      makeSession('Hotel in Kyoto','How far is my hotel from Kyoto Station?',
        {text:'It’s a ten-minute walk from the central exit. The hotel can hold your bags until check-in at 3 PM.'}),
      makeSession('Passport renewal','Where did I save my passport renewal receipt?',
        {text:'It’s in the Travel folder on your MacBook Pro, under Receipts.'})
    ]},
  {name:'Pip',role:'Project helper',glyph:'cube',model:'chatgpt',theme:'Mint Deep',
    lastUsed:new Map([['office',hoursAgo(2)],['mbp',hoursAgo(3)],['win',hoursAgo(8)]]),
    sessions:[
      makeSession('Project notes','Where did I leave the project notes?',
        {text:'You keep your project notes in the shared work folder. I can look for the latest draft.'},true),
      makeSession('Weekly report','What still needs to go in my weekly report?',
        {text:'You’ve covered the launch and the design review. Add next week’s milestones before you share it.'})
    ]}
].map(b=>({...b,pin:null,auto:true,theme:b.theme??'Mint Deep',expanded:false,cli:false,run:null}));
let current=0, bot=bots[0], detail, timer, pair, detailBack='connections';
// null includes future agents. An explicit list grants access only to its members.
const canUse=(m,id=current)=>m.bots===null||m.bots.includes(id);
const usingComputer=(b,i)=>b.run?.machines.includes(i);
const computerGlyph=m=>m.os==='macOS'?'laptop':'screen';
function computersFor(id){
  const lastUsed=m=>bots[id].lastUsed.get(m.id)??0;
  // Sort a filtered copy so equal times and unused machines keep pairing order.
  return machines.filter(m=>canUse(m,id)).sort((a,b)=>lastUsed(b)-lastUsed(a));
}
// The account shares connection settings. Each bot keeps its own selection.
const cloud={
  gateway:{name:'Cloudflare AI Gateway',short:'AI Gateway',state:'keys',id:'sample-main',model:'google/sample'},
  chatgpt:{name:'ChatGPT (legacy token)',short:'ChatGPT plan',state:'connected'},
  custom:{name:'Custom OpenAI-compatible API',short:'Custom API',state:'stored',model:'sample-model'}
};
const statusText={
  gateway:{off:'Not configured',keys:'Stored provider keys',credits:'Cloudflare credits'},
  chatgpt:{off:'Not connected',connected:'Connected',expired:'Expired · Reconnect needed'},
  custom:{off:'Not configured',settings:'Key missing',stored:'Key stored',unreachable:'Endpoint unreachable',rejected:'Key rejected'}
};
const statusOf=id=>statusText[id][cloud[id].state];
const noneConnected=()=>Object.values(cloud).every(c=>c.state==='off'||c.state==='settings');
function cloudIssue(id){
  const state=cloud[id].state;
  if(state==='off')return {gateway:'Configure Cloudflare AI Gateway',chatgpt:'Connect ChatGPT',custom:'Configure the custom API'}[id];
  if(state==='expired')return 'Your ChatGPT connection expired. Reconnect ChatGPT';
  if(state==='settings')return 'Save a key for the custom API';
  if(state==='unreachable')return 'The custom endpoint is unreachable. Check the endpoint';
  if(state==='rejected')return 'The custom endpoint rejected the key. Replace it';
  return '';
}
function modelLabel(){
  const id=bot.model;
  if(noneConnected())return 'None connected';
  const label=cloudIssue(id)?statusOf(id):cloud[id].model??'legacy token';
  return cloud[id].short+' · '+label;
}
const memories=[
  {owner:null,text:'Home airport is San Francisco (SFO).',source:'I usually fly out of SFO.'},
  {owner:0,text:'Prefer nonstop flights.',source:'Try to find nonstop flights whenever possible.'},
  {owner:1,text:'Use Markdown for project notes.',source:'Please keep project notes in Markdown.'}
];
const button=(action,label,cls='',attrs='')=>`<button type="button" data-action="${action}" class="${cls}" ${attrs}>${label}</button>`;
const round=(action,glyph,label)=>button(action,icon(glyph),'round',`aria-label="${label}" title="${label}"`);
const stamp=(b=bot)=>`<span class="stamp">${icon(b.glyph,29)}</span>`;
function usageMarks(i){
  return bots.filter(b=>usingComputer(b,i)).map(b=>
    `<span>${icon(b.glyph,16)}${b.name} is ${b.run.paused?'paused':'working'}</span>`).join('');
}
const usage=i=>`<span class="usage" data-usage="${i}">${usageMarks(i)}</span>`;
function botStatus(b){
  return b.run?(b.run.paused?'Paused':'Working'):'';
}
const computerLabel=(m,b,state)=>m.name+' for '+b.name+(state?' · In use · '+state:'');
function computerIcons(b,id){
  const allowed=computersFor(id);
  if(!allowed.length)return '<small class="noComputers">No computer access</small>';
  const items=allowed.slice(0,computerIconLimit).map(m=>{
    const i=machines.indexOf(m);
    const state=usingComputer(b,i)?botStatus(b):'';
    const label=computerLabel(m,b,state);
    return button('botDetail:'+id+':'+i,icon(computerGlyph(m),20),'computerIcon',
      `data-use="${state}" aria-label="${label}" title="${label}"`);
  });
  const extra=allowed.length-items.length;
  if(extra){
    const label=`Show all computers for ${b.name} (+${extra} more)`;
    items.push(button('botComputers:'+id,'+'+extra,'computerIcon moreComputers',`aria-label="${label}" title="${label}"`));
  }
  return `<div class="computerIcons" role="group" aria-label="Computers for ${b.name}" style="--use-accent:${themes[b.theme]}">${items.join('')}</div>`;
}
function sessionRows(b,id){
  const visible=b.expanded?b.sessions:b.sessions.slice(0,1);
  const rows=visible.map((session,index)=>{
    const open=current===id&&index===0;
    const title=esc(session.title);
    return button('switch:'+id+(index?':'+index:''),icon('chat',18)+'<span class="grow">'+title+'</span>'+(open?icon('check',17):''),'session',
      `aria-label="Open ${title} with ${b.name}" aria-current="${open}"`);
  }).join('');
  const more=b.sessions.length-1;
  if(!more)return rows;
  const label=b.expanded?'Show fewer':more+' more session'+(more===1?'':'s');
  const name=(b.expanded?'Show fewer':'Show all')+' sessions for '+b.name;
  return rows+button('expand:'+id,icon('down',17)+label,'expandSessions',
    `aria-expanded="${b.expanded}" aria-label="${name}"`);
}
function toggleSessions(id){
  const b=bots[id];
  b.expanded=!b.expanded;
  // Update both copies without rebuilding the sheet, chat or composer.
  document.querySelectorAll(`[data-sessions="${id}"]`).forEach(list=>{
    list.innerHTML=sessionRows(b,id);
  });
  (dialog.open?dialog:$('#deck')).querySelector(`[data-action="expand:${id}"]`).focus();
}
function botCards(){
  return bots.map((b,i)=>{
    return `<section class="botCard${current===i?' selected':''}" aria-label="${b.name}" style="--bot-accent:${themes[b.theme]}">
      <div class="botInfo">${stamp(b)}<div class="grow"><b>${b.name}</b><small>${b.role}</small></div>
        <small data-status="${i}">${botStatus(b)}</small>
      </div>
      <div data-sessions="${i}">${sessionRows(b,i)}</div>
      ${computerIcons(b,i)}
    </section>`;
  }).join('');
}
function sidebar(){
  const scroll=$('#deck')?.scrollTop??0;
  $('aside').innerHTML=`<div class="identity">${mark}<div><div class="word">tiny<b>Bot</b></div><small>Your agent. Your machine.</small></div></div>
    <h2 class="section">Bots and sessions</h2>
    <div id="deck">${botCards()}</div>
    ${button('connections',`<span class="tile">${icon('screen',22)}</span><span class="grow">Computers</span><small>${machines.length} paired</small>${icon('right',17)}`,'allComputers')}`;
  $('#deck').scrollTop=scroll;
}
function shell(){
  document.documentElement.style.setProperty('--accent',themes[bot.theme]);
  sidebar();
  const pin=machines[bot.pin];
  $('header').innerHTML=button('bots',`${stamp()}<span><b>${bot.name} ${icon('down',17)}</b><small>${bot.role}</small></span>`,'bot',`aria-label="Bots and sessions, ${bot.name}"`)+
    button('botComputers',`${icon(pin?'pin':'screen')}<span>${pin?'<small>Pinned for '+bot.name+'</small>'+pin.name:bot.name+' chooses'}</span>${icon('down',15)}`,'pill computers'+(pin?' on':''),`aria-label="Computers for ${bot.name}, ${pin?'pinned for '+bot.name+', '+pin.name:bot.name+' chooses per task'}"`)+
    button('settings',`${icon('settings')}<span>Settings</span>`,'pill gear','aria-label="Settings"');
  $('nav').innerHTML=[['chat','chat','Chat'],['connections','screen','Computers'],['model','model','Model'],['memory','memory','Memory']].map(([k,g,t])=>button(k,icon(g,17)+t,k==='chat'?'active':'')).join('');
  $('#message').placeholder=bot.run?'Task in progress…' :bot.cli?'Delegate to Codex…':`Message ${bot.name}…`;
  $('#message').disabled=!!bot.run;
  $('.send').disabled=!!bot.run;
  $('.send').innerHTML=icon('up',23);
}
function ticket(){
  return `<div class="ticket">
    <div class="scene"></div>
    <div class="route"><div>SFO<small>San Francisco</small></div><span></span><div>HND<small>Tokyo Haneda</small></div></div>
    <div class="flight"><span>Departure<b>Tomorrow, 6:20 PM</b></span><span>Flight<b>TB 104</b></span><span>Cabin<b>Economy</b></span></div></div>`;
}
const machineNames=ids=>new Intl.ListFormat('en').format(ids.map(i=>machines[i].name));
function runCard(r){
  const tool=r.flight?'Safari':r.cli?'Local agent CLI':r.folder?'Folders':'Screen';
  const machineIds=r.machines.map(i=>machines[i].id).join(', ');
  const name=r.paused?'Paused':r.flight?'Checking in':r.cli?'Running Codex':r.folder?'Finding files':'Working';
  const steps=r.flight?['Opening your booking','Selecting window seat 14A','Confirming check-in']:r.cli?
    ['Starting Codex','Working in the project folder','Collecting the result']:r.folder?
    ['Opening the folder','Looking for matches','Reviewing files']:['Opening the app','Reviewing the screen','Finishing up'];
  return `<section class="activity ${r.paused?'paused':''}" aria-label="Task progress">
    ${r.session!==bot.sessions[0]?'<b>Task from '+esc(r.session.title)+'</b>':''}
    ${r.machines.map(i=>`<div class="live"><i></i>${machines[i].name} <span>·</span> ${tool}</div>${usage(i)}`).join('')}
    <div class="title"><h2>${name}</h2><strong>${r.step}/3</strong></div>
    <div class="bars">${[1,2,3].map(n=>`<i class="${n<=r.step?'filled':''}"></i>`).join('')}</div>
    <div class="doing"><span class="tile">${icon(r.flight?'plane':r.cli?'cli':r.folder?'folder':'screen',23)}</span>
      <div><b>${steps[r.step-1]}</b><small>${r.flight?'SFO → HND · Tomorrow, 6:20 PM':(r.cli?'Codex':r.folder?'Shared folders':'Desktop app')+' · '+machineIds}</small></div></div>
    <div class="actions">${button('pause',icon(r.paused?'play':'pause')+(r.paused?'Resume':'Pause'),'pill')}${button('stop',icon('stop')+'Stop','pill')}</div>
  </section>`;
}
function memoryStrip(id){
  const item=memories[id];
  return `<div class="saved">${icon('memory',17)}<span>${item.deleted?'Forgotten': '<b>Remembered:</b> '+esc(item.text)}</span>${button('undo:'+id,item.deleted?'Restore':'Undo')}</div>`;
}
function thread(bottom=true){
  const el=$('#thread'), pos=el.scrollTop;
  const session=bot.sessions[0];
  el.setAttribute('aria-label',session.title+' with '+bot.name);
  el.innerHTML='<div class="today">Today</div>'+session.history.map((msg,i)=>{
    const latest=i===session.history.length-1;
    return `<div class="entry ${msg.me?'mine':''}"><div class="bubble">${esc(msg.text)}</div>
    ${msg.ticket&&latest?ticket():''}${msg.memory!==undefined?memoryStrip(msg.memory):''}</div>`;
  }).join('')+(bot.run?runCard(bot.run):session.blocked&&cloudIssue(bot.model)?
    `<div class="notice blocked" role="alert"><b>Nothing ran</b>
      ${noneConnected()?'No cloud connection is configured. Set one up':cloudIssue(bot.model)} in Settings → Model, then send again.
      ${button('model','Open Model'+icon('right',15),'pill primary')}</div>`:session.sample&&session.history.length===2?
    `<div class="suggest">${button('sample',icon(bot.cli?'cli':current?'folder':'plane',17)+(bot.cli?'Ask Codex to review my project':current?'Find my latest draft':'Check me in')+icon('right',15),'pill primary')}</div>`:'');
  const pin=machines[bot.pin];
  if(pin&&!pin.online&&!bot.run&&!cloudIssue(bot.model))el.innerHTML+=`<div class="notice">${pin.name} is offline. It stays pinned for ${bot.name}.</div>`;
  el.scrollTop=bottom?el.scrollHeight:pos;
}
function render(){shell();thread()}
function flash(text){
  clearTimeout(timer);$('#toast').textContent=text;$('#toast').classList.add('show');
  timer=setTimeout(()=>$('#toast').classList.remove('show'),2800);
}
// Reject recognizable pasted credentials before retaining a draft or message.
const looksSensitive=text=>/\bsk-[\w-]{10,}|\bbearer\s+\S{10,}|(?:api[ _-]?key|token|password|secret)\s*[:=]\s*\S|\beyJ[\w-]+\.[\w-]+\.[\w-]+/i.test(text);
function remember(text){
  if(!bot.auto||/password|token|secret|api.key|\d{4}|sk-|[a-z0-9]{25}/i.test(text))return;
  // A small fixture matcher stands in for v7 model tool calls and Hub filtering.
  const match=text.match(/(?:remember(?: that)?[,:]? |i (?:prefer|like|always) )([^.!?\n]+)/i);
  if(!match)return;
  const fact=(/window seat/i.test(match[0])?'Prefers window seats'+(/evening/i.test(match[0])?' on evening flights':''):match[0].replace(/^remember(?: that)?[,:]? /i,'')).trim();
  if(!fact||fact.length>300||memories.some(x=>!x.deleted&&(x.owner===current||x.owner===null)&&x.text.toLowerCase()===fact.toLowerCase()))return;
  return memories.push({owner:current,text:fact,source:text})-1;
}
const hasCLI=m=>m.tools[3]&&m.tools[1];
// A request naming several computers requires all of them at dispatch.
function chooseForTask(text,cli,folder){
  const words=' '+text.toLowerCase().replace(/[^a-z0-9-]+/g,' ')+' ';
  const mentions=name=>words.includes(' '+name+' ');
  const named=machines.filter(m=>mentions(m.name.toLowerCase())||mentions(m.id));
  const pin=machines[bot.pin];
  const needsPin=/\bpinned (computer|machine|device)\b/i.test(text);
  const unclear=/\b(that|other|which) (computer|machine|device)\b/i.test(text);
  const ask={error:'Which computer should I use? Send the request again with its name.'};
  if(!named.length&&unclear)return ask;
  if(needsPin&&!pin)return ask;
  if(needsPin&&!named.includes(pin))named.push(pin);
  const capable=m=>cli?hasCLI(m):m.tools[folder?1:0];
  function unavailable(m){
    if(!canUse(m))return {error:bot.name+' can’t access '+m.name+'. Nothing ran.'};
    if(!m.online)return {error:m.name+' is offline. Last seen 4 hours ago. Nothing ran or queued. Send the request again when it reconnects.'};
    const tools=cli?'Local agent CLI and a writable folder':folder?'Folders':'Screen';
    return {error:'Enable '+tools+' in the tinyBot desktop app on '+m.name+' first. Nothing ran.'};
  }
  if(named.length){
    const blocked=named.find(m=>!canUse(m)||!m.online||!capable(m));
    return blocked?unavailable(blocked):{targets:named};
  }
  // A platform request must not silently run on a different kind of computer.
  const pc=mentions('pc')||/\b(on windows|windows computer)\b/i.test(text);
  const mac=mentions('mac')||mentions('macbook')||mentions('macos');
  if(pc&&mac)return ask;
  const platform=pc?'Windows':mac?'macOS':null;
  const allowed=machines.filter(m=>canUse(m)&&(!platform||m.os===platform));
  if(!allowed.length&&platform)return {error:bot.name+' has no access to a '+platform+' computer. Nothing ran.'};
  if(!allowed.length)return {error:'No computers are available to '+bot.name+'. Check agent access in Computers.'};
  const equipped=allowed.filter(capable);
  const ready=equipped.filter(m=>m.online);
  if(ready.includes(pin))return {targets:[pin]};
  if(ready.length===1)return {targets:ready};
  // The MacBook's sample notes locate the project drafts there.
  const projectMac=ready.find(m=>m.id==='mbp');
  if(projectMac&&folder&&/draft|project folder/i.test(text))return {targets:[projectMac]};
  if(ready.length>1)return ask;
  const candidates=equipped.length?equipped:allowed;
  return candidates.length>1?ask:unavailable(candidates[0]);
}
function send(text){
  text=text.trim();
  if(!text||bot.run)return;
  const session=bot.sessions[0];
  if(looksSensitive(text)){
    $('#message').value=session.draft='';
    flash('Keep credentials out of this demo.');
    return;
  }
  if(cloudIssue(bot.model)){
    session.blocked=true;
    $('#message').value=session.draft=text;
    thread();
    return;
  }
  session.blocked=false;
  $('#message').value=session.draft='';
  const memory=remember(text);
  session.history.push({me:true,text});
  const reply={memory};
  const cli=bot.cli, flight=!cli&&/flight|check(?: me)?[ -]?in|seat|boarding/i.test(text);
  const folder=!cli&&!flight&&/file|folder|draft|document/i.test(text);
  const plain=!cli&&!flight&&!folder&&(/^(hi|hello|hey|thanks)[!. ]*$/i.test(text)||/^(remember|i prefer|i like|i always)\b/i.test(text));
  const {targets,error}=plain?{}:chooseForTask(text,cli,folder);
  if(plain)reply.text=memory!==undefined?'I’ll keep that in mind.':/^remember\b/i.test(text)?'No new memory saved. Check your memory settings or use a short, non-sensitive preference.':'I’m here. What would you like to do?';
  else if(error)reply.text=error;
  else {
    const ids=targets.map(m=>machines.indexOf(m));
    const names=machineNames(ids);
    reply.text=flight?'I’ll check you in on '+names+' and look for a window seat.':cli?'I’ll send this task to Codex on '+names+'.':folder?'I’ll look in the folders shared on '+names+'.':'I’ll take a look on '+names+'.';
    const pin=machines[bot.pin];
    if(pin&&!targets.includes(pin))reply.text+=' '+pin.name+' stays pinned'+(pin.online?'.':' but is offline.');
    const started=Date.now();
    for(const m of targets)bot.lastUsed.set(m.id,started);
    bot.run={session,machines:ids,step:1,paused:false,flight,cli,folder};
    advance(bot,1500);
  }
  session.history.push(reply);render();
}
// Keep the middle step visible long enough to try both controls.
function advance(b,delay){
  const r=b.run;
  r.due=Date.now()+delay;
  r.timer=setTimeout(()=>{
    if(b.run!==r||r.paused)return;
    if(r.step<3){r.step++;advance(b,r.step===2?40000:6000)}
    else{
      r.session.history.push({text:r.flight?'Checked in for Tokyo. You’re in 14A, a window seat.':r.folder?'I found the latest draft in the project folder.':r.cli?'Codex finished the sample task.':'The desktop preview is complete. No real changes were made.'});
      b.run=null;
    }
    if(bot===b){if(b.run) $('.activity').outerHTML=runCard(r);else render()}
    // A background task may finish while another chat or computer detail is open.
    if(!b.run){
      document.querySelectorAll('[data-usage]').forEach(el=>{
        el.innerHTML=usageMarks(+el.dataset.usage);
      });
      document.querySelectorAll('[data-status]').forEach(el=>{
        el.textContent=botStatus(bots[+el.dataset.status]);
      });
      // Update in place so a focused icon in the open picker keeps focus.
      for(const i of r.machines){
        document.querySelectorAll(`[data-action="botDetail:${bots.indexOf(b)}:${i}"]`).forEach(el=>{
          el.dataset.use='';
          el.title=computerLabel(machines[i],b);
          el.setAttribute('aria-label',el.title);
        });
      }
    }
  },delay);
}
function stopRun(b){
  clearTimeout(b.run.timer);
  b.run.session.history.push({text:'Stopped on '+machineNames(b.run.machines)+'. Any completed steps may still apply.'});
  b.run=null;
}
function control(stop){
  const r=bot.run;
  if(!r)return;
  if(stop)stopRun(bot);
  else if(r.paused){r.paused=false;advance(bot,r.remaining)}
  else{clearTimeout(r.timer);r.paused=true;r.remaining=Math.max(0,r.due-Date.now())}
  render();
}

const sections={memory:'Memory',model:'Model',theme:'Theme'};
const row=(action,glyph,title,sub='',end=icon('right'))=>button(action,`<span class="tile">${icon(glyph,21)}</span><span class="grow"><b>${title}</b>${sub?'<small>'+sub+'</small>':''}</span>${end}`,'row');
const toggle=(action,on,title,sub)=>button(action,`<span class="grow"><b>${title}</b><small>${sub}</small></span><span class="switch"></span>`,'row',`role="switch" aria-checked="${on}"`);
const primary=(action,title)=>button(action,title,'pill primary wide');
const tick=on=>on?'<span class="tick">'+icon('check',17)+'</span>':'<span class="empty"></span>';
function memoryPanel(){
  const list=memories.map((x,i)=>({...x,i})).filter(x=>x.owner===null||x.owner===current).reverse();
  return toggle('auto',bot.auto,'Automatic memory','Save useful details for '+bot.name+'.')+
    '<h3>Saved memories</h3>'+list.map(x=>`<div class="item ${x.deleted?'deleted':''}">
     <small>${x.owner===null?'All bots':bot.name}${x.deleted?' · Removed':''}</small>
     <b>${esc(x.text)}</b><div class="links">
     ${x.deleted?'':button('source:'+x.i,'Source')+button('edit:'+x.i,'Edit')}
     ${button('undo:'+x.i,x.deleted?'Restore':'Delete')}</div></div>`).join('')+
    '<p>Deleted memories can be restored for 30 days. Turning memory off stops new automatic saves.</p>';
}
const demoNote=`<small class="demoNote">${icon('lock',15)}Demo only · no real credentials</small>`;
function cloudRow(id){
  const selected=bot.model===id, c=cloud[id];
  const sub=cloudIssue(id)?'':c.model??c.short;
  return `<div class="row cloudRow">
    ${button('selectModel:'+id,tick(selected),'pick',`aria-pressed="${selected}" aria-label="Use ${c.name} for ${bot.name}"`)}
    ${button('cloud:'+id,`<span class="grow"><b>${c.name}</b><small>${statusOf(id)}${sub?' · '+sub:''}</small></span>${icon('right')}`,'inspect')}
  </div>`;
}
function modelPanel(){
  const available=machines.filter(m=>canUse(m)&&m.online&&hasCLI(m));
  const panel=`<div class="modelHead"><h3>Cloud connection</h3><span class="badge on">${bot.name}</span></div>
    ${demoNote}
    ${noneConnected()?'<div class="notice">None connected. Configure a cloud connection to start a task.</div>':''}
    ${Object.keys(cloud).map(cloudRow).join('')}
    <h3>Use a subscription</h3><p>The local agent CLI runs on your computer with its own sign-in and quota. ${bot.name} still needs a cloud connection for chat and dispatch.</p>`;
  if(!available.length)return panel+row('connections','screen','No available CLI','Codex needs an allowed, online computer with local CLI access and a writable folder.');
  return panel+toggle('cli',bot.cli,'Delegate to Codex','Available on '+available.map(m=>m.name).join(', ')+'. '+bot.name+' chooses per task.')+
    available.map(m=>row('detail:'+machines.indexOf(m),'screen',m.name,'View reported tools')).join('');
}
function gatewayPanel(){
  const c=cloud.gateway;
  const options=(field,values)=>'<div class="choices">'+values.map(value=>
    button('gateway-'+field+':'+value,value,'pill'+(c[field]===value?' primary':''),`aria-pressed="${c[field]===value}"`)).join('')+'</div>';
  return `<p>Your Worker uses the AI binding in your Cloudflare account. No separate Cloudflare token is needed.</p>
    <h3>Gateway ID</h3>${options('id',['sample-main','sample-lab'])}
    <h3>Model ID</h3>${options('model',['google/sample','openai/sample'])}
    <h3>${c.state==='off'?'Choose billing to connect':'Gateway billing'}</h3>
    ${row('billing:keys','lock','Stored provider keys','Only the default alias is used.',tick(c.state==='keys'))}
    ${row('billing:credits','model','Cloudflare credits','Unified Billing when no default key is stored. Provider rates apply, plus 5% on credit purchases.',tick(c.state==='credits'))}`;
}
function chatgptPanel(signingIn){
  const state=cloud.chatgpt.state;
  return `<div class="notice"><b>Unofficial connection</b><br>Terms and availability can change at any time. Usage counts against your ChatGPT plan.</div>
    <p>Your token stays encrypted at rest in your Cloudflare account and is never shown. This remote setup falls outside OpenAI’s supported local sign-in route.</p>
    ${signingIn?'<div class="item"><b>Demo sign-in</b>In the product, you sign in directly with OpenAI. This demo only changes the connection status.</div>'+primary('session:connected','Simulate sign-in'):
      state==='connected'?button('session:expired','Mark as expired','pill wide'):
      state==='expired'?'<p>Token refresh failed. Reconnect to continue.</p>'+primary('signIn','Reconnect ChatGPT'):
      primary('signIn','Connect ChatGPT')}`;
}
function customSettings(replacing){
  const {state,model}=cloud.custom;
  if(state==='off')return primary('custom:settings','Use sample settings');
  const fields=`<div class="item"><small>Base endpoint URL</small><b>https://llm.example.com/v1</b>
    <small>Model ID</small><b>${model}</b></div>`;
  if(state==='settings'||replacing)return fields+primary('custom:stored','Simulate saving key');
  const stored=fields+`<div class="item"><small>API key stored in Workers Secrets · hidden</small>
    <div class="links">${button('replace','Replace')}${button('custom:settings','Remove')}</div></div>`;
  if(state==='unreachable')return stored+'<div class="notice">Check that the Worker can reach the HTTPS endpoint.</div>'+primary('custom:stored','Simulate retry');
  if(state==='rejected')return stored+'<div class="notice">The endpoint rejected the key. Replace it to continue.</div>';
  return stored+`<h3>Demo errors</h3><div class="choices">${button('custom:unreachable','Endpoint unreachable','pill')}${button('custom:rejected','Key rejected','pill')}</div>`;
}
function customPanel(replacing){
  return `<p>Use a trusted HTTPS endpoint reachable from Cloudflare. Its operator receives task content, including screenshots, and bills for usage.</p>
    ${customSettings(replacing)}
    <p>Tool calling and vision depend on the endpoint and model.</p>`;
}
function cloudPanel(id,mode){
  const users=bots.filter(b=>b.model===id).map(b=>b.name);
  const selected=bot.model===id;
  const body=id==='gateway'?gatewayPanel():id==='chatgpt'?chatgptPanel(mode==='signIn'):customPanel(mode==='replace');
  return `${demoNote}
    <div class="row"><span class="tile">${icon('model',21)}</span>
      <span class="grow"><b>${statusOf(id)}</b><small>${users.length?'Selected for '+users.join(' and '):'No bot uses this connection'}</small></span>
      ${selected?tick(true):''}</div>
    ${body}
    ${!selected&&!mode&&!cloudIssue(id)?primary('selectModel:'+id,'Use for '+bot.name):''}
    ${!mode&&cloud[id].state!=='off'?button('disconnect:'+id,'Disconnect','pill wide'):''}`;
}
function pinButton(i){
  const pinned=bot.pin===i;
  const label=pinned?'Unpin':'Pin';
  return button('pin:'+i,icon('pin',16)+(pinned?'Pinned':'Pin'),'pill'+(pinned?' on':''),
    `aria-label="${label} ${machines[i].name} for ${bot.name}" title="${label} ${machines[i].name} for ${bot.name}"`);
}
function connections(forBot){
  const list=forBot?computersFor(current):machines;
  const cards=list.map(m=>{
    const i=machines.indexOf(m);
    const allowed=canUse(m);
    const status=(m.online?'Online':'Offline · 4h ago')+' · '+m.os;
    const tools=groups.filter((g,j)=>m.tools[j]).join(' · ')||'No tools enabled';
    return `<div class="connection">
      <div class="computerRow">
        ${row('detail:'+i,computerGlyph(m),m.name,status+usage(i),'')}
        ${forBot&&allowed?pinButton(i):''}
      </div>
      ${button('detail:'+i,icon('lock',15)+'<span class="grow">'+accessSummary(m.bots)+'</span>'+icon('right',15),'accessLine')}
      ${button('detail:'+i,tools+icon('right',15),'tools',`aria-label="View ${m.name} permissions"`)}
    </div>`;
  }).join('');
  const pinned=forBot?machines[bot.pin]:null;
  const pinNote=pinned?`<div class="pinStatus">${icon('pin',15)}<span>Pinned for ${bot.name}: <b>${pinned.name}</b></span></div>`:'';
  const intro=forBot?`${bot.name} can use several computers per task. A pin marks ${bot.name}’s preference; the bot may still use another allowed computer when a task needs it.`:
    `All bots can use paired computers by default. Pins sit in each bot’s own computer list.`;
  return `<p>${intro}</p>`+pinNote+(cards||`<div class="notice">${bot.name} has no computer access.</div>`)+
    (forBot?button('connections','All computers'+icon('right',16),'pill wide'):
      primary('pair',icon('plus')+'Add computer'));
}
function accessSummary(ids){
  if(ids===null)return 'All bots (default) · '+bots.map(b=>b.name).join(', ');
  if(!ids.length)return 'No bots have access';
  return 'Restricted to '+ids.map(id=>bots[id].name).join(', ');
}
function accessHint(ids){
  if(ids===null)return 'Every agent can use this computer by default. Uncheck an agent to remove its access.';
  if(!ids.length)return 'No agent can use this computer until you allow one.';
  return 'Only selected agents can use this computer. You can allow new agents later.';
}
function agentChoices(m={bots:null}){
  return `<h3>Allowed agents</h3>
    <p id="accessHint" role="status">${accessHint(m.bots)}</p>
    ${bots.map((b,i)=>`<label class="row"><input type="checkbox" name="agent" value="${i}" ${canUse(m,i)?'checked':''}>${b.name}</label>`).join('')}`;
}
function selectedAgents(){
  const ids=[...dialog.querySelectorAll('input[name="agent"]:checked')].map(el=>+el.value);
  return ids.length===bots.length?null:ids;
}
function permissions(m){
  return `<p>${m.os} · ${m.id} · ${m.online?'Online':'Offline · Last report 4h ago'}</p>
    ${usage(detail)}
    ${canUse(m)?row('notes:'+detail,'note','Machine notes','Shared with agents that can use '+m.name):'<p>Unavailable to '+bot.name+'</p>'}
    ${row('access','lock','Manage agent access',accessSummary(m.bots))}
    <h3>Local permissions</h3>
    <p>Read-only here. All four groups start off. Change them only in the tinyBot desktop app on ${m.name}.</p>
    <div class="list">${groups.map((g,j)=>`<div class="row">${icon(symbols[j],21)}<b class="grow">${g}</b><span class="badge ${m.tools[j]?'on':''}">${m.tools[j]?j===3?'Codex':j===1?(m.tools[3]?'Read & write':'Read only'):'On':'Off'}</span></div>`).join('')}</div>
    <p>${m.online?'Derived from tools reported by the desktop app.':'Showing the last reported tools. Offline actions are never queued.'} Paths, app rules and command lists stay on this computer.</p>`;
}
function machineNotes(m){
  if(!canUse(m))return '<p>Unavailable to '+bot.name+'</p>';
  return `<h3>${m.name}</h3>
    <p>Agents with access to this computer can read and add notes here. Keep credentials out of notes.</p>
    ${m.notes.map(n=>`<div class="item"><div class="author">${icon(bots[n.author].glyph)}<b>${bots[n.author].name}</b>${n.example?'<small>Example</small>':''}</div>${esc(n.text)}</div>`).join('')||'<p>No notes yet.</p>'}
    <label class="newNote">New note as ${bot.name}<textarea id="note" maxlength="300" placeholder="What’s on this computer?"></textarea></label>
    ${primary('addNote','Add note')}`;
}
function addNote(){
  const m=machines[detail];
  if(!canUse(m))return show('detail',detail);
  const text=$('#note').value.trim();
  if(!text||text.length>300||looksSensitive(text))return error('Enter a short note without credentials.');
  m.notes.unshift({author:current,text});
  show('notes',detail);
}
function show(key,arg,notice=''){
  let title,body,back='';
  if(key==='connections'||key==='botComputers'){
    detailBack=key;
    const forBot=key==='botComputers';
    title=forBot?'Computers for '+bot.name:'Computers';
    body=connections(forBot);
  }else if(key==='settings'){
    title='Settings';
    body=`<p>Manage ${bot.name} and your computers.</p>`+
      row('memory','memory','Memory',bot.auto?'Automatic memory on':'Automatic memory off')+
      row('model','model','Model',modelLabel())+
      row('connections','screen','Computers',machines.length+' paired computers')+
      row('theme','theme','Theme',bot.theme)+
      '<p>Open source · No tinyBot subscription. Your Cloudflare account stores your data. The selected model service receives task content, including any screenshots used.</p>';
  }else if(key in sections){
    title='Settings';
    back='settings';
    body=`<div class="tabs">${Object.entries(sections).map(([k,t])=>button(k,t,key===k?'active':'')).join('')}</div>`;
    if(key==='memory')body+=memoryPanel();
    if(key==='model'){detailBack='model';body+=modelPanel()}
    if(key==='theme')body+=`<div class="preview">${stamp()}<h2>${bot.name}</h2><small>${bot.role}</small></div>
      <h3>Accent stamp</h3><p>Only ${bot.name}’s accent changes. Switch bots to see each bot’s own colour.</p>
      <div class="choices">${Object.keys(themes).map(t=>button('colour:'+t,(bot.theme===t?icon('check',17):'')+t,'pill '+(bot.theme===t?'primary':''),`aria-pressed="${t===bot.theme}"`)).join('')}</div>`;
  }else if(key==='cloud'||key==='signIn'||key==='replace'){
    const id=key==='signIn'?'chatgpt':key==='replace'?'custom':arg;
    title=cloud[id].name;
    back=key==='cloud'?'model':'cloud:'+id;
    body=cloudPanel(id,key==='cloud'?'':key);
  }else if(key==='bots'){
    title='Bots and sessions';
    body=botCards();
  }else if(key==='detail'){
    detail=+arg;title=machines[detail].name;back=detailBack;
    body=(notice?`<div class="notice" role="status">${esc(notice)}</div>`:'')+permissions(machines[detail]);
  }else if(key==='notes'){
    detail=+arg;title='Machine notes';back='detail:'+detail;body=machineNotes(machines[detail]);
  }else if(key==='access'){
    const m=machines[detail];
    title='Agent access';back='detail:'+detail;
    body=`<p>${m.name} · Selecting everyone includes future agents.</p>
      ${agentChoices(m)}
      <p>Removing access clears that agent’s pin and ends access to machine notes. Local tool permissions stay unchanged.</p>
      ${bots.some(b=>usingComputer(b,detail))?'<p>Removing access stops that agent’s work here. The task continues on any remaining computers.</p>':''}
      ${primary('saveAccess','Save access')}`;
  }else if(key==='source'||key==='edit'){
    const x=memories[arg];back='memory';title=key==='source'?'Source message':'Edit memory';
    body=key==='source'?`<p>From your chat with ${bots[x.owner??0].name}</p><div class="item">${esc(x.source)}</div>`:
      `<p>${x.owner===null?'Shared with all bots':'For '+bot.name}</p><textarea maxlength="300" aria-label="Memory text">${esc(x.text)}</textarea>${primary('save:'+arg,'Save changes')}`;
  }else if(key==='pair'){
    title='Add computer';back='connections';
    pair={code:String(Math.floor(100000+Math.random()*900000)),expires:Date.now()+600000};
    body=`<p>Install tinyBot on the new computer. In its tray menu, choose Pair and enter this one-time code.</p>
      <div class="code">${pair.code.slice(0,3)} ${pair.code.slice(3)}<small>Valid for 10 minutes</small></div>
      <p>This demo simulates entering the code in the desktop app on a new Mac.</p>${primary('pending','Simulate code entry')}`;
  }else if(key==='approval'){
    title='Approve computer';back='connections';
    body=`<p>Pending · macOS desktop app</p><label>Short name<input id="shortname" value="mac${machines.length-1}" maxlength="16"></label>
    <p>Start with a lowercase letter. Use up to 16 lowercase letters, numbers or hyphens.</p>
    ${agentChoices()}
    <p>All four tool groups stay off until you enable them in the tinyBot desktop app on this Mac.</p>${primary('approve','Approve computer')}`;
  }
  dialog.classList.toggle('cloudDetail',key==='cloud'||key==='signIn'||key==='replace');
  dialog.innerHTML=`<div class="modalHead">${back?round(back,'back','Back'):''}<h2 id="title">${title}</h2>${round('close','x','Close')}</div><div class="content">${body}<p id="error" role="alert"></p></div>`;
  if(!dialog.open)dialog.showModal();
  dialog.querySelector('[aria-label="Close"]').focus({preventScroll:true});
}
function closePanel(){dialog.close()}
function error(text){$('#error').textContent=text;$('#error').scrollIntoView({block:'nearest'})}
function togglePin(i){
  if(!canUse(machines[i]))return;
  bot.pin=bot.pin===i?null:i;
  closePanel();render();
}
function approve(){
  const id=$('#shortname').value.trim();
  if(!/^[a-z][a-z0-9-]{0,15}$/.test(id)||machines.some(m=>m.id===id))return error('Choose a unique, valid short name.');
  const i=machines.push({name:id,id,os:'macOS',online:true,tools:groups.map(()=>false),bots:selectedAgents(),notes:[]})-1;
  sidebar();show('detail',i);
}
function saveAccess(){
  const m=machines[detail];
  const notices=[];
  m.bots=selectedAgents();
  bots.forEach((b,id)=>{
    if(canUse(m,id))return;
    if(usingComputer(b,detail)){
      const remaining=b.run.machines.filter(i=>i!==detail);
      if(remaining.length){
        b.run.machines=remaining;
        const text=b.name+' stopped using '+m.name+'. The task '+(b.run.paused?'remains paused':'continues')+' on '+machineNames(remaining)+'.';
        b.run.session.history.push({text});notices.push(text);
      }else{
        stopRun(b);
        notices.push(b.name+'’s task stopped because it has no remaining computers.');
      }
    }
    if(b.pin===detail){
      b.pin=null;
      const text=m.name+' was unpinned because '+b.name+' lost access.';
      b.sessions[0].history.push({text});notices.push(text);
    }
    if(!machines.some(other=>canUse(other,id)&&other.online&&hasCLI(other)))b.cli=false;
  });
  render();show('detail',detail,notices.join(' '));
}
function updateCloud(id,state){
  cloud[id].state=state;
  for(const b of bots)if(!cloudIssue(b.model))clearBlocked(b);
  render();
  show('cloud',id);
}
function clearBlocked(b){
  for(const session of b.sessions)session.blocked=false;
}
function selectSession(id,index=0){
  const sessions=bots[id].sessions;
  const next=sessions[index];
  if(!next||next===bot.sessions[0])return;
  const draft=$('#message').value;
  bot.sessions[0].draft=looksSensitive(draft)?'':draft;
  current=id;bot=bots[current];
  if(index){
    sessions.splice(index,1);
    sessions.unshift(next);
  }
  $('#message').value=next.draft;
  render();
}
function action(command){
  const [key,arg,index]=command.split(':');
  switch(key){
    case 'close':closePanel();break;
    case 'chat':thread();$('#message').focus();break;
    case 'expand':toggleSessions(+arg);break;
    case 'switch':{
      const fromPicker=dialog.open;
      closePanel();selectSession(+arg,Number(index??0));
      $(fromPicker?'header .bot':'#deck [aria-current="true"]').focus();
      break;
    }
    case 'botDetail':
      selectSession(+arg);
      detailBack='botComputers';
      show('detail',index);break;
    case 'botComputers':
      if(arg!==undefined)selectSession(+arg);
      show('botComputers');break;
    case 'pin':togglePin(+arg);break;
    case 'addNote':addNote();break;
    case 'pending':
      if(!pair||Date.now()>=pair.expires){show('pair');break}
      pair=null;show('approval');break;
    case 'approve':approve();break;
    case 'saveAccess':saveAccess();break;
    case 'sample':send(bot.cli?'Review my project with Codex.':current?'Find the latest draft in my project folder.':'Check me in. I prefer window seats on evening flights.');break;
    case 'pause':case 'stop':control(key==='stop');break;
    case 'undo':
      memories[arg].deleted=!memories[arg].deleted;
      thread(false);if(dialog.open)show('memory');break;
    case 'save':{
      const text=$('textarea').value.trim();
      if(!text||looksSensitive(text)||/password|token|api.key|secret|sk-|\d{4}/i.test(text))return error('Enter a short memory without sensitive information.');
      memories[arg].text=text;thread(false);show('memory');break;
    }
    case 'auto':bot.auto=!bot.auto;show('memory');break;
    case 'selectModel':
      if(cloudIssue(arg)){show('cloud',arg);break}
      bot.model=arg;clearBlocked(bot);render();show('model');break;
    case 'gateway-id':cloud.gateway.id=arg;show('cloud','gateway');break;
    case 'gateway-model':cloud.gateway.model=arg;show('cloud','gateway');break;
    case 'billing':updateCloud('gateway',arg);break;
    case 'session':updateCloud('chatgpt',arg);break;
    case 'custom':updateCloud('custom',arg);break;
    case 'disconnect':updateCloud(arg,'off');break;
    case 'cli':bot.cli=!bot.cli;render();show('model');break;
    case 'colour':bot.theme=arg;shell();show('theme');break;
    default:show(key,arg);
  }
}
document.addEventListener('click',e=>{
  const btn=e.target.closest('[data-action]');
  if(btn)action(btn.dataset.action);
  if(e.target===dialog){
    const rect=dialog.getBoundingClientRect();
    if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)closePanel();
  }
});
dialog.addEventListener('change',e=>{
  if(e.target.name==='agent')$('#accessHint').textContent=accessHint(selectedAgents());
});
$('#composer').addEventListener('submit',e=>{e.preventDefault();send($('#message').value)});
function openDemo(){
  const route=location.hash.slice(1);
  // The sidebar link opens the same unpinned chat as a fresh load.
  if(route==='sidebar'||route==='chat')return render();
  const byBot=route.match(/^bot\/(sunny|pip)\/computers(?:\/restricted)?$/);
  if(route==='computers/restricted'||(byBot&&route.endsWith('/restricted'))){
    // Keep the original two-computer access examples.
    machines.splice(2);
    machines[1].bots=[1];
  }
  if(route==='pinned')bot.pin=0;
  if(route==='bot-pin-list')bot.pin=0;
  if(route==='multi-machine'){
    send('Find the latest draft on MacBook Pro and Home PC.');
    return;
  }
  if(route==='working'){
    selectSession(1);action('sample');
    selectSession(0);action('sample');
    return;
  }
  if(route==='bot-sessions')bot.expanded=true;
  if(route==='blocked')cloud.chatgpt.state='expired';
  if(route==='none')for(const c of Object.values(cloud))c.state='off';
  if(route==='blocked'||route==='selected-pip')selectSession(1);
  else render();
  if(route==='machine-notes')show('notes',0);
  if(route==='blocked'||route==='none')action('sample');
  if(route==='pair/approve')show('approval');
  const showCards=['computer-icons','bot-sessions','selected-pip'].includes(route);
  if(route==='bots'||(showCards&&matchMedia('(max-width:800px)').matches))show('bots');
  if(route==='computer-overflow')action('botComputers:0');
  if(route==='bot-pin-list')action('botComputers:0');
  if(['connections','computers','computers/restricted'].includes(route))show('connections');
  if(byBot)action('botComputers:'+(byBot[1]==='sunny'?0:1));
  if(route==='model')show('model');
  if(/^model\/(gateway|chatgpt|custom)$/.test(route))show('cloud',route.split('/')[1]);
}
window.addEventListener('hashchange',()=>location.reload());
openDemo();
document.fonts.ready.then(()=>thread());
