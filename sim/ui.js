import {operationState,flushBuffer,logCapacity,readPage,capacity,writeFrames,phases,pages,setup,scenarios,records,pageVersion,simulate,crashAgain} from './engine.js'
import {createBoard,logDetails,recordName,stateName,transactionIds,operationLabel,operationCells} from './board.js'
import {createMotion} from './motion.js'

const $=id=>document.getElementById(id)
const shapes={
  book:'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
  sliders:'M3 7h4m4 0h10M3 17h10m4 0h4M7 5v4h4V5zM13 15v4h4v-4z',
  menu:'M6 9l6 6 6-6',right:'M9 6l6 6-6 6',left:'M15 6l-6 6 6 6',back:'M20 12H4m6-6-6 6 6 6',
  redo:'M4 16a8 8 0 1 0 1-10L3 8m0-5v5h5',
  replay:'M3 11a9 9 0 1 1 2 7M3 4v7h7',
  play:'M6 4.7a1 1 0 0 1 1.6-.9l12 7.4a1 1 0 0 1 0 1.6l-12 7.4a1 1 0 0 1-1.6-.9z',
  pause:'M6 4h3v16H6zM15 4h3v16h-3z',next:'M5 5l10 7-10 7z M18 5v14',prev:'M19 5 9 12l10 7z M6 5v14',
  undo:'M8 5l-5 5 5 5M3 10h11c6 0 7 6 7 9',
  log:'M5 3h11l3 3v15H5z M9 8h5M9 12h6M9 16h4',
  grid:'M3 4h18v16H3zM3 10h18M3 15h18M10 10v10',
  timeline:'M3 4v16m0-12h7v3H3m10-3h7v3h-7m-5 4h7v3H8',
  layers:'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  transaction:'M4 7h16m-4-4 4 4-4 4 M20 17H4m4-4-4 4 4 4',
  pages:'M2 6h8l2 2h10v12H2zM5 3h8l2 2h5',
  before:'M3 4h18v6H3zM3 14h18v6H3zM6 7h1M6 17h1',
  flash:'M14 2 4 13h7l-1 9 10-12h-7z',
  scan:'M3 9V5a2 2 0 0 1 2-2h4m6 0h4a2 2 0 0 1 2 2v4m0 6v4a2 2 0 0 1-2 2h-4m-6 0H5a2 2 0 0 1-2-2v-4m-1-3h20',
  forward:'M16 5l5 5-5 5M21 10H10c-6 0-7 6-7 9',
  result:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6',
  info:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.3',
  close:'M6 6l12 12M6 18 18 6',check:'M4 12l5 5L20 6',
  focus:'M8 4H4v4m12-4h4v4m0 8v4h-4M4 16v4h4',
  flush:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3'
}
const icon=(name,w=18)=>`<svg aria-hidden="true" width="${w}" height="${w}" viewBox="0 0 24 24" fill="${['play','pause','next','prev'].includes(name)?'currentColor':'none'}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${shapes[name]}"/></svg>`
const phaseIcons=['before','flash','scan','forward','undo','result']
const colors=['#067462','#bc3b30','#295eb9','#08735c','#7043b2','#067462']
let scenario=location.hash==='#checkpoint'?1:location.hash==='#rollback'?2:location.hash==='#buffer'?3:location.hash==='#twice'?4:0
let config=setup(scenario),trace=simulate(config),at=0,playing=false,timer,prior=null
const modal=$('dialog')
const now=()=>trace[at]
const mergeStep=()=>trace.findIndex(f=>f.merge)
$('see-merge').onclick=()=>{
  const step=mergeStep()
  if(step===-1)return
  go(step)
  if(matchMedia('(max-width:991px)').matches)$('workload').scrollIntoView({block:'center'})
}
const basicPreview=()=>at===0&&!prior&&scenario===0&&now().op==='before'&&config.cutoff===scenarios[0].rows.length&&!trace.some(f=>f.manual)
const checkpointScenario=()=>scenarios[scenario].rows.some(([,op])=>op==='BEGIN_CKPT')?scenario:1
const first=phase=>trace.findIndex(f=>f.phase===phase)
const button=(id,text,cls='border')=>`<button class="${cls}" data-do="${id}">${text}</button>`
const opt=(v,text,on)=>`<option value="${v}" ${on?'selected':''}>${text}</option>`
const number=n=>String(n).padStart(2,'0')
const pageText=p=>`<span class="page">${p}</span>`
const txText=tx=>tx?`<span class="t${tx}">T${tx}</span>`:'—'
const empty=(text,n=3)=>`<tr><td colspan="${n}" class="empty">${text}</td></tr>`

$('watch').innerHTML=icon('replay',16)+'Watch writes'
$('flush-log').innerHTML=icon('flush',17)+'Flush log'
$('schedule').onclick=showSchedule
// The last replay step and the pre-crash overview show the same database.
function flushPoint(f){
  if(prior||f.phase!==0||!f.buffer.length)return null
  if(!f.setup)return f
  return trace[at+1]?.op==='before'?trace[at+1]:null
}
function flushPending(){
  const f=flushPoint(now())
  if(f)insertEvents(flushBuffer(f))
}
$('flush-log').onclick=flushPending
$('details').innerHTML=icon('grid',17)+'<span>Inspect data</span>'
$('hide-directory').innerHTML=icon('close',18)
const directory=$('directory')
function showDirectory(){
  stop()
  directory.showModal()
  presentLog(now())
}
$('details').onclick=showDirectory
$('hide-directory').onclick=()=>directory.close()
directory.onclick=e=>{if(e.target===directory)directory.close()}
$('guide').innerHTML=icon('book',19)+'<span>Guide</span>'
$('settings').innerHTML=icon('sliders',17)+'<span>Experiment</span>'
for(const [id,shape] of [['prev','prev'],['next','next'],['reset','replay']])$(id).innerHTML=icon(shape,19)
for(const [id,title,s] of [['log','Write-ahead log','log'],['tt','Transaction table','transaction'],['dpt','Dirty page table','layers']]){
  document.querySelector('#'+id+'-panel h2').innerHTML=icon(s,19)+title+`<button class="info" data-help="${id}" aria-label="Explain ${title}" title="Explain ${title}">${icon('info',16)}</button>`
}
$('phases').innerHTML=phases.map((p,i)=>`<button data-phase="${i}" style="--phase:${colors[i]}">${icon(phaseIcons[i],17)}${p}</button>`).join('<span>'+icon('right',12)+'</span>')
const eyeButtons=[...document.querySelectorAll('[data-phase]')]
const tips={
  log:['Write-ahead log','A durable list of changes in time order. LSN means log sequence number. Each update records the previous value and the new value. The log through a change must reach stable storage before that page can be written to disk.','Choose a row to inspect the previous record in that transaction and jump to a related step.'],
  tt:['Transaction table','U means unprepared. P means prepared and awaiting a decision. A durable END removes the transaction.','lastLSN points to the most recent log record. UndoNxtLSN points to the next record to visit during rollback. A CLR moves this pointer past the update it already undid. Zero means no undo work remains.'],
  dpt:['Dirty page table','recLSN is a lower bound for changes that might be missing from disk. Redo starts at the smallest recLSN found by Analysis.','The table may include clean pages. When a page already covers a record, Redo raises its recLSN to pageLSN + 1. This number can fall between log records.']
}
function presentLog(f){
  const scroll=$('log-scroll'),old=scroll.scrollTop
  const rows=[]
  const pending=Object.values(f.work).sort((a,b)=>b-a)
  const cp=f.log.find(r=>r.type==='END_CKPT')
  const registers=[
    ['master','Master record',f.master?'LSN '+f.master:'Not set yet'],
    ['snapshot','END_CKPT',cp?'LSN '+cp.lsn:'Not saved yet'],
    ['buffer','Log buffer',f.buffer.length?f.buffer.map(r=>r.lsn).join(' · '):f.phase===1?'Lost':'Empty'],
    ['buffer','flushedLSN',f.phase===1?'—':f.log.at(-1)?.lsn||0],
    ['work','ToUndo',pending.join(' · ')||'∅'],
    ['memory','Buffer pool',f.lru.length+' / '+capacity],
    ['disk','Disk pages',pages.length],
    ['memory','LRU order',f.lru.join(' · ')||'—'],
    ['schedule','Transaction schedule',f.count+' / '+f.schedule.length]
  ]
  $('registers').innerHTML=registers.map(([id,label,v])=>button('item-'+id,label+'<b>'+v+'</b>','stat')).join('')
  for(const [i,r] of f.log.entries()){
    if(i===f.cut)rows.push('<tr class="divider"><td colspan="4">After restart</td></tr>')
    const change=r.type==='END_CKPT'?'TT · '+Object.keys(r.tt).length+' &nbsp; DPT · '+Object.keys(r.dpt).length:r.page?`${pageText(r.page)} ${r.before}<span class="faint">→</span>${r.after}`:'—'
    const highlight=r.lsn===f.lsn?'on':(f.generated?.includes(r.lsn)||f.flushed?.includes(r.lsn))?'added':''
    const type=({BEGIN_CKPT:'BEGIN CKPT',END_CKPT:'END CKPT'})[r.type]||recordName(r)
    rows.push(`<tr class="${highlight}" data-lsn="${r.lsn}" tabindex="0" title="Inspect entry ${r.lsn}"><td>${r.lsn}</td><td>${txText(r.tx)}</td><td><span class="kind ${r.type}">${type}</span></td><td>${change}</td></tr>`)
  }
  $('log').innerHTML=rows.join('')||empty('Waiting for the first write',4)
  const target=$('log').querySelector('.added')||$('log').querySelector('.on')
  scroll.scrollTop=old
  if(!at||f.phase===1)scroll.scrollTop=0
  if(target){
    const y=target.getBoundingClientRect().top-scroll.getBoundingClientRect().top
    if(y<32)scroll.scrollTop+=y-32
    else if(y+target.offsetHeight>scroll.clientHeight)scroll.scrollTop+=y+target.offsetHeight-scroll.clientHeight
  }
  const trs=Object.entries(f.tt).map(([id,t])=>'<tr tabindex="0" data-item="tt-'+id+'" class="'+(+id===f.tx?'on':'')+'"><td>'+txText(id)+'</td><td>'+t.state+'</td><td>'+t.last+'</td><td>'+t.undoNxtLSN+'</td></tr>')
  $('tx').innerHTML=trs.join('')||empty(f.phase===1?'Lost in the crash':'No open transactions',4)
  $('dirty').innerHTML=pages.filter(p=>f.dpt[p]).map(p=>`<tr tabindex="0" data-item="dpt-${p}" class="${p===f.page?'on':''}"><td>${pageText(p)} Page ${p}</td><td>${f.dpt[p]}</td></tr>`).join('')||
    empty(f.phase===1?'Lost in the crash':'No dirty pages',2)
  $('queue').innerHTML=f.phase===4&&pending.length?'ToUndo  '+pending.map(n=>'<button data-item="pending-'+n+'">'+n+'</button>').join(' '):''
}
function decorate(text){
  return text.replace(/\b(T[123]|pageLSN|recLSN|lastLSN|prevLSN|UndoNxtLSN|PREPARE|ROLLBACK|END|CLR)\b/g,v=>'<strong>'+v+'</strong>')
}
function showDetail(f){
  const detail=$('detail')
  detail.textContent=f.detail
  if(basicPreview()){
    const link=document.createElement('button')
    link.id='watch-link'
    link.innerHTML=icon('play',13)+'Watch LSN 40'
    link.onclick=()=>watchWrites('link')
    detail.append(link)
  }
  if(!f.action)return
  const steps=trace.map((frame,i)=>({frame,i})).filter(({frame})=>frame.action&&frame.phase===f.phase&&frame.lsn===f.lsn)
  if(steps.length<2)return
  for(const [j,{frame,i}] of steps.entries()){
    const link=document.createElement('button')
    link.textContent=(j+1)+' · '+frame.action
    link.title=frame.title
    if(i===at)link.setAttribute('aria-current','step')
    link.onclick=()=>go(i)
    detail.append(link)
  }
}
function phaseIntro(f){
  const i=f.phase
  const label=['Before crash','System failure','Recovery · Phase 1 of 3','Recovery · Phase 2 of 3','Recovery · Phase 3 of 3','Recovery complete'][i]
  const title=i===0?'Normal execution':phases[i]
  const purpose=[
    'Follow each write from memory to disk.',
    'Memory is lost. The WAL and data pages survive.',
    'Rebuild the transaction and dirty page tables.',
    'Replay changes still missing from the data pages.',
    'Roll back unfinished work in reverse log order.',
    'Check which changes survived the crash.'
  ][i]
  return '<div class="phase-card"><div class="phase-label">'+icon(phaseIcons[i],26)+label+'</div>'+
    '<strong>'+title+'</strong><p>'+purpose+'</p><i class="phase-timer"></i></div>'
}
let leadIn=0
function render(){
  const f=now(),end=trace.length-1
  const previousPhase=document.body.dataset.phase
  const introduce=previousPhase!==undefined&&(Number(previousPhase)!==f.phase||f.op==='initial')
  document.body.style.setProperty('--accent',colors[f.phase])
  document.body.dataset.phase=f.phase
  document.body.toggleAttribute('data-linking',f.phase===0&&!!f.action)
  const name=scenarios[scenario].name
  $('scenario').title=name
  $('scenario').innerHTML=icon('layers',17)+'<span>'+name+'</span><span class="short">'+['Basic','Checkpoint','Rollback','Buffer','Twice'][scenario]+'</span>'+icon('menu',15)
  eyeButtons.forEach((b,i)=>{
    b.classList.toggle('past',i<f.phase)
    b.setAttribute('aria-current',i===f.phase?'step':'false')
  })
  const active=eyeButtons[f.phase]
  if($('phases').scrollWidth>$('phases').clientWidth)$('phases').scrollLeft=active.offsetLeft-($('phases').clientWidth-active.offsetWidth)/2
  const count=trace.filter(s=>s.phase===f.phase).length
  $('phase').textContent=phases[f.phase]+(count>1?' · '+(1+at-first(f.phase))+' / '+count:'')
  $('counter').textContent='Step '+number(at+1)+' / '+number(trace.length)
  const preview=basicPreview()
  $('title').textContent=preview?'Why merge a fuzzy checkpoint?':f.title
  $('why').innerHTML=decorate(preview?'Play from the beginning or crash now. '+f.why:f.why)
  showDetail(f)
  $('see-merge').hidden=mergeStep()===-1||!!f.merge||!!f.setup
  $('prev').disabled=at===0
  $('next').disabled=at===end
  $('reset').disabled=at===0&&!f.setup
  $('seek').max=end;$('seek').value=at
  $('seek').setAttribute('aria-valuetext','Step '+(at+1)+' of '+trace.length+', '+$('title').textContent)
  $('rail').style.width=(100*at/end)+'%'
  $('ticks').innerHTML=trace.map((s,i)=>`<i style="left:${i*100/end}%" class="${first(s.phase)===i?'major':''} ${i<=at?'done':''}"></i>`).join('')
  $('watch').hidden=!!prior||at!==0||!!f.setup
  $('flush-log').hidden=!flushPoint(f)
  $('recrash').hidden=!prior&&f.phase===1
  $('recrash').innerHTML=prior?icon('back')+'Original run':icon('flash',16)+(f.phase===0?'Crash now':'Crash again')
  updatePlay()
  leadIn=motion.show(trace,at,introduce?phaseIntro(f):'')
  if(!$('decision-view').hidden&&matchMedia('(max-width:760px)').matches){
    const box=$('workload').getBoundingClientRect()
    if(box.top<0||box.bottom>$('explain').getBoundingClientRect().top)
      $('workload').scrollIntoView({block:'start'})
  }
  if(f.phase===0&&f.action&&matchMedia('(max-width:991px)').matches){
    const top=$('buffer-device').getBoundingClientRect().top
    const bottom=Math.max($('frames').getBoundingClientRect().bottom,$('live-tx').getBoundingClientRect().bottom)
    const limit=Math.min(innerHeight,$('playback').getBoundingClientRect().top,$('explain').getBoundingClientRect().top||innerHeight)
    if(top<0||bottom>limit)$('buffer-device').scrollIntoView({block:'start'})
  }
}
function updatePlay(){
  const title=playing?'Pause':at===trace.length-1?'Replay':'Play'
  $('play').innerHTML=icon(playing?'pause':title==='Replay'?'replay':'play',17)+title
}
let paused=false,deadline=0,remaining=0,playUntil=null
function stop(){
  playing=false;paused=false;playUntil=null;clearTimeout(timer);motion.finish();updatePlay()
}
function pause(){
  if(!playing)return
  playing=false
  paused=true
  remaining=Math.max(0,deadline-performance.now())
  clearTimeout(timer)
  motion.pause()
  updatePlay()
}
function go(n){
  stop()
  at=Math.min(trace.length-1,Math.max(0,n))
  render()
}
function advance(){
  if(at>=trace.length-1){stop();return}
  at++
  if(at===trace.length-1||at===playUntil){playing=false;playUntil=null}
  render()
  if(playing)queue()
}
function queue(rest){
  clearTimeout(timer)
  const f=now()
  const duration=f.merge?12500:f.manual?4400:Math.max(5300,Math.min(8400,(f.why.length+f.title.length)*48))
  const delay=rest??(duration+leadIn)/speed
  deadline=performance.now()+delay
  timer=setTimeout(advance,delay)
}
function toggle(){
  if(playing)return pause()
  if(basicPreview()&&!paused)return watchWrites('run')
  playing=true
  if(paused){
    paused=false
    motion.resume()
    updatePlay()
    queue(remaining)
    return
  }
  if(at===trace.length-1){at=0;render();queue()}
  else advance()
}
function resetRun(c){
  config=c;scenario=c.index;trace=simulate(c);prior=null;go(0)
}
$('reset').onclick=()=>!prior&&(trace[0].setup||trace.some(f=>f.manual))?resetRun(config):go(0)
$('prev').onclick=()=>go(at-1)
$('play').onclick=toggle
$('next').onclick=()=>go(at+1)
let speed=1
$('speed').onchange=()=>{
  const next=Number($('speed').value)
  if(playing)queue(Math.max(0,deadline-performance.now())*speed/next)
  if(paused)remaining*=speed/next
  speed=next
  motion.speed(speed)
}
$('repeat').innerHTML=icon('replay',16)+'<span>Replay step</span>'
$('repeat').onclick=()=>go(at)
$('seek').oninput=e=>go(+e.target.value)
$('phases').onclick=e=>{
  const b=e.target.closest('[data-phase]')
  if(b?.tagName==='BUTTON')go(first(+b.dataset.phase))
}
$('watch').onclick=()=>watchWrites('writes')
function watchWrites(mode){
  const checkpoint=mode==='checkpoint'
  if(checkpoint){
    if(!config.master)config=setup(checkpointScenario())
    scenario=config.index
    prior=null
  }
  trace=[...writeFrames(config),...simulate(config)]
  const start=checkpoint?trace.findIndex(f=>f.op==='buffer'&&f.buffer.at(-1)?.type==='BEGIN_CKPT'):
    mode==='link'?trace.findIndex(f=>f.op==='edit-page'&&f.lsn===40):0
  go(start)
  if(mode==='link')playUntil=trace.findIndex(f=>f.op==='advance-last'&&f.lsn===40)
  if(checkpoint)playUntil=trace.findIndex(f=>f.op==='publish')
  if(mode==='writes')playUntil=trace.findIndex(f=>f.op==='before')
  playing=true
  updatePlay()
  queue()
}
$('recrash').onclick=()=>{
  if(prior){const original=prior;prior=null;trace=original.trace;go(original.at);return}
  const f=now()
  if(f.phase===0&&trace[at+1]?.phase===1)return go(first(1))
  prior={trace,at}
  if(f.phase===0){
    // Branch from the currently visible durable writes, including an optional
    // flush between two entries that happen to have the same log prefix.
    trace=simulate({...f,index:scenario,cutoff:f.log.length})
  }else trace=crashAgain(f,scenario)
  go(1)
}
function insertEvents(events){
  const final=events.at(-1)
  const recovery=simulate({...final,index:scenario,cutoff:final.log.length})
  trace=[...trace.slice(0,at+1),...events.map(f=>({...f,manual:true})),...recovery.slice(1)]
  directory.close()
  modal.close()
  const end=at+events.length
  go(at+1)
  if(at<end){
    playUntil=end
    playing=true
    updatePlay()
    queue()
  }
}
function open(title,content,actions='',eyebrow='ARIES'){
  stop()
  modal.classList.toggle('expanded-logs',title==='Log buffer and WAL file')
  modal.classList.toggle('schedule-view',title==='Transaction schedule')
  modal.innerHTML=`<div class="top"><div><small>${eyebrow}</small><h2 id="modal-title">${title}</h2></div><button class="icon" data-do="close" aria-label="Close">${icon('close',19)}</button></div>
  <div class="body">${content}</div>${actions?'<div class="actions">'+actions+'</div>':''}`
  if(!modal.open)modal.showModal()
  modal.querySelector('.body').scrollTop=0
}
$('mohan').onclick=()=>{
  open('C. Mohan','<img class="author-photo" alt="Portrait of C. Mohan">'+
    '<p><b>'+$('inventor').querySelector('.bio').outerHTML+' is the main inventor of ARIES.</b> He presented the method in the 1992 paper with Don Haderle, Bruce Lindsay, Hamid Pirahesh and Peter Schwarz.</p>'+
    '<p>This simulator brings to life the ARIES recovery algorithm pioneered by C. Mohan.</p>'+
    '<a class="paper" target="_blank" rel="noopener noreferrer" href="https://research.ibm.com/publications/aries-a-transaction-recovery-method-supporting-fine-granularity-locking-and-partial-rollbacks-using-write-ahead-logging">View the paper at IBM Research ↗</a>',
    button('close','Close'),'Main inventor of ARIES')
  modal.querySelector('.author-photo').src=$('portrait').src
}
function guide(){
  open('How recovery works',`<p>ARIES is a way to recover a database after a crash. A <b>transaction</b> is a group of changes that must succeed or fail together. A commit becomes final when its <b>END</b> record is durable. ARIES keeps committed changes and removes unfinished ones.</p>
  <h3>Watch a checkpoint</h3><p>Basic recovery opens just before the crash. Press <b>Play</b> to rewind and watch the entire run. T1 and T2 write A and B before BEGIN at 30. ARIES takes copies while T2 is still at 20. T2 writes C at 40. END_CKPT at 50 saves the earlier copies, which omit C. Only then does the master record point to 30. Choose <b>Master record → Watch checkpoint</b> to pause at that change.</p>
  <h3>Which write comes first?</h3>
  <p>Choose <b>Watch LSN 40</b> in Basic recovery. T2 pins C in the buffer pool and takes an exclusive latch. It changes 300 to 340, then appends UPDATE 40 to the log buffer with prevLSN 20. T2 sets pageLSN and lastLSN to 40 before releasing the latch and unpinning C.</p>
  <p>The latch keeps edits and log records in the same order for this page. Pinning prevents replacement. The dirty page table can already show 40 during the edit because it records the next available LSN when a clean page is fixed for an update.</p>
  <p><b>Write-ahead logging governs persistence.</b> C can reach disk only after the WAL file contains the log through 40. Try crashing before and after the log flush. A buffered record disappears with the page. A durable record lets Redo reconstruct the change.</p>
  <a class="paper" href="https://cs.uwaterloo.ca/~david/cs448/aries-mohan.pdf#page=22" target="_blank" rel="noopener noreferrer">Mohan et al. · §5.1 Updates, page 115 ↗</a>
  <h3>Follow the numbers</h3><p>Follow the numbered highlights in order. The matching captions below the tables show what to read, compare or change. Moving labels trace copied values and log references. Press <b>R</b> or <b>Replay step</b> to watch the current step again without advancing. Select 0.5× for a slower walkthrough.</p>
  <h3>Try both outcomes</h3><p>In Basic recovery, compare <b>Crash now</b> with <b>Flush log</b> followed by a crash. The schedule calls the action Commit. The log marks it with END. Until END reaches the WAL, the commit can be lost. Restart with the circular arrow to repeat the experiment.</p>
  <h3>Read the transaction schedule</h3><p>Read the rows from top to bottom, one operation at a time. Each transaction has its own column. Checkpoint rows span all columns. Select a row to revisit that operation, or press S to see the full schedule. Amber marks a buffered record. A crossed-out LSN was lost in the crash. Reads create no WAL entries. ARIES does not consult the schedule during recovery.</p>
  <h3>Follow one page</h3><p>Press <b>Play</b> or use the arrow keys. Compare the same page in memory and on disk. Choose <b>Watch writes</b> to see how the copies diverge and pause just before the crash. Select a page or a log entry for a closer look.</p>
  <h3>Compare the two logs</h3><p><b>Memory</b> holds the log buffer, buffer pool, transaction table, dirty page table and ToUndo. <b>Disk</b> keeps the WAL file, data pages and master record. The END_CKPT row in the WAL holds snapshots of the transaction table (TT) and dirty page table (DPT). Its badges count the entries in each snapshot. Select the row to see them. Hover over a row to trace related entries, or select it for details.</p>
  <h3>Six pages, three frames</h3><p>Disk always holds pages A through F. The Cache column identifies the frame that holds a copy in memory. A dash means the page is only on disk. Dirty means the copy in memory is newer than the one on disk.</p>
  <p>Before the crash, select any page and press <b>Read page</b> to try the buffer pool. Reading a cached page is a hit. If all frames are busy, the least recently used (LRU) copy leaves first. A dirty victim must be written back after its log is durable. LRU is the replacement policy chosen for this example.</p>
  <h3>Read a page</h3><p>The letter identifies the page. The large number is its value. <b>pageLSN</b> is the last log sequence number reflected in that version. While X-latched, the page retains its previous pageLSN until logging finishes. Zero means no earlier logged change.</p>
  <h3>Why values disagree</h3><p>Memory disappears in a crash. Disk and the write-ahead log survive. A commit makes the transaction’s log durable, while its pages can be saved later. An unfinished transaction’s page can reach disk early.</p>
  <h3>1 · Analysis</h3><p>Read the master record. Follow it to BEGIN_CHECKPOINT, then scan forward and merge the saved tables at END_CHECKPOINT. If the pointer is empty, start at the first record. Find unfinished transactions and pages that might be missing changes on disk. For each such page, <b>recLSN</b> is the earliest change it might need.</p>
  <h3>Step through LSN 40</h3><p>In Basic recovery, select <b>Analysis</b> and step forward three times. When T2 logged its change to C, it stored its previous lastLSN (20) in record 40. The intervening checkpoint record at 30 belongs to the system.</p>
  <p>First, Analysis reads <b>prevLSN 20</b> directly from record 40 and registers T2 with lastLSN 40 and a temporary UndoNxtLSN of 20. Next, the undoable update moves UndoNxtLSN to 40. Finally, page C enters the dirty page table with recLSN 40. The scan stays at 40 for all three steps.</p>
  <h3>Try See merge</h3><p>Compare the scan, the saved entries and the result. For a transaction already in memory, keep the entire scanned row. For each saved page, copy its recLSN even if it is larger. Pages seen only in the scan stay in memory. Try <b>Dirty twice</b> to see recLSN move from 20 to 30.</p>
  <p>U means unprepared. P means prepared. Analysis writes a missing END only when a U transaction has UndoNxtLSN 0. Prepared transactions wait for a decision.</p>
  <a class="paper" href="https://www.cs.cmu.edu/~15849g/readings/mohan92.pdf#page=31" target="_blank" rel="noopener noreferrer">Mohan et al. · Figure 10, page 124 ↗</a>
  <p>In Basic recovery, step forward from the checkpoint merge. First read T1’s END at LSN 60 while its row still shows lastLSN 10. Then remove T1. Page A stays in the dirty page table because its update may still need Redo.</p>
  <h3>2 · Redo</h3><p>Start at the smallest recLSN. Ignore changes outside the dirty page table or before the page’s recLSN. Replay an update or CLR only if pageLSN is lower than the record’s LSN. Include unfinished work.</p>
  <p>Select <b>Redo</b> to watch each candidate enter the running minimum. In Basic recovery, C starts at 40, A lowers the minimum to 10, and B leaves it at 10. The highlighted WAL row shows where scanning starts. Each Redo test uses the values before the decision. Select a comparison row to inspect its source, or press <b>S</b> to view the schedule.</p>
  <p>The first three page checks give you extra time to compare the values before each Yes or No appears. Later checks run at the usual pace. Use <b>Replay step</b> to repeat a check at the same pace.</p>
  <p>If the page already covers a candidate, raise its recLSN to <b>pageLSN + 1</b>. In Interrupted rollback, disk page A is at 40. Checking record 10 raises the bound to 41, so Redo skips record 40 without checking A again.</p>
  <a class="paper" href="https://cs.uwaterloo.ca/~david/cs448/aries-mohan.pdf#page=32" target="_blank" rel="noopener noreferrer">Mohan et al. · Figure 11, page 125 ↗</a>
  <h3>3 · Undo</h3><p>Start with the largest UndoNxtLSN among unprepared transactions. A CLR updates lastLSN to its own LSN and moves UndoNxtLSN back to the next record. Undo unfinished changes in reverse order, writing a compensation log record (CLR) for each reversal. A CLR points to the next record to visit and is never undone.</p>
  <p>In <b>Interrupted rollback</b>, choose <b>Undo</b> to compare T2’s 20 with T3’s 40. The maximum is 40. After T3 closes, T2’s 20 is next.</p>
  <h3>Watch a CLR take shape</h3>
  <p>In <b>Basic recovery → Undo</b>, advance three steps. T2’s lastLSN (40) becomes CLR 200’s prevLSN. UPDATE 40 supplies its own prevLSN (20) as the CLR’s UndoNxtLSN. Once the CLR is logged, T2’s two fields become 200 and 20.</p>
  <p>Continue to CLR 210. It links to CLR 200, even though the update being undone is at 20. UPDATE 20 has no predecessor, so UndoNxtLSN is 0. The next END removes T2.</p>
  <a class="paper" href="https://people.csail.mit.edu/tdanford/6830papers/mohan-aries.pdf#page=34" target="_blank" rel="noopener noreferrer">Mohan et al. · Figure 12, page 127 ↗</a>
  <h3>Try an experiment</h3><p>Select <b>Crash again</b> while a CLR is a draft, then try again after it reaches the WAL. Only the saved CLR survives. Use <b>Original run</b> to return.</p>
  <h3>Controls</h3><p>Space plays or pauses. Left and Right move one step. Home and End jump to the first and last steps. Scroll the WAL file or press [ and ] to browse the log. Inspect data opens the full list.</p>
  <h3>Model assumptions</h3><p>Each page holds one value. The log buffer holds up to three records. The log writer flushes a prefix for page writes, commits and scheduled log writes. During recovery, new records are flushed in the same step. Restart records use LSNs from 200 to keep them distinct from lost entries. Basic recovery copies the tables just after BEGIN_CKPT. Other scenarios copy them immediately before END_CKPT. This example omits page allocation, byte offsets, lock management and background writes during recovery.</p>`,button('close','Got it','primary'),'Field guide')
}
function pendingBound(f,p){
  return !!f.memory[p]?.latch&&f.memory[p].latch.lsn===f.dpt[p]&&!f.buffer.some(r=>r.lsn===f.dpt[p])
}
function pageBound(f,p){
  const n=f.dpt[p]
  if(!n)return 'This page is not currently in the dirty page table.'
  if(pendingBound(f,p))return 'The buffer manager recorded the next available LSN, '+n+', when it pinned this clean page for a write. The log record will appear in the next step.'
  if(n===f.disk[p].lsn+1)return 'The disk page covers changes through LSN '+(n-1)+'. Redo set recLSN to '+n+' (pageLSN + 1). This is a lower bound. There is no log record at '+n+' in this example.'
  return 'recLSN is '+n+'. Redo considers records for '+p+' at or above this bound and checks pageLSN before replaying them.'
}
function inspect(p){
  const f=now(),m=f.memory[p],d=f.disk[p],slot=f.slots.indexOf(p)
  const canRead=f.phase===0&&!f.setup&&!prior
  const desc=!m?'Page '+p+' is on disk only. No frame currently holds a copy.':m.latch?
    'T'+m.latch.tx+' holds the X-latch. The value has changed, but pageLSN stays at '+m.lsn+' until the logger returns. The page is pinned and cannot be flushed.':m.lsn===d.lsn?
    'Frame '+(slot+1)+' holds a clean copy of disk page '+p+'.':
    'Frame '+(slot+1)+' holds a dirty copy. The disk page still exists with its older value.'
  const victim=f.lru.length===capacity?f.lru[0]:null
  const effect=m?'A read will use the cached copy and make it the most recently used page.':
    !victim?'A free frame can hold this page.':f.memory[victim].lsn>f.disk[victim].lsn?
    'The pool is full. Write back '+victim+' first, then replace its cached copy with '+p+'.':
    'The pool is full. Replace the clean copy of '+victim+' with '+p+'. Both pages stay on disk.'
  const choose=canRead?'<h3>Try a read</h3><p>'+effect+'</p>':''
  const logRows=[...f.log,...f.buffer].filter(r=>r.page===p).map(r=>button('row-'+r.lsn,(f.buffer.includes(r)?'Buffered ':'')+'LSN '+r.lsn+' · T'+r.tx+' '+r.type+' · '+r.before+' → '+r.after+' '+icon('right',16),'link')).join('')
  const actions=button('close','Close')+(canRead?button('read-'+p,'Read page '+p,'primary'):'')
  open('Page '+p,`<div class="summary">${[['Memory',m],['Disk',d]].map(([label,v])=>`<div class="${label.toLowerCase()}"><b>${label}</b><strong>${v?.value??'—'}</strong><small>${v?'pageLSN '+v.lsn:'Not cached'}</small></div>`).join('')}</div>
    <p>${desc}</p>${choose}<h3>Redo lower bound</h3>
    <p>${pageBound(f,p)}</p>
    <h3>Log records for ${p}</h3>${logRows||'<p>No durable edits to this page.</p>'}`,actions,'Page inspector')
}
function previousLink(r){
  if(r.type==='CLR')return '<p>T'+r.tx+'’s lastLSN supplied <b>prevLSN '+r.prev+'</b>. UPDATE '+r.undo+'’s prevLSN supplied <b>UndoNxtLSN '+r.undoNxtLSN+'</b>.</p>'+
    '<p>After this CLR, T'+r.tx+' had lastLSN '+r.lsn+' and UndoNxtLSN '+r.undoNxtLSN+'.</p>'
  if(!r.prev)return ''
  return '<p>When T'+r.tx+' wrote record '+r.lsn+', its lastLSN was '+r.prev+'. It saved that value in this record’s <b>prevLSN</b> field. Analysis can read the number directly here.</p>'
}
function entry(lsn){
  const r=now().log.find(r=>r.lsn===lsn)
  if(!r){if(now().buffer.some(rec=>rec.lsn===lsn))showBuffered(lsn);return}
  const meaning={
    UPDATE:`T${r.tx} changed page ${r.page} from ${r.before} to ${r.after}. Redo can restore the new value. Undo can use the old value if this transaction did not commit.`,
    CLR:`T${r.tx} reversed entry ${r.undo} on ${r.page}. This record restores ${r.after} during Redo. Undo follows UndoNxtLSN to ${r.undoNxtLSN||'the end of the transaction'}.`,
    BEGIN_CKPT:'A checkpoint starts here. Only after the matching END_CHECKPOINT is durable can the master record point here.',
    END_CKPT:'This WAL record contains both table snapshots. Later updates change only the live tables. '+(now().master===r.begin?'The master record points to BEGIN_CKPT at LSN '+r.begin+'.':'The master pointer has not been updated yet.'),
    PREPARE:'The transaction awaits a commit or rollback decision. While prepared, its work is protected from restart Undo.',
    ROLLBACK:'Cancellation has started. Follow the earlier records of this transaction until its updates are undone.',
    END:r.commit?'This END records a commit. Its log is durable even if data pages still need Redo. Remove the transaction from the table.':'Rollback finished. The END record removes this transaction from the table.'
  }[r.type]
  const extra=r.type==='END_CKPT'?snapshotDetails(r):r.tx?`<div class="pairs"><span>Transaction <b>T${r.tx}</b></span><span>prevLSN <b>${r.prev||'None'}</b></span>${r.type==='CLR'?'<span>UndoNxtLSN <b>'+(r.undoNxtLSN)+'</b></span>':''}</div>`:''
  const end=r.type==='BEGIN_CKPT'?[...now().log,...now().buffer].find(rec=>rec.begin===lsn):null
  const pointers=[[end?.lsn,'END_CKPT · TT + DPT'],[r.prev,'prevLSN'],[r.undoNxtLSN,'UndoNxtLSN'],[r.begin,'BEGIN checkpoint'],[r.undo,'Reversed update']].filter(([n])=>n).map(([n,label])=>button('row-'+n,label+' · LSN '+n+icon('right',16),'link')).join('')
  const links=trace.map((s,i)=>[s,i]).filter(([s])=>(s.lsn===lsn&&s.op!=='begin-redo')||s.draft?.lsn===lsn||s.generated?.includes(lsn))
  open('LSN '+lsn+' · '+recordName(r),`<p>${meaning}</p>${extra}${previousLink(r)}${pointers}${links.length?'<h3>Jump to a step</h3>':''}`+links.map(([s,i])=>button('go-'+i,number(i+1)+' · '+phases[s.phase]+' · '+s.title+icon('right',15),'link')).join(''),button('close','Close'),'Log inspector')
}
function revisit(i){
  if(!now().schedule[i])return
  const original=prior?.trace||trace
  const next=original.some(f=>f.setup)?original:[...writeFrames(config),...original]
  const step=next.findIndex(f=>f.event===i)
  if(step===-1)return
  prior=null
  trace=next
  modal.close()
  directory.close()
  go(step)
}
function showSchedule(){
  const f=now(),ops=f.schedule,ids=transactionIds(ops)
  const columns='grid-template-columns:30px repeat('+Math.max(1,ids.length)+',minmax(0,1fr)) minmax(78px,.9fr)'
  const head='<div class="op-head" style="'+columns+'"><i>#</i>'+(ids.map(txText).join('')||'<span>Operation</span>')+'<span>Record</span></div>'
  const rows=ops.map((r,i)=>{
    const state=operationState(f,i)
    const on=f.event===i||(r.lsn&&r.lsn===f.lsn)
    const label=r.unlogged||state==='Updating'?'No LSN':r.lsn?'LSN '+r.lsn:'Read only'
    const title=operationLabel(r)
    const cells=operationCells(ids,r,'op-cell')
    return '<button class="op-row'+(on?' current':'')+'" style="'+columns+'" data-do="event-'+i+'" aria-label="Revisit step '+(i+1)+' '+(r.tx?'T'+r.tx+' ':'')+title+'"><i>'+(i+1)+'</i>'+cells+'<span class="op-status '+state+'">'+label+'<small>'+(r.lsn?state:'No log')+'</small></span></button>'
  }).join('')
  open('Transaction schedule','<p>Each row is one operation in time order. Select it to pause the simulator at that point. Reads leave no WAL record.</p>'+
    (rows?'<div class="op-list" style="--txs:'+Math.max(1,ids.length)+'">'+head+rows+'</div>':'<p>No transaction ran before this crash.</p>')+
    '<p class="note">The schedule is a replay of the workload. Recovery uses only the surviving WAL, master record and disk pages.</p>',
    button('close','Close'),'Workload replay')
}
function showBuffered(lsn){
  const f=now(),r=f.buffer.find(x=>x.lsn===lsn)
  if(!r)return
  const pending=r.commit?'The transaction requested a commit. A crash before this record reaches disk will leave the transaction unfinished.':
    r.type==='END_CKPT'?'These table copies are still in memory. A crash now would discard the checkpoint.':
    r.type==='BEGIN_CKPT'?'The checkpoint has started. The master record will change only after the END record reaches disk.':
    r.type==='CLR'?'This reversal of LSN '+r.undo+' is still in memory. If the CLR reaches disk, restart can replay it and resume rollback at UndoNxtLSN '+r.undoNxtLSN+'.':
    r.page&&f.memory[r.page]?.latch?.lsn===lsn?'Page '+r.page+' already holds '+r.after+' under its X-latch. The next step sets pageLSN and lastLSN to '+lsn+' and releases the latch.':
    r.page?'Page '+r.page+' changed from '+r.before+' to '+r.after+' in memory. Its disk copy cannot advance to this version until LSN '+r.lsn+' is durable.':'This record is still volatile.'
  const index=f.schedule.findIndex(e=>e.lsn===r.lsn)
  open('LSN '+r.lsn+' · '+recordName(r),'<p>'+pending+'</p><div class="pairs"><span>'+(r.tx?'T'+r.tx:'System')+'</span><span>flushedLSN <b>'+(f.log.at(-1)?.lsn||0)+'</b></span></div>'+
    (r.type==='END_CKPT'?snapshotDetails(r)+button('row-'+r.begin,'BEGIN checkpoint · LSN '+r.begin+icon('right',16),'link'):'')+
    previousLink(r)+(r.prev?button('row-'+r.prev,'prevLSN · '+r.prev+icon('right',16),'link'):'')+
    (r.undoNxtLSN?button('row-'+r.undoNxtLSN,'UndoNxtLSN · '+r.undoNxtLSN+icon('right',16),'link'):'')+
    (index!==-1?button('event-'+index,'Revisit schedule step '+(index+1)+icon('right',16),'link'):''),
    button('close','Close')+(flushPoint(f)?button('flush','Flush log','primary'):''),'Log buffer · Volatile')
}
function experiments(){
  const example=records(scenario)
  open('Change the crash point',`<p>Choose the last operation and which page versions reached disk. Try different log flush points for the last commit in Basic recovery.</p>
   <label class="field">Crash immediately after<select id="cut">${example.map((r,i)=>opt(i+1,'LSN '+r.lsn+' · '+(r.tx?'T'+r.tx+' ':'')+recordName(r)+(r.page?' '+r.page:''),config.cutoff===i+1)).join('')}</select></label>
   <label id="pending-field" class="field" hidden>Durable log through<select id="hold"></select></label>
   <h3>Versions on disk</h3><div id="versions"></div>
   <p class="note">Each saved version must exist in the durable log. The checkpoint saves recovery tables in the log. Data pages can still be dirty.</p>`,
   button('default','Restore defaults')+button('run','Run experiment '+icon('play',14),'primary'),scenarios[scenario].name)
  const edited=pages.filter(p=>example.some(r=>r.page===p))
  function suffix(current){
    const enabled=scenario===0&&+$('cut').value===scenarios[0].rows.length
    $('pending-field').hidden=!enabled
    $('hold').innerHTML=(enabled?[2,1,0]:[0]).map(n=>opt(n,'LSN '+example.at(-1-n).lsn+' · '+n+' buffered',n===current)).join('')
  }
  function fields(saved){
    const c=setup(scenario,+$('cut').value,saved,+$('hold').value)
    $('versions').innerHTML=edited.map(p=>`<label class="field"><span>${pageText(p)} Page ${p}</span><select id="saved-${p}">${c.options[p].map(n=>opt(n,(n?'LSN '+n:'Original')+' · value '+pageVersion(c.log,p,n).value,n===c.disk[p].lsn)).join('')}</select></label>`).join('')
  }
  suffix(config.pending)
  fields(Object.fromEntries(pages.map(p=>[p,config.disk[p].lsn])))
  $('cut').onchange=()=>{suffix(config.pending);fields(scenarios[scenario].disk)}
  $('hold').onchange=()=>fields(Object.fromEntries(edited.map(p=>[p,+$('saved-'+p).value])))
}
$('scenario').onclick=()=>open('Choose a scenario',scenarios.map((s,i)=>button('case-'+i,
  `<div><b>${s.name}</b><p>${s.detail}</p></div>${scenario===i?icon('check'):icon('right')}`,
  'choice'+(scenario===i?' chosen':''))).join(''),'','Examples')
$('settings').onclick=experiments
$('guide').onclick=guide
document.querySelector('aside').onclick=e=>{
  const help=e.target.closest('[data-help]'),row=e.target.closest('[data-lsn]')
  if(help){
    const [title,...more]=tips[help.dataset.help]
    open(title,more.map(v=>'<p>'+v+'</p>').join(''),button('close','Got it','primary'),'Reference')
  }
  if(row)entry(+row.dataset.lsn)
  const item=e.target.closest('[data-item]')
  if(item)selectDevice(item.dataset.item)
}
modal.onclick=e=>{
  const id=e.target.closest('[data-device]')?.dataset.device
  if(id){selectDevice(id);return}
  const action=e.target.closest('[data-do]')?.dataset.do
  if(!action){
    const b=modal.getBoundingClientRect()
    if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)modal.close()
    return
  }
  if(action.startsWith('event-')){revisit(+action.slice(6));return}
  if(action==='watch-checkpoint'){
    modal.close();directory.close()
    watchWrites('checkpoint')
    return
  }
  if(action==='flush'){flushPending();return}
  if(action.startsWith('read-')){insertEvents(readPage(now(),action.slice(5)));return}
  if(action.startsWith('item-')){selectDevice(action.slice(5));return}
  if(action.startsWith('page-')){inspect(action.slice(5));return}
  if(action.startsWith('row-')){entry(+action.slice(4));return}
  if(['run','default'].includes(action))directory.close()
  if(action==='run')resetRun(setup(scenario,+$('cut').value,Object.fromEntries(pages.filter(p=>$('saved-'+p)).map(p=>[p,+$('saved-'+p).value])),+$('hold').value))
  if(action==='default')resetRun(setup(scenario))
  if(action.startsWith('case-')){
    directory.close()
    resetRun(setup(+action.slice(5)))
  }
  if(action.startsWith('go-')){directory.close();go(+action.slice(3))}
  modal.close()
}
directory.addEventListener('keydown',e=>{
  if(e.target.matches('tr[tabindex]')&&['Enter',' '].includes(e.key)){e.preventDefault();e.target.click()}
})
window.addEventListener('keydown',e=>{
  if(modal.open||directory.open||e.altKey||e.ctrlKey||e.metaKey||e.target.tagName==='SELECT')return
  if(e.key===' '&&e.target.tagName==='BUTTON'&&e.target.matches(':focus-visible'))return
  const command={r:()=>go(at),R:()=>go(at),s:showSchedule,S:showSchedule,'[':()=>selectDevice('older'),']':()=>selectDevice('newer'),ArrowLeft:()=>go(at-1),ArrowRight:()=>go(at+1),Home:()=>go(0),End:()=>go(trace.length-1),' ':toggle,'?':guide}[e.key]
  if(command){e.preventDefault();command()}
})
document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()})
$('registers').onclick=e=>{
  const b=e.target.closest('button')
  if(b)selectDevice(b.dataset.do.slice(5))
}
$('read-step').onclick=()=>{
  const expanded=$('read-step').getAttribute('aria-expanded')!=='true'
  $('read-step').setAttribute('aria-expanded',String(expanded))
  $('read-step').textContent=expanded?'Collapse':'Explain'
}
const board=createBoard(selectDevice,icon)
const motion=createMotion(board)
motion.speed(speed)
render()

function snapshotDetails(record){
  const txs=Object.entries(record.tt),dirty=Object.entries(record.dpt)
  const savedRow=(id,cells)=>button('item-saved-'+id,cells.map(v=>'<span>'+v+'</span>').join('')+icon('right',14),'saved-row')
  return (record.early?'<p class="snapshot-note">Copied after BEGIN_CKPT at '+record.begin+'. T2 was at 20. Its write to C at 40 came later.</p>':'')+
    '<div class="checkpoint-tables"><section><h3>Transaction table <small>TT</small></h3>'+
    '<div class="saved-head"><span>Tx</span><span>State</span><span>lastLSN</span><span>UndoNxtLSN</span></div>'+
    (txs.map(([id,t])=>savedRow('tt-'+id,[txText(id),t.state,t.last,t.undoNxtLSN])).join('')||'<p>No open transactions</p>')+
    '</section><section><h3>Dirty page table <small>DPT</small></h3>'+
    '<div class="saved-head"><span>Page</span><span>recLSN</span></div>'+
    (dirty.map(([p,n])=>savedRow('dpt-'+p,[p,n])).join('')||'<p>No dirty pages</p>')+
    '</section></div><p class="snapshot-note">Select a saved entry to inspect its log record or compare it with memory.</p>'
}
function selectDevice(id){
  stop()
  if(id==='older'||id==='newer'){board.scrollLog(id==='older'?-1:1);return}
  if(id==='schedule'){showSchedule();return}
  if(id.startsWith('event-')){revisit(+id.slice(6));return}
  if(id.startsWith('buffered-')){showBuffered(+id.slice(9));return}
  if(id.startsWith('page-')){inspect(id.slice(5));return}
  if(id.startsWith('lsn-')){entry(+id.slice(4));return}
  if(id==='log'){
    open('Log buffer and WAL file',logDetails(now()),button('close','Close'),'All log records')
    return
  }
  const f=now(),cp=f.log.find(r=>r.type==='END_CKPT')
  const row=(lsn,label)=>button('row-'+lsn,label+icon('right',16),'link')
  const room=['disk','master','snapshot'].includes(id)?'Disk · Persistent':'Memory · Volatile'
  const detail=(title,content,action=button('close','Close'))=>open(title,content,action,room)
  if(id==='draft'&&f.draft){
    const r=f.draft
    detail('Draft CLR '+r.lsn+' · T'+r.tx,
      '<p><b>prevLSN '+r.prev+'</b> comes from T'+r.tx+'’s lastLSN. It links this CLR to the previous record in the transaction.</p>'+
      '<p><b>UndoNxtLSN '+(r.undoNxtLSN??'is pending')+'</b> comes from UPDATE '+r.undo+'’s prevLSN. '+
      (r.undoNxtLSN===0?'Zero ends this transaction’s rollback.':'It tells Undo where to resume after this reversal.')+'</p>'+
      '<p>This draft is outside the WAL. A crash here leaves the original UPDATE to undo again.</p>'+
      row(r.prev,'Previous transaction record · '+r.prev)+row(r.undo,'Update being undone · '+r.undo))
    return
  }
  if(id.startsWith('merge-')&&f.merge){
    const [,kind,k]=id.split('-')
    const isTT=kind==='tt',name=isTT?'T'+k:'Page '+k
    const {scan,saved}=f.merge
    const a=scan[kind][k],b=saved[kind][k]
    const value=v=>v==null?'—':isTT?v.last+' / '+v.undoNxtLSN:v
    const rule=isTT?(a?
      (b&&a.undoNxtLSN!==b.undoNxtLSN?'Keep the scanned row. Copying the saved pointer would start Undo at '+b.undoNxtLSN+' and skip '+a.undoNxtLSN+'.':'The scan already has this transaction. Keep the whole row, including both pointers.'):
      'The scan missed this transaction. Insert the checkpoint row.'):
      (b?'Copy the saved recLSN, even if the scan has a different value.':'The snapshot missed this page. Keep its scanned recLSN.')
    open(name+' · Merge decision','<p>'+rule+'</p><h3>'+(isTT?'lastLSN / UndoNxtLSN':'recLSN')+'</h3>'+
      '<div class="pairs">'+[['Scan',a],['Saved',b],['Result',f[kind][k]]].map(([label,v])=>'<span>'+label+' <b>'+value(v)+'</b></span>').join('')+'</div>'+
      (b?button('item-saved-'+kind+'-'+k,'Inspect saved entry'+icon('right',16),'link'):'')+
      button('item-'+kind+'-'+k,'Inspect merged entry'+icon('right',16),'link'),button('close','Close'),'Figure 10 · END_CKPT '+f.lsn)
    return
  }
  if(id.startsWith('pending-')){
    const lsn=+id.split('-')[1]
    const r=f.log.find(r=>r.lsn===lsn)
    const order=Object.values(f.work).sort((a,b)=>b-a)
    detail('ToUndo · LSN '+lsn,'<p>T'+r.tx+' has a pending '+r.type+' record. '+
      (order[0]===lsn?'It is the largest pending LSN, so Undo visits it next.':'Undo visits LSN '+order[0]+' first.')+
      '</p><h3>Pending records</h3>'+order.map(n=>row(n,'LSN '+n+(n===lsn?' · selected':''))).join(''))
    return
  }
  if(/^(saved-)?(tt|dpt)-/.test(id)){
    const saved=id.startsWith('saved-'),[kind,k]=id.replace('saved-','').split('-')
    const source=saved?(cp||f.buffer.find(r=>r.type==='END_CKPT')):f
    if(!source)return
    const tx=kind==='tt',t=source[kind][k],n=tx?t.last:t
    const label=tx?'T'+k:'Page '+k,field=tx?'lastLSN':'recLSN'
    const raised=!tx&&!saved&&n===f.disk[k].lsn+1
    const state=tx?t.state+' · '+stateName(t)+(t.pending?' · Commit pending':''):raised?'Redo lower bound':'Possibly dirty'
    const heading=(tx?'Transaction table':'Dirty page table')+' · '+label
    const where=saved?(cp?'WAL file':'Log buffer')+' · END_CKPT at LSN '+source.lsn:room
    const initializing=tx&&!saved&&f.op==='register'&&+k===f.tx
    const linking=tx&&!saved&&f.op==='copy-prev'&&+k===f.tx
    const message=linking?'Record '+f.lsn+' now holds '+n+' in prevLSN. The transaction table still points to '+n+' until the next step advances lastLSN to '+f.lsn+'.':
      initializing?'This is a temporary pointer. Analysis reads prevLSN from record '+n+' itself and initializes UndoNxtLSN to '+t.undoNxtLSN+' before processing the record type.':
      tx?'The latest record for '+label+(saved?' at capture was ':' is ')+n+'. '+(t.undoNxtLSN?'If rollback is required, visit LSN '+t.undoNxtLSN+' next.':'Zero means that rollback has no more work.'):
      saved?'The checkpoint recorded '+n+' as the lower bound for changes to '+k+'.':pageBound(f,k)
    const links=!tx&&!saved&&pendingBound(f,k)?'':raised?row(n-1,'Open disk pageLSN · LSN '+(n-1)):row(n,(f.buffer.some(r=>r.lsn===n)?'Buffered ':'Open ')+field+' · LSN '+n)+
      (tx&&t.undoNxtLSN?row(t.undoNxtLSN,'Open UndoNxtLSN · LSN '+t.undoNxtLSN):'')
    const live=f[kind][k],other=cp?.[kind][k]
    const compare=saved?live:other
    const sourceLabel=saved?'Current memory':'Checkpoint copy'
    const compareLink=compare?button('item-'+(saved?'':'saved-')+kind+'-'+k,sourceLabel+' · '+field+' '+(compare.last??compare)+(tx?' · UndoNxtLSN '+compare.undoNxtLSN:'')+icon('right',16),'link'):'<p>'+sourceLabel+' has no entry for '+label+'.</p>'
    open(heading,'<div class="pairs"><span>'+state+'</span><span>'+field+' <b>'+n+'</b></span>'+(tx?'<span>UndoNxtLSN <b>'+t.undoNxtLSN+'</b></span>':'')+'</div><p>'+message+'</p>'+
      links+(tx?'':button('page-'+k,'Compare memory and disk for page '+k+icon('right',16),'link'))+
      (cp||saved?'<h3>'+sourceLabel+'</h3>'+compareLink:'')+
      (saved?row(source.lsn,'View both tables in END_CKPT · LSN '+source.lsn):''),button('close','Close'),where)
    return
  }
  if(id==='memory'||id==='disk'){
    const store=id==='memory'?'Buffer pool':'Data pages'
    const inMemory=id==='memory'
    const explanation=inMemory?'Three frames hold temporary copies. A dirty page is newer than its disk copy. The first page in LRU order is the next candidate for replacement.':
      'Disk holds all six pages, including every page in the buffer pool. Reading a page makes a copy and keeps the disk page in place.'
    const order=inMemory?'<h3>Least to most recently used</h3><p>'+(f.lru.join(' → ')||'No cached pages')+'</p>':''
    detail(store,'<p>'+explanation+'</p>'+order+(inMemory?f.slots:pages).map((p,i)=>{
      if(!p)return '<p class="empty-frame">Frame '+(i+1)+' · Free</p>'
      const v=f[id][p]
      const state=inMemory?(v.latch?'X-latched':v.lsn!==f.disk[p].lsn?'Dirty':'Clean'):(f.memory[p]?'Frame '+(f.slots.indexOf(p)+1):'Disk only')
      return button('page-'+p,(inMemory?'Frame '+(i+1)+' · ':'')+p+' = '+v.value+' · LSN '+v.lsn+' · '+state+icon('right',16),'link')
    }).join(''))
    return
  }
  if(id==='master'){
    const first=f.log[0],example=checkpointScenario()
    const end=records(example).find(r=>r.type==='END_CKPT')
    const reason=cp?'The checkpoint is on disk. The master pointer still awaits publication.':
      f.log.some(r=>r.type==='BEGIN_CKPT')?'A checkpoint began, but its END record has not reached disk.':'This example has no completed checkpoint yet.'
    detail('Master record','<p>The master record stores one pointer to the <b>BEGIN_CKPT</b> of the last published checkpoint. Analysis follows it and scans forward in the WAL.</p>'+
      (f.master?'<h3>Start Analysis at LSN '+f.master+'</h3>'+row(f.master,'BEGIN_CHECKPOINT · LSN '+f.master):
        '<h3>No checkpoint pointer</h3><p>'+reason+(first?' Analysis starts at LSN '+first.lsn+', the first saved record.':' There is no saved log record to scan yet.')+'</p>'+
          (first?row(first.lsn,'First saved record · LSN '+first.lsn):''))+
      (cp?'<h3>Table snapshots in the WAL</h3><p>The transaction table and dirty page table are inside the END_CKPT log record.</p>'+row(cp.lsn,'END_CKPT · LSN '+cp.lsn+' · View both tables'):'')+
      '<h3>Watch the pointer change</h3><p>In '+scenarios[example].name+', BEGIN is at '+end.begin+'. Once END at '+end.lsn+' is safe on disk, the master record points back to '+end.begin+'. The walkthrough pauses there.</p>',
      button('close','Close')+button('watch-checkpoint',icon('play',14)+'Watch checkpoint','primary'))
    return
  }
  if(id==='snapshot'){
    const end=cp||f.buffer.find(r=>r.type==='END_CKPT')
    if(end)return entry(end.lsn)
    detail('Checkpoint snapshot','<p>No END_CKPT record has reached the WAL. It will contain a copy of the transaction table and the dirty page table.</p>',
      button('watch-checkpoint','Watch checkpoint','primary'))
    return
  }
  if(id==='buffer'){
    const last=f.log.at(-1)?.lsn||0
    const buffered=f.buffer.map(r=>row(r.lsn,'LSN '+r.lsn+' · '+(r.tx?'T'+r.tx+' ':'')+recordName(r)+(r.page?' '+r.page+' '+r.before+' → '+r.after:''))).join('')
    detail('Log buffer','<p>Records wait here in LSN order. An edit must finish and release its latch before the page can flush. WAL also requires flushedLSN ≥ pageLSN.</p>'+
      '<h3>'+(buffered?'Waiting to flush · '+f.buffer.length+' / '+logCapacity:f.phase===1?'Lost in crash':'No pending records')+'</h3>'+buffered+
      '<p>'+(f.phase===1?'The in-memory flushedLSN is gone. On restart, read the end of the durable log.':'flushedLSN is '+last+'. '+(last?'This is the last record that reached disk.':'The WAL file is still empty.'))+'</p>'+
      (last?row(last,'Latest durable record · LSN '+last):'')+
      '<h3>Try a batch flush</h3><p>Use Watch writes to see records accumulate. A flush saves records in order. It does not write the data pages.</p>',
      button('close','Close')+(flushPoint(f)?button('flush','Flush log','primary'):''))
    return
  }
  if(id==='work'){
    const pending=Object.entries(f.work).sort((a,b)=>b[1]-a[1])
    detail('ToUndo','<p>Undo keeps one pending log number for each transaction it still needs to roll back. It visits the largest number first. A compensation record points past work that is already undone.</p>'+
      (pending.length?pending.map(([tx,n],i)=>row(n,(i?'Later':'Next')+' · T'+tx+' · LSN '+n)).join(''):'<h3>Empty</h3><p>No undo steps are currently queued.</p>'))
    return
  }
  if(id==='tt'||id==='dpt'){
    const [title,...help]=tips[id]
    const values=Object.entries(id==='tt'?f.tt:f.dpt)
    detail(title,help.map(s=>'<p>'+s+'</p>').join('')+'<h3>Current entries</h3>'+
      (values.map(([k,t])=>{
        const n=t.last??t
        const label=id==='tt'?'T'+k+' · '+t.state+' · lastLSN '+n+' · UndoNxtLSN '+t.undoNxtLSN:'Page '+k+' · recLSN '+n
        return button('item-'+id+'-'+k,label+(f.buffer.some(r=>r.lsn===n)?' · buffered':'')+icon('right',16),'link')
      }).join('')||'<p>'+(f.phase===1?'Lost in the crash. Analysis will rebuild this table.':'No entries.')+'</p>'))
  }
}
