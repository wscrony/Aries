import {capacity, logCapacity, operationState, pages} from './engine.js'

const $=id=>document.getElementById(id)
const tx=id=>id?'<span class="tx t'+id+'">T'+id+'</span>':'—'
const none=text=>'<p class="no-entries">'+text+'</p>'
const key=(id,content,style='',label='')=>'<button class="'+style+'" data-device="'+id+'"'+(label?' aria-label="'+label+'" title="'+label+'"':'')+'>'+content+'</button>'
const badge=(p,active)=>'<span class="letter'+(active?' cached':'')+'">'+p+'</span>'
const row=(id,style,label,html,r={})=>`<button class="line ${style}" data-device="${id}" aria-label="${label}"${r.lsn?' data-record="'+r.lsn+'"':''}${r.page?' data-pg="'+r.page+'"':''}>${html}</button>`
const cols=names=>names.map(n=>'<span>'+n+'</span>').join('')
export const stateName=t=>t.state==='P'?'Prepared':'Unprepared'
export const recordName=r=>r.commit?'END · commit':r.type==='CLR'?'CLR ↪ '+r.undoNxtLSN:r.type
const all=(q,fn)=>document.querySelectorAll(q).forEach(fn)

// Scroll within the log or workload only. An automatic step should never
// move the entire document, especially on a small screen.
function reveal(list,el){
  if(!el)return
  const top=el.offsetTop
  if(top<list.scrollTop)list.scrollTop=top
  else if(top+el.offsetHeight>list.scrollTop+list.clientHeight)
    list.scrollTop=top+el.offsetHeight-list.clientHeight
}

function registers(f){
  const pending=Object.values(f.work).sort((a,b)=>b-a)
  const cp=f.log.find(r=>r.type==='END_CKPT')
  $('ram-meta').innerHTML=key('buffer','flushedLSN <b>'+(f.phase===1?'—':f.log.at(-1)?.lsn||0)+'</b>')+
    '<div class="linked">'+key('work','ToUndo'+(pending.length?'':' <b>∅</b>'))+
    pending.map(n=>key('pending-'+n,n,'tag','Inspect ToUndo LSN '+n)).join('')+'</div>'
  const saved=cp?'<span class="table-key">TT</span>'+Object.entries(cp.tt).map(([id,t])=>key('saved-tt-'+id,'T'+id+'·'+t.last,'tag','END_CKPT '+cp.lsn+' · Transaction table · T'+id+' lastLSN '+t.last)).join('')+
    '<span class="table-key">DPT</span>'+Object.entries(cp.dpt).map(([p,n])=>key('saved-dpt-'+p,p+'·'+n,'tag','END_CKPT '+cp.lsn+' · Dirty page table · Page '+p+' recLSN '+n)).join(''):''
  const pointer=f.master?'LSN '+f.master:cp?'Pending':f.log.some(r=>r.type==='BEGIN_CKPT')?'In progress':'Not set yet'
  const start=cp?'END_CKPT <b>LSN '+cp.lsn+'</b>':f.log.length?'Scan from <b>LSN '+f.log[0].lsn+'</b>':'WAL empty'
  $('disk-meta').innerHTML=key('master','Master record <b>'+pointer+'</b>',f.op==='publish'||f.op==='master'?'on':'')+
    '<div class="linked">'+key(cp||!f.log.length?'snapshot':'lsn-'+f.log[0].lsn,start,f.op==='checkpoint'?'on':'')+saved+'</div>'
}

function record(f,r,ram){
  const added=f.flushed?.includes(r.lsn)||f.generated?.includes(r.lsn)
  const style='log-line'+(added?' added':r.lsn===f.lsn?' on':'')
  const end=r.type==='END_CKPT'
  const nt=end?Object.keys(r.tt).length:0,nd=end?Object.keys(r.dpt).length:0
  const change=r.page?r.before+'<span class="arrow">→</span>'+r.after:'—'
  const label='LSN '+r.lsn+', '+(r.tx?'T'+r.tx+' ':'')+r.type+(r.commit?' commit':r.type==='CLR'?', UndoNxtLSN '+r.undoNxtLSN:'')+(r.page?' page '+r.page+' from '+r.before+' to '+r.after:'')+
    (end?', transaction table with '+nt+' entries and dirty page table with '+nd+' entries':', previous LSN '+(r.prev||'none'))+(ram?', in memory':', saved on disk')
  const payload=end?
    '<span class="checkpoint-data"><span>TT · '+nt+'</span><span>DPT · '+nd+'</span><i aria-hidden="true">›</i></span>':
    '<span>'+(r.page||'—')+'</span><span>'+change+'</span><span class="prev-lsn">'+(r.prev||(f.draft?.undo===r.lsn?'0':'—'))+'</span>'
  return row((ram?'buffered-':'lsn-')+r.lsn,style,label,
    '<b>'+r.lsn+'</b><span>'+tx(r.tx)+'</span><span class="kind '+r.type+(r.commit?' commit':'')+'">'+recordName(r)+'</span>'+payload,r)
}

// Reuse the very same rows and handlers when showing both logs in full.
const fields=['LSN','Tx','Type','Page','Change','prevLSN']
export function logDetails(f){
  function section(title,list,ram){
    const empty=ram?(f.phase===1?'Cleared by the crash':'No pending records'):'No durable records yet'
    return '<section class="device '+(ram?'memory':'disk')+'"><h3>'+title+' · '+list.length+(ram?' pending':' saved')+'</h3>'+
      '<div class="col-head log-line">'+cols(fields)+'</div>'+
      (list.map((r,i)=>(!ram&&i===f.cut?'<div class="restart-marker">After restart</div>':'')+record(f,r,ram)).join('')||none(empty))+'</section>'
  }
  return '<p>Select a record to follow its links. A crash discards only the records still in the log buffer.</p>'+
    section('Log buffer',f.buffer,true)+section('WAL file',f.log,false)
}

function navigation(){
  const list=$('wal')
  const max=list.scrollHeight-list.clientHeight
  $('browse').hidden=max<2
  $('browse').firstElementChild.disabled=list.scrollTop<1
  $('browse').lastElementChild.disabled=list.scrollTop>=max-1
}

function records(f,at,decision){
  const n=f.buffer.length
  const meter='<i class="meter" aria-hidden="true">'+Array.from({length:logCapacity},(_,i)=>'<i class="'+(i<n?'used':'')+'"></i>').join('')+'</i>'
  $('buffer-size').innerHTML=key('buffer',meter+(f.phase===1?'Cleared':n+' / '+logCapacity+' pending'),n?'pending':'')
  $('wal-size').innerHTML=key('log',f.log.length+' saved','durable')
  const lost=f.lost||[]
  const empty=f.phase===1?(lost.length?'Lost in crash · LSN '+lost.join(', '):'Cleared by the crash'):f.flushed?'Saved LSN '+f.flushed.join(', ')+' to disk':'No pending records'
  $('volatile-log').innerHTML=f.buffer.map(r=>record(f,r,true)).join('')||none(empty)
  const list=$('wal'),old=list.scrollTop
  list.innerHTML=f.log.map(r=>record(f,r,false)).join('')||none('No durable records yet')
  list.scrollTop=at&&f.phase!==1?old:0
  const start=f.op==='begin-undo'&&decision?.lsn
  const target=start?list.querySelector('[data-record="'+start+'"]'):list.querySelector('.added:last-child')||list.querySelector('.on')
  reveal(list,target||(!at?list.lastElementChild:null))
  navigation()
}

function copies(f){
  $('frame-count').textContent=f.lru.length+' / '+capacity+' frames'
  $('disk-count').textContent=pages.length+' pages'
  function page(p,i,ram){
    if(!p)return '<div class="line page-line free"><span>—</span><span>—</span><span>—</span><span>Free</span></div>'
    const {value,lsn}=ram?f.memory[p]:f.disk[p]
    const cached=!!f.memory[p],dirty=ram&&lsn!==f.disk[p].lsn
    const latched=ram&&f.memory[p].latch
    const state=ram?latched?'X-latch':dirty?'Dirty':'Clean':cached?'Frame '+(f.slots.indexOf(p)+1):'—'
    const label=(ram?'Frame '+(i+1):'Disk')+', page '+p+', value '+value+', pageLSN '+lsn+', '+(state==='—'?'disk only':state)
    const selected=f.page===p||(!ram&&f.written?.includes(p))
    return row('page-'+p,'page-line'+(selected?' on':''),label,
      '<span>'+badge(p,cached)+'</span><b>'+value+'</b><span class="page-lsn">'+lsn+'</span><span class="'+(ram?latched?'latched':dirty?'dirty':'clean':'residency')+'">'+state+'</span>',{page:p})
  }
  $('frames').innerHTML=f.slots.map((p,i)=>page(p,i,true)).join('')
  $('disk-pages').innerHTML=pages.map((p,i)=>page(p,i,false)).join('')
}

function recoveryTables(f){
  const empty=f.phase===1?'Cleared':'No entries'
  $('live-tx').innerHTML=Object.entries(f.tt).map(([id,t])=>row('tt-'+id,'tt-line'+(+id===f.tx?' on':''),
    'T'+id+', '+stateName(t)+', lastLSN '+t.last+', UndoNxtLSN '+t.undoNxtLSN,
    '<span>'+tx(id)+'</span><span class="status '+t.state+'" title="'+stateName(t)+'">'+t.state+'</span><span class="last">'+t.last+'</span><span class="undo-nxt">'+t.undoNxtLSN+'</span>',
    {lsn:t.last})).join('')||none(empty)
  $('live-dirty').innerHTML=pages.filter(p=>f.dpt[p]).map(p=>row('dpt-'+p,'dirty-line'+(f.page===p?' on':''),
    'Page '+p+', recLSN '+f.dpt[p],'<span>'+badge(p,!!f.memory[p])+'</span><span>'+f.dpt[p]+'</span>',
    {lsn:f.dpt[p],page:p})).join('')||none(empty)
}

export function operationLabel(r){
  if(r.op==='BEGIN_CKPT')return 'Begin checkpoint'
  if(r.op==='END_CKPT')return 'End checkpoint'
  if(r.op==='R')return 'Read '+r.page
  if(r.op==='W')return 'Write '+r.page+' = '+r.after
  return r.op==='C'?'Commit':r.op==='P'?'Prepare':'Rollback'
}
export const transactionIds=ops=>[...new Set(ops.map(op=>op.tx).filter(Boolean))].sort()
export function operationCells(ids,r,cls){
  const title=operationLabel(r)
  if(!r.tx)return '<span class="'+cls+' checkpoint-event" style="grid-column:span '+Math.max(1,ids.length)+'">'+title+'</span>'
  return ids.map(id=>id===r.tx?'<span class="'+cls+' t'+id+'">'+title+'</span>':'<span></span>').join('')
}
// A merge row compares two inputs captured before the merge, then the
// actual output. Source selection follows the field's rule even on ties.
export function mergeTable(f){
  const {scan,saved}=f.merge
  function section(kind,title){
    const tx=kind==='tt'
    const val=v=>tx?v?.last:v
    const keys=Object.keys(f[kind]).sort()
    return '<div class="merge-header"><span>'+title+'</span><span>Scan</span><span>Saved</span><span>Result</span></div>'+
      keys.map(k=>{
        const a=val(scan[kind][k]),b=val(saved[kind][k]),out=val(f[kind][k])
        const source=(tx?a!==undefined:b===undefined)?'scan':'saved'
        const name=tx?'T'+k:k
        const cell=(n,origin)=>'<span class="'+(origin===source?'chosen':n==null?'absent':n!==out?'unused':'')+'">'+(n??'—')+'</span>'
        return key('merge-'+kind+'-'+k,'<span>'+name+'</span>'+cell(a,'scan')+cell(b,'saved')+'<b>'+out+'</b>',
          'merge-row from-'+source,name+' · '+title+' · scan '+(a??'absent')+', saved '+(b??'absent')+', use '+out+' from '+source)
      }).join('')
  }
  return section('tt','TT · lastLSN')+section('dpt','DPT · recLSN')
}
function scanPath(f){
  if(f.phase!==3||!f.scanStart)return ''
  const buttons=f.log.slice(0,f.cut).map(({lsn})=>{
    const state=lsn<f.scanStart?'excluded':lsn===f.lsn?'cursor':lsn<f.lsn?'passed':''
    const note={excluded:'before Redo start',cursor:'current record',passed:'already scanned','':'ahead'}[state]
    return key('lsn-'+lsn,lsn,state,'LSN '+lsn+', '+note)
  })
  return '<div class="scan-path" role="group" aria-label="Forward WAL scan"><span>WAL →</span>'+buttons.join('')+'</div>'
}
function clrTable({routes,saved,clr,active}){
  const {lsn,tx,undo,page,before,after,undoNxtLSN}=clr
  const head=saved?['Saved CLR '+lsn,'Transaction table · T'+tx]:['Copy from','Draft CLR '+lsn]
  const rows=routes.map((r,i)=>{
    const ready=r.result!==undefined
    const state=saved?'saved':i===active?'current':ready?'filled':'pending'
    const source=key(saved?'lsn-'+lsn:r.device,'<span>'+r.from+'</span><b>'+r.value+'</b>','clr-from')
    const prior=saved?'<small>'+r.old+' → </small>':''
    const value='<b id="'+(i?'clr-next':'clr-prev')+'">'+(ready?r.result:'—')+'</b>'
    const dest=key(saved?'tt-'+tx:'draft','<span>'+r.to+'</span><div>'+prior+value+'</div>','clr-to')
    return '<div class="clr-route '+state+'">'+source+'<i aria-hidden="true">→</i>'+dest+'</div>'
  }).join('')
  const footer=saved?['T'+tx+' · ToUndo',undo+' → '+(undoNxtLSN||'Done')]:['Undo UPDATE '+undo,page+' · '+before+' → '+after]
  return '<div class="clr-head"><span>'+head[0]+'</span><span>'+head[1]+'</span></div>'+rows+
    key(saved?'work':'lsn-'+undo,'<span>'+footer[0]+'</span><b>'+footer[1]+'</b>','decision-result')
}
export function decisionTable(d){
  if(d.kind==='clr')return clrTable(d)
  const {rows,kind,lsn}=d
  const min=kind==='min',test=kind==='test'
  if(!rows.length)return '<div class="decision-empty"><b>'+(min?'DPT is empty':'ToUndo is empty')+
    '</b><span>'+(min?'No starting LSN. Skip Redo.':'No unprepared changes to undo.')+'</span></div>'
  const header=test?['Condition','Values','Pass?']:
    [min?'Page':'Tx',min?'recLSN':'UndoNxtLSN',min?'Minimum so far':'Maximum so far']
  const scale=test?1:Math.max(...rows.map(row=>row.value))
  const body=rows.map(r=>{
    if(test){
      const status=r.pass===null?'unused':r.pass?'yes':'no'
      return key(r.device,'<span>'+r.label+'</span><span>'+r.value+'</span><b>'+(r.pass===null?'—':r.pass?'Yes':'No')+'</b>',
        'decision-row '+status)
    }
    const change=r.before===null?'Start '+r.best:r.before===r.best?'Keep '+r.best:r.before+' → '+r.best
    return key(r.device,'<span>'+r.label+'</span><span><b>'+r.value+'</b><i style="--fraction:'+r.value/scale+'"></i></span><span>'+change+'</span>',
      'decision-row'+(r.value===lsn?' winner':''))
  }).join('')
  const formula=test?d.result:kind+'('+rows.map(r=>r.value).join(', ')+')'
  return '<div class="decision-head">'+cols(header)+'</div><div class="decision-rows">'+body+'</div>'+
    key('lsn-'+lsn,'<span>'+formula+'</span><b>'+d.action+' LSN '+lsn+' ›</b>','decision-result')
}
function workload(f,at,decision){
  const title=f.merge?'Checkpoint merge':decision?.title
  $('workload').classList.toggle('merging',!!f.merge)
  $('workload').classList.toggle('deciding',!!decision)
  $('workload').setAttribute('aria-label',title||'Workload replay')
  $('merge-view').hidden=!f.merge
  $('merge-view').innerHTML=f.merge?mergeTable(f):''
  $('decision-view').hidden=!decision
  $('decision-view').className=decision?.kind||''
  $('decision-view').innerHTML=decision?scanPath(f)+decisionTable(decision):''
  const cursor=$('decision-view').querySelector('.cursor')
  if(cursor){
    const path=cursor.parentElement
    path.scrollLeft=Math.max(0,cursor.offsetLeft+cursor.offsetWidth+12-path.clientWidth)
  }
  $('schedule-grid').hidden=!!title
  $('schedule-title').textContent=title||'Transaction schedule'
  $('schedule').title='Open full transaction schedule (S)'
  const ids=transactionIds(f.schedule)
  $('workload').classList.toggle('with-checkpoint',f.schedule.some(op=>!op.tx))
  $('workload').style.setProperty('--txs',Math.max(ids.length,1))
  $('ops-count').textContent=title?'Schedule':f.schedule.length>9?f.schedule.length+' ops':''
  $('event-head').innerHTML='<span>#</span>'+(ids.map(tx).join('')||'<span>Operation</span>')+'<span>LSN</span>'
  const list=$('events'),old=list.scrollTop
  list.innerHTML=f.schedule.map((r,i)=>{
    const op=operationLabel(r)
    const state=operationState(f,i)
    const current=f.event===i||(r.lsn&&f.lsn===r.lsn)
    const label='Step '+(i+1)+', '+(r.tx?'T'+r.tx+' ':'')+op+(r.unlogged?', unlogged':r.lsn?', LSN '+r.lsn+' '+state:', no log record')
    const cells=operationCells(ids,r,'operation')
    const record=r.lsn&&!r.unlogged?'<span class="record-state" title="'+state+'">'+(state==='Updating'?'…':r.lsn)+'</span>':'<span class="read-only">—</span>'
    return row('event-'+i,'event-line '+state+(current?' on':''),label,'<span>'+(i+1)+'</span>'+cells+record,r)
  }).join('')||none('No operations')
  list.scrollTop=at?old:0
  reveal(list,list.querySelector('.on'))
}

export function createBoard(activate,icon){
  const board=$('board')
  all('.log-head',el=>{
    el.classList.add('col-head','log-line')
    el.innerHTML=cols(fields)
  })
  all('.page-head',el=>{
    el.classList.add('col-head','page-line')
    el.innerHTML=cols(['Page','Value','pageLSN',el.closest('#ram')?'State':'Cache'])
  })
  $('browse').firstElementChild.innerHTML=icon('menu',17)
  $('browse').lastElementChild.innerHTML=icon('menu',17)
  $('wal').addEventListener('scroll',navigation)
  new ResizeObserver(navigation).observe($('wal'))
  $('open-log').innerHTML=icon('focus',16)
  $('schedule').innerHTML=icon('timeline',20)+'<span id="schedule-title">Transaction schedule</span><span id="ops-count"></span>'+icon('focus',16)
  board.addEventListener('click',e=>{
    const control=e.target.closest('[data-device]')
    if(control)activate(control.dataset.device)
  })
  // Pair an exact log number with the rows that reference it. Page rows
  // instead show all appearances of the page across the two stores.
  function highlight(target){
    board.querySelectorAll('.related').forEach(el=>el.classList.remove('related'))
    const el=target?.closest('.line')
    if(!el)return
    const {record,pg}=el.dataset
    const query=record?'[data-record="'+record+'"]':pg?'[data-pg="'+pg+'"]':null
    if(query)board.querySelectorAll(query).forEach(v=>{if(v!==el)v.classList.add('related')})
    if(record&&pg)board.querySelectorAll('.page-line[data-pg="'+pg+'"]').forEach(v=>v.classList.add('related'))
  }
  board.addEventListener('pointerover',e=>highlight(e.target))
  board.addEventListener('pointerleave',()=>highlight(null))
  board.addEventListener('focusin',e=>highlight(e.target))
  board.addEventListener('focusout',()=>highlight(null))
  return {
    show(f,at,decision){
      registers(f)
      records(f,at,decision)
      copies(f)
      recoveryTables(f)
      workload(f,at,decision)
    },
    scrollLog(direction){
      const list=$('wal')
      list.scrollTop+=direction*list.firstElementChild.offsetHeight
    }
  }
}
