import {track,analyzeRecord,finishAnalysis} from './analysis.js'

// An LSN identifies a record in the durable log. A page has one integer value.
// These examples use exclusive writes and fixed pages, with no allocation records.
export const pages = ['A','B','C','D','E','F']
export const capacity = 3
export const logCapacity = 3
export const base = {A:100,B:200,C:300,D:400,E:500,F:600}
export const phases = ['Before crash','Crash','Analysis','Redo','Undo','Result']
export const scenarios = [
  {
    name:'Basic recovery', detail:'Merge a fuzzy checkpoint with a newer T2 update. Recover a page missing from the snapshot.',
    captureAtBegin:true,
    disk:{A:0,B:20,C:0},pending:2,
    rows:[[1,'A',150],[2,'B',260],[0,'BEGIN_CKPT'],[2,'C',340],
      [0,'END_CKPT'],[1,'COMMIT'],[2,'C',370],[2,'COMMIT']]
  },
  {
    name:'Checkpoint',detail:'See why Redo can start before the last checkpoint.',
    disk:{A:0,B:90,C:30},beforeCheckpoint:{C:30},
    rows:[[1,'C',315],[1,'A',140],[1,'C',325],[1,'PREPARE'],[1,'COMMIT'],
      [0,'BEGIN_CKPT'],[2,'C',360],[0,'END_CKPT'],[3,'B',215],[2,'COMMIT'],[3,'A',195]]
  },
  {
    name:'Interrupted rollback',detail:'Resume two rollbacks without undoing a change twice.',
    disk:{A:40,B:0,C:50},
    rows:[[1,'A',125],[2,'B',275],[1,'COMMIT'],[3,'A',145],
      [2,'C',400],[2,'ROLLBACK'],[2,'CLR',50]]
  },
  {
    name:'Buffer replacement',detail:'Read four pages with only three frames. See which copy makes room.',
    disk:{D:0,E:0,F:0},warmup:['B'],
    rows:[[1,'D',450],[2,'E',575],[1,'COMMIT'],[2,'F',640]]
  },
  {
    name:'Dirty twice',detail:'A flush separates two writes to A. See why the checkpoint can move recLSN forward.',
    disk:{A:20},beforeCheckpoint:{A:20},
    rows:[[0,'BEGIN_CKPT'],[1,'A',120],[1,'A',140],[0,'END_CKPT'],[1,'COMMIT']]
  }
]

const clone=x=>structuredClone(x)
const pageMap=fn=>Object.fromEntries(pages.map(p=>[p,fn(p)]))
export const pageVersion=(log,p,lsn)=>({value:lsn?log.find(r=>r.lsn===lsn&&r.page===p).after:base[p],lsn})
export const latest=(log,p)=>[...log].reverse().find(r=>r.page===p)?.lsn||0
export function records(index=0){
  const current={...base},log=[],tt={},dpt={}
  let begin,captured
  for(const [tx,op,value] of scenarios[index].rows){
    const type=pages.includes(op)?'UPDATE':op==='COMMIT'?'END':op
    // Save the transaction's prior tail in the WAL before advancing lastLSN.
    const r={lsn:(log.length+1)*10,tx,type,prev:tt[tx]?.last??0}
    if(type==='UPDATE')Object.assign(r,{page:op,after:value})
    // The schedule calls the action Commit. Its WAL record is END (§5.3).
    if(op==='COMMIT')r.commit=true
    if(type==='BEGIN_CKPT'){
      begin=r.lsn
      captured=scenarios[index].captureAtBegin?clone({tt,dpt}):null
    }
    if(type==='END_CKPT')Object.assign(r,{begin,early:!!captured,...(captured||clone({tt,dpt}))})
    if(type==='CLR'){
      const undo=log.find(a=>a.lsn===value)
      Object.assign(r,{page:undo.page,after:undo.before,undoNxtLSN:undo.prev,undo:value})
    }
    if(r.page){
      r.before=current[r.page]
      current[r.page]=r.after
      dpt[r.page]??=r.lsn
      if(scenarios[index].beforeCheckpoint?.[r.page]===r.lsn)delete dpt[r.page]
    }
    track(tt,r)
    log.push(r)
  }
  return log
}

// The schedule belongs to the viewer. Recovery never consults it. Logical
// reads and updates are different events even when no disk I/O is necessary.
function transactionSchedule(index,source){
  const events=[],seen=new Set()
  function read(tx,page){
    const key=tx+'-'+page
    if(seen.has(key))return
    events.push({tx,page,op:'R'})
    seen.add(key)
  }
  for(const p of scenarios[index].warmup||[])read(1,p)
  for(const r of source){
    const op=r.commit?'C':({UPDATE:'W',PREPARE:'P',ROLLBACK:'X',BEGIN_CKPT:'BEGIN_CKPT',END_CKPT:'END_CKPT'})[r.type]
    if(!op)continue
    if(r.page)read(r.tx,r.page)
    events.push({...r,op})
  }
  return events
}
export function operationState(f,i){
  const event=f.schedule[i]
  if(i>=f.count)return 'Upcoming'
  if(event.op==='R')return 'Read'
  if(event.unlogged)return 'Unlogged'
  if(f.buffer.some(r=>r.lsn===event.lsn))return 'Buffered'
  if(f.log.some(r=>r.lsn===event.lsn))return 'Durable'
  if(f.memory[event.page]?.latch?.lsn===event.lsn)return 'Updating'
  return 'Lost'
}
export function setup(index=0,cutoff,writes=scenarios[index].disk,pending){
  pending??=cutoff===undefined?scenarios[index].pending||0:0
  cutoff??=scenarios[index].rows.length
  const source=records(index).slice(0,cutoff)
  if(pending&&!(cutoff===scenarios[index].rows.length&&Number.isInteger(pending)&&pending>0&&pending<=scenarios[index].pending))
    throw new Error('Invalid buffered suffix for this example')
  const log=source.slice(0,source.length-pending)
  const checkpoint=log.find(r=>r.type==='END_CKPT')
  // Some schedules require an early page write. Other page
  // versions selected in Experiment are saved after the snapshot.
  const minimum=checkpoint?scenarios[index].beforeCheckpoint||{}:{}
  const options=pageMap(p=>[0,...log.filter(r=>r.page===p).map(r=>r.lsn)].filter(lsn=>lsn>=(minimum[p]||0)))
  const disk=pageMap(p=>pageVersion(log,p,options[p].filter(n=>n<=(writes[p]??0)).at(-1)??options[p][0]))
  // Derive the initial picture from actual reads, updates and page writes.
  const {memory,slots,lru,tt,dpt,master,buffer,schedule,count}=writeFrames({index,source,pending,disk}).at(-1)
  return {index,cutoff,options,source,pending,log,disk,memory,slots,lru,tt,dpt,master,buffer,schedule,count}
}

// A flush advances the durable prefix in order. A pending commit becomes
// durable only when its own record reaches the WAL file.
function forceLog(pool,through,add,reason){
  const {tt,log,buffer}=pool
  const flushed=[]
  while(buffer.length&&buffer[0].lsn<=through){
    const r=buffer.shift()
    log.push(r)
    flushed.push(r.lsn)
    if(r.type==='END')track(tt,r)
  }
  if(!flushed.length)return
  const r=log.at(-1)
  const title=flushed.length>1?'Flush '+flushed.length+' records to the WAL file':'Flush LSN '+r.lsn+' to the WAL file'
  add('log-flush',title,reason,
    'LSN '+flushed.join(', ')+'   ·   flushedLSN '+r.lsn+'   ·   '+buffer.length+' pending',
    {lsn:r.lsn,tx:r.tx,page:r.page,flushed,cut:log.length})
}

function touch(lru,p){
  const i=lru.indexOf(p)
  if(i>=0)lru.splice(i,1)
  lru.push(p)
}

// Slots are reusable locations, not fixed page identities. Only disk owns
// the full page directory. This model uses LRU on unpinned frames.
function fetchPage(pool,p,add,reason,meta={}){
  const {memory,slots,lru,disk,log,dpt}=pool
  if(memory[p]){
    touch(lru,p)
    return false
  }
  let i=slots.indexOf(null)
  const victim=i===-1?lru[0]:null
  if(victim){
    i=slots.indexOf(victim)
    const v=memory[victim]
    if(v.lsn>disk[victim].lsn){
      if(v.lsn>(log.at(-1)?.lsn||0))forceLog(pool,v.lsn,add,
        'Save the log through LSN '+v.lsn+' before writing page '+victim+'. Later records can wait.')
      const durable=log.at(-1)?.lsn||0
      if(v.lsn>durable)throw new Error('Write-ahead log must be durable before eviction')
      disk[victim]=clone(v)
      delete dpt[victim]
      add('flush','Write back '+victim+' before reading '+p,
        'Frame '+(i+1)+' holds the least recently used page. Its cached copy is newer, so write it to disk before reusing the frame.',
        'Page '+victim+'   ·   pageLSN '+v.lsn+' ≤ flushedLSN '+durable+'   ·   Next, load '+p,
        {written:[victim],page:victim,requested:p})
    }
    lru.shift()
    delete memory[victim]
  }
  slots[i]=p
  touch(lru,p)
  memory[p]=clone(disk[p])
  const title=victim?'Replace '+victim+' with '+p+' in frame '+(i+1):'Read page '+p+' from disk'
  const explanation=victim?'Only the cached copy of '+victim+' leaves memory. Both pages stay on disk. ':
    'Copy '+p+' into frame '+(i+1)+'. The original stays on disk. '
  add('load',title,explanation+reason,
    'Page '+p+' = '+disk[p].value+'   ·   pageLSN '+disk[p].lsn+'   ·   '+lru.length+' / '+capacity+' frames used',
    {...meta,page:p,evicted:victim})
  return true
}

// Append a user-requested read to the timeline at a quiet point before a crash.
function branchBefore(frame){
  if(frame.phase!==0||frame.setup)
    throw new Error('Select a disk page at the pre-crash snapshot')
  const {memory,disk,slots,lru,log,dpt,tt,buffer,work,master,cut,schedule,count}=clone(frame)
  const state={memory,disk,slots,lru,log,dpt,tt,buffer,work,master,cut,schedule,count,phase:0}
  const events=[]
  function add(op,title,why,detail,meta){
    events.push(clone({...state,cut:log.length,op,title,why,detail,...meta}))
  }
  return {state,events,add}
}
export function flushBuffer(frame){
  const {state,events,add}=branchBefore(frame)
  if(!state.buffer.length)throw new Error('No pending records')
  const commit=state.buffer.find(r=>r.commit)
  forceLog(state,Infinity,add,commit?
    'T'+commit.tx+' has committed. Its END is durable. Crash now and recovery will keep its changes. Only the log moved to disk.':
    'All buffered records are durable. A log flush leaves the page copies on disk unchanged.')
  return events
}
export function readPage(frame,p){
  if(!pages.includes(p))throw new Error('Unknown page')
  const {state,events,add}=branchBefore(frame)
  const {memory,slots}=state
  if(!fetchPage(state,p,add,'Reading a page does not change its value or create a log record.')){
    add('hit','Page '+p+' is already in memory',
      'A buffer hit reads the cached version directly. This makes '+p+' the most recently used page. No disk access is needed.',
      'Frame '+(slots.indexOf(p)+1)+'   ·   Value '+memory[p].value+'   ·   pageLSN '+memory[p].lsn,{page:p})
  }
  return events
}

function recoveryRecord(log,tt,tx,type){
  // Reserve 200 and above for restart records so discarded, buffered LSNs
  // never alias an unrelated recovery record in the teaching timeline.
  return {tx,lsn:Math.max(200,log.at(-1).lsn+10),type,prev:tt[tx].last}
}
function appendEnd(log,tt,tx){
  const r=recoveryRecord(log,tt,tx,'END')
  log.push(r)
  track(tt,r)
  return r
}
const fmt=nums=>nums.length?nums.join(', '):'∅'
const pendingList=work=>Object.values(work).sort((a,b)=>b-a)
const statusName=ids=>ids.map(id=>'T'+id).join(', ')

// Record each operation as a self-contained snapshot so reverse playback is exact.
// A second crash can start from ANY recovery snapshot and its durable prefix.
export function simulate(config){
  const pool=clone(config)
  const {log,memory,disk,slots,lru,tt,dpt,master,buffer=[]}=pool
  const work={},frames=[],cut=log.length
  const schedule=config.schedule.slice(0,config.count),count=schedule.length
  // A crash can interrupt a latched edit before the logger is called.
  // Its planned LSN is only a teaching aid in the workload, never a WAL entry.
  const editing=pages.find(p=>memory[p]?.latch)
  const unlogged=editing&&!buffer.some(r=>r.lsn===memory[editing].latch.lsn)
  if(unlogged&&schedule.at(-1)?.lsn===memory[editing].latch.lsn)
    schedule[count-1]={...schedule[count-1],unlogged:true}
  const record=lsn=>log.find(r=>r.lsn===lsn)
  let phase=0,scanStart=null
  const add=(op,title,why,detail='',meta={})=>{
    frames.push(clone({phase,op,title,why,detail,log,cut,memory,disk,slots,lru,tt,dpt,work,master,buffer,schedule,count,
      ...(phase===3?{scanStart}:{}),...meta}))
  }
  const custom=config.cutoff!==scenarios[config.index].rows.length||buffer.length!==(scenarios[config.index].pending||0)||
    pages.some(p=>config.disk[p].lsn!==(scenarios[config.index].disk[p]??0))
  if(config.interrupted){
    add('restart','Another crash interrupts recovery',
      'The current buffer will disappear again. Every log record written so far, including compensation records, is durable.',
      'Use Next to crash at this exact point.')
  }else if(editing){
    add('before','Page '+editing+' is still X-latched',
      'The change is in memory. '+(unlogged?'Its log record has yet to be appended.':'Its log record is still in the log buffer.')+' The page cannot be flushed.')
  }else if(buffer.length){
    const commit=buffer.find(r=>r.commit)
    const warning=commit?'T'+commit.tx+' is waiting for its commit END to reach disk. A crash now discards it.':'A crash now discards all pending records.'
    add('before',commit?'Will T'+commit.tx+'’s commit survive?':'The log buffer still has work',
      !custom&&config.index===0?'The snapshot missed C and still lists T2 at 20. The log has T2 at 40. Select See merge to compare them.':warning,
      'WAL through LSN '+(log.at(-1)?.lsn||0)+'   ·   Buffered LSN '+buffer.map(r=>r.lsn).join(', '))
  }else if(!log.length){
    add('before','No changes have reached the log','The buffer pool may contain clean copies. Losing them has no effect on disk.')
  }else if(custom){
    const diff=pages.filter(p=>memory[p]&&memory[p].lsn!==disk[p].lsn)
    add('before','Your crash point is LSN '+log.at(-1).lsn,
      diff.length?(diff.length===1?'Page ':'Pages ')+diff.join(', ')+(diff.length===1?' differs':' differ')+' from disk. The log is safe through entry '+log.at(-1).lsn+'. Follow recovery to see which values survive.':
      'All page versions are on disk. Even so, an unfinished transaction may have to be undone.',
      'Each page shows its value and the number of its last applied log record.')
  }else{
    const intro=[
      ['What survives a crash?', 'T1 committed its change to A, but disk still shows 100. T2’s change to B already reached disk. Press Play to see which changes survive.',
       'Disk holds all six pages. Memory fits three copies. Select D on disk to try a page replacement.'],
      ['A checkpoint is a starting point','Select the master record on disk. It points to BEGIN_CKPT at 60. END_CKPT at 80 saved both tables, including an older change to A.',
       'Trace Analysis from 60, then watch Redo return to 20.'],
      ['What if rollback crashes too?', 'T2 canceled an update to C. Its compensation record at 70 survived, but disk still holds 400. T3 is also unfinished.',
       'A compensation log record (CLR) records work already undone.'],
      ['Six disk pages, three memory frames','The database read B, D, E and F. The last read replaced B’s cached copy, but B is still on disk. Select A to see a dirty page written back before replacement.',
       'Watch writes shows the reads in order. A crash clears the cached copies and leaves all six disk pages intact.'],
      ['One page goes dirty twice','T1 wrote A at 20, the buffer manager saved A, then T1 wrote it again at 30. The snapshot captured that second dirty interval.',
       'Compare the scan’s recLSN 20 with the saved recLSN 30.']
    ][config.index]
    add('before',...intro)
  }
  phase=1
  slots.fill(null)
  lru.length=0
  const lost=buffer.splice(0)
  for(const obj of [memory,tt,dpt])for(const k of Object.keys(obj))delete obj[k]
  add('crash','Memory disappears. Disk survives.',
    unlogged?'The edit to '+editing+' disappeared before its log record was appended. The disk page is unchanged.'+(lost.length?' Buffered LSN '+lost.join(', ')+' also disappeared.':''):
    lost.length?'The crash erased buffered LSN '+lost.map(r=>r.lsn).join(', ')+'. '+(lost.some(r=>r.commit)?'A pending commit END was lost. Recovery must undo any earlier unfinished changes that survived.':'Only records in the WAL file participate in recovery.'):
    'The buffer pool, log buffer and recovery tables vanish. The data pages, master record and write-ahead log stay on disk.',
    master?'The master record points to the checkpoint beginning at LSN '+master+'.':log.length?'Analysis will start at the first saved record, LSN '+log[0].lsn+'.':'The WAL file is empty.',
    {lost:lost.map(r=>r.lsn)})
  phase=2
  const cp=master?record(master):null
  if(cp){
    add('master','Read the master record',
      'The master record points to BEGIN_CHECKPOINT at '+master+'. Scan forward from there to find the saved tables and any changes made during the checkpoint.',
      'The master record only changes after END_CHECKPOINT reaches disk.',{lsn:master})
  }else{
    const first=log[0]?.lsn
    const saved=log.some(r=>r.type==='END_CKPT')
    add('master',first?'Read the master record and start at LSN '+first:'Check for a recovery starting point',
      (saved?'The checkpoint reached disk before the master pointer was updated.':'No checkpoint has been published yet.')+
      (first?' Analysis must scan from the first saved log record.':' The WAL is empty. There are no records to scan.'),
      'The master record stores the BEGIN location of the last published checkpoint.',{lsn:first})
  }
  for(const r of log.slice(cp?log.indexOf(cp)+1:0)){
    const {tx,type,lsn,page}=r
    const tag={lsn,tx,page}
    // Preserve the lookup before Figure 10 dispatches END. A first-seen
    // transaction still goes through the normal register step.
    if(type==='END'){
      const t=tt[tx]
      add('read-end','Read T'+tx+'’s END at LSN '+lsn,
        'Read the durable END from the WAL. '+(t?
          'Find T'+tx+' in the transaction table. Its lastLSN is still '+t.last+'. The next step removes this row.':
          'T'+tx+' has no row yet. Figure 10 registers it before processing the END.'),
        'Figure 10 · LSN '+lsn,{...tag,action:'Read END'})
    }
    const merge=analyzeRecord(tt,dpt,r,(op,previousUndo)=>{
      const pointer=tt[tx].undoNxtLSN
      const detail='Figure 10   ·   LSN '+lsn
      if(op==='register'){
        add(op,'Register T'+tx+' at LSN '+lsn,
          r.prev?'WAL record '+lsn+' stores T'+tx+'’s previous LSN in prevLSN. Copy '+r.prev+' into UndoNxtLSN without reading record '+r.prev+'.':
            'This is T'+tx+'’s first log record. Set state to U and lastLSN to '+lsn+'. With no prevLSN, initialize UndoNxtLSN to 0.',
          detail,{...tag,action:'Register T'+tx})
      }else if(op==='scan'){
        const change=previousUndo===pointer?'stays at '+pointer:previousUndo+' → '+pointer
        const why=type==='CLR'?'CLR '+lsn+' already reversed an update. Copy its UndoNxtLSN to skip that work.':
          r.undoable===false?'This update cannot be undone. Keep the previous undo pointer.':
          'The update to '+page+' at LSN '+lsn+' can be undone. Point to this update first.'+(r.prev?' Its prevLSN stays '+r.prev+'.':'')
        const existing=dpt[page]!==undefined?' Keep '+page+'’s recLSN at '+dpt[page]+'.':''
        add(op,'T'+tx+' · UndoNxtLSN '+change,why+existing,
          detail,{...tag,action:'Update T'+tx,previousUndo})
      }else if(op==='dirty'){
        add(op,'Add '+page+' to the dirty page table',
          'This is the first redoable change to '+page+' found by the scan. Set recLSN to '+lsn+'. Redo will check the disk page later.',
          detail,{...tag,action:'Add '+page+' to DPT'})
      }
    })
    if(type==='BEGIN_CKPT'){
      if(!cp)add('scan','A checkpoint started at '+lsn,
        'The master record still has no checkpoint pointer. Keep scanning the full log so earlier updates are included.',
        'A BEGIN record alone does not save either table.',{lsn})
      continue
    }
    if(type==='END_CKPT'){
      const overlap=Object.keys(r.tt).find(id=>merge.scan.tt[id]&&merge.scan.tt[id].last!==r.tt[id].last)
      const missing=Object.keys(merge.scan.dpt).filter(p=>!r.dpt[p])
      const replaced=Object.keys(r.dpt).find(p=>merge.scan.dpt[p]&&merge.scan.dpt[p]!==r.dpt[p])
      const why=overlap?
        'Keep T'+overlap+' at '+tt[overlap].last+' from the scan. The snapshot still says '+r.tt[overlap].last+'. '+(missing.length?'Replacing both tables would lose '+missing.join(', ')+' and skip this update during Undo.':'Add missing entries from END_CKPT.'):
        replaced?'The scan found '+replaced+' at '+merge.scan.dpt[replaced]+'. A page flush separated the writes. The checkpoint’s recLSN '+r.dpt[replaced]+' replaces it.':
        'Keep transactions already found by the scan. Add missing transactions and copy every saved recLSN. Keep pages found only by the scan.'
      add('checkpoint','Merge the checkpoint tables at '+lsn,why,
        'Figure 10   ·   Shared transaction → keep scan   ·   Shared page → use checkpoint',{lsn,merge})
      continue
    }
    if(type==='OSFILE_RETURN'){
      add('scan','Forget returned file pages','Remove pages of the returned file from the dirty page table.',r.pages.join(', '),{lsn})
      continue
    }
    if(type==='PREPARE'){
      add('scan','T'+tx+' is prepared','Set the state to P. A prepared transaction awaits a decision and cannot be undone as a loser.',
        'Keep UndoNxtLSN at '+tt[tx].undoNxtLSN+'.',tag)
    }else if(type==='ROLLBACK'){
      add('scan','T'+tx+' started rollback','Set the state to U. ROLLBACK advances lastLSN and leaves the undo pointer unchanged.',
        'UndoNxtLSN '+tt[tx].undoNxtLSN,tag)
    }else if(type==='END'){
      add('scan','Remove T'+tx+' from the transaction table',r.commit?'END '+lsn+' confirms the commit. Remove only T'+tx+'. Its pages may still need Redo.':
        'Rollback is complete. Remove T'+tx+' from the transaction table.',
        'Figure 10 · LSN '+lsn,{...tag,action:'Remove T'+tx})
    }
  }
  const generated=[]
  const {closed,losers,prepared,redoLSN}=finishAnalysis(tt,dpt,id=>{
    generated.push(appendEnd(log,tt,id).lsn)
  })
  add('classify','Finish Analysis',
    (closed.length?'Write the missing END for '+statusName(closed)+' with UndoNxtLSN 0. ':'')+
    (prepared.length?'Leave '+statusName(prepared)+' prepared. ':'')+
    (losers.length?'Undo will roll back '+statusName(losers)+'. Redo first reconstructs the full history.':'No unprepared work remains to undo.'),
    'RedoLSN = '+(redoLSN??'none')+'   ·   Only unprepared transactions with UndoNxtLSN 0 get a missing END.',
    {generated,closed,losers,prepared,redoLSN})
  phase=3
  const starts=Object.values(dpt)
  scanStart=redoLSN
  add('begin-redo',starts.length?'Begin Redo at LSN '+scanStart:'No dirty pages to redo',
    starts.length?'Compare every recLSN in the dirty page table. The smallest is '+scanStart+'. Scan the WAL forward from there.'+
      (master&&scanStart<master?' This is earlier than the checkpoint at '+master+'.':''):'No page changes are missing according to the reconstructed table.',
    starts.length?'min('+fmt(starts)+') = '+scanStart+'   ·   Only UPDATE and CLR records change pages.':'The dirty page table is empty.',{lsn:starts.length?scanStart:null})
  // Figure 11 scans to the end of the log, including any END just
  // appended during Analysis. The crash boundary remains at cut.
  for(const [index,r] of log.entries()){
    const {page:p,lsn,tx,type,after}=r
    if(!scanStart||lsn<scanStart)continue
    const tag={lsn,page:p,tx}
    if(!p||r.redoable===false){
      const nextLSN=log[index+1]?.lsn??null
      const info=type==='BEGIN_CKPT'?'This marker starts a checkpoint.':
        type==='END_CKPT'?'Analysis already merged the checkpoint tables.':
        type==='END'?'This record closes T'+tx+'.':
        p?'This change is marked as non-redoable.':'This record carries no page update.'
      add('pass','Pass '+type+' at LSN '+lsn,info+' Redo has no page to replay for this record.',
        nextLSN?'Continue at LSN '+nextLSN+'.':'End of the WAL scan.',{...tag,nextLSN})
      continue
    }
    if(dpt[p]===undefined||lsn<dpt[p]){
      add('skip','Skip entry '+lsn+' without reading '+p,
        dpt[p]===undefined?'This page is absent from the dirty page table. The checkpoint already accounts for it.':
        `This record falls below ${p}’s recLSN of ${dpt[p]}. Redo can skip it without checking the page.`,
        dpt[p]===undefined?'No dirty page entry.':`LSN ${lsn} < recLSN ${dpt[p]}`,tag)
      continue
    }
    fetchPage(pool,p,add,'Compare its pageLSN with LSN '+lsn+' to decide whether Redo needs to replay this change.',tag)
    const old=memory[p]
    if(old.lsn>=lsn){
      // Figure 11 raises the lower bound, even when no record has that LSN.
      dpt[p]=old.lsn+1
      add('skip',`Skip entry ${lsn}. Keep ${p} at ${old.value}.`,
        `Page ${p} already covers changes through LSN ${old.lsn}. Raise recLSN to ${old.lsn} + 1 = ${dpt[p]}. Redo can skip earlier records for this page without checking it again.`,
        `Figure 11   ·   pageLSN ${old.lsn} ≥ record LSN ${lsn}`,{...tag,checkedPage:true})
    }else{
      memory[p]={value:after,lsn}
      const why=type==='CLR'?'This is a compensation record. Reapply the earlier cancellation so that it survives the new crash.':
        prepared.includes(tx)?'Repeat this prepared transaction’s update while it waits for a decision.':
        log.some(x=>x.type==='CLR'&&x.undo===lsn)?'Repeat the update before replaying its compensation record. The earlier rollback will be preserved.':
        losers.includes(tx)?`Even though T${tx} never committed, Redo reconstructs the exact history first. Undo will remove this change later.`:
        `T${tx} committed. This update was missing from the page, so restore its value and advance pageLSN to ${lsn}.`
      add('apply',`Replay ${p} from ${old.value} to ${after}`,why,
        `pageLSN ${old.lsn} < record LSN ${lsn}   ·   Apply ${type}`,tag)
    }
  }
  phase=4
  // Figure 9 hands only resident entries to the buffer manager.
  for(const p of Object.keys(dpt))if(!memory[p])delete dpt[p]
  for(const tx of losers)work[tx]=tt[tx].undoNxtLSN
  add('begin-undo',losers.length?'Work backward through unfinished transactions':'Nothing to undo',
    losers.length?'Read UndoNxtLSN for each unprepared transaction. Start with the largest pointer and follow the log backward.':
    prepared.length?'Prepared transactions await a decision. Leave their changes in place.':'Every transaction finished. Keep the restored values.',
    'To undo   { '+fmt(pendingList(work))+' }')
  while(Object.keys(work).length){
    const lsn=Math.max(...Object.values(work))
    const r=record(lsn), {tx,page:p}=r
    const tag={lsn,tx,page:p}
    const next=r.type==='CLR'?r.undoNxtLSN:r.prev
    function syncWork(){
      const pointer=tt[tx].undoNxtLSN
      if(pointer)work[tx]=pointer
      else delete work[tx]
    }
    if(r.type==='CLR'){
      tt[tx].undoNxtLSN=next
      syncWork()
      add('follow','Follow CLR '+lsn+' to '+(next||'the end'),
        `This compensation already reversed entry ${r.undo}. Follow UndoNxtLSN to avoid undoing that update a second time.`,
        'UndoNxtLSN = '+next+'   ·   Never undo a CLR.',tag)
    }else if(r.type==='UPDATE'&&r.undoable!==false){
      fetchPage(pool,p,add,'Undo needs this copy to reverse the unfinished change.',tag)
      const value=memory[p].value
      const wasClean=memory[p].lsn===disk[p].lsn
      // A draft is only a teaching overlay. Until the reversal the page,
      // WAL, transaction table and work queue retain their pre-undo values.
      const clr={...recoveryRecord(log,tt,tx,'CLR'),page:p,before:value,after:r.before,undo:lsn}
      const detail='CLR '+clr.lsn
      add('clr-prev','Copy T'+tx+'’s lastLSN into CLR '+clr.lsn,
        'Read '+clr.prev+' from the transaction table. Set prevLSN to '+clr.prev+' to link this CLR to T'+tx+'’s latest log record.'+
        (clr.prev!==lsn?' The UPDATE being undone is at '+lsn+'.':' The draft is still outside the WAL.'),
        detail,{...tag,action:'prevLSN',draft:clr})
      clr.undoNxtLSN=r.prev
      add('clr-next','Copy UPDATE '+lsn+'’s prevLSN into the CLR',
        'Read prevLSN from the UPDATE being undone. Copy '+next+' into UndoNxtLSN. '+
        (next?'After undoing '+lsn+', T'+tx+' will resume at '+next+'.':'Zero marks the end of T'+tx+'’s chain.'),
        detail,{...tag,action:'UndoNxtLSN',draft:clr})
      // Figure 12. Restore the value, log the reversal, then install its
      // LSN. The original UPDATE supplies both copies of the undo pointer.
      memory[p].value=r.before
      log.push(clr)
      memory[p].lsn=clr.lsn
      tt[tx].last=clr.lsn
      tt[tx].undoNxtLSN=r.prev
      syncWork()
      // A CLR starts a new dirty interval if Redo found a clean copy.
      if(wasClean||dpt[p]===undefined)dpt[p]=clr.lsn
      add('revert',`Restore ${p} and update T${tx} from CLR ${clr.lsn}`,
        `Restore ${p} from ${value} to ${r.before}. Log CLR ${clr.lsn}, then set pageLSN and lastLSN to ${clr.lsn}. UPDATE ${lsn}’s prevLSN sets T${tx}’s UndoNxtLSN to ${next}.`,
        detail,{...tag,action:'Update TT',generated:[clr.lsn]})
      if(next){
        const largest=Math.max(...Object.values(work))
        add('select-undo','Select the next record to undo',
          'T'+tx+' now points to '+next+'. Compare all remaining UndoNxtLSN values. The largest is '+largest+'.',
          'To undo   { '+fmt(pendingList(work))+' }',{lsn:largest})
      }
    }else{
      tt[tx].undoNxtLSN=next
      syncWork()
      add('follow',`Follow T${tx} back to ${next||'the beginning'}`,
        `Entry ${lsn} is an ${r.type} record. It changes no page, so follow its prevLSN to the previous record of T${tx}.`,
        'prevLSN = '+(next||'none'),tag)
    }
    if(!next){
      const end=appendEnd(log,tt,tx)
      add('end','Close T'+tx+' with END',
        `No older changes remain for T${tx}. Append END at ${end.lsn} and remove T${tx} from the transaction table.`,
        Object.keys(work).length?'Still pending   { '+fmt(pendingList(work))+' }':'All rollbacks are complete.',{lsn:end.lsn,tx,generated:[end.lsn]})
    }
  }
  phase=5
  const values=pages.map(p=>p+' = '+(memory[p]||disk[p]).value).join('   ·   ')
  const written=pages.filter(p=>memory[p]&&memory[p].lsn!==disk[p].lsn)
  const committed=log.filter(r=>r.commit).map(r=>r.tx)
  const summary=prepared.length?statusName(prepared)+' remains prepared. Its changes await a decision.':committed.length?'Only changes from '+statusName(committed)+' survive.':'No transaction committed. All pages have their original values.'
  const result=config.index===0&&committed.includes(1)&&!committed.includes(2)&&log.some(r=>r.type==='UPDATE'&&r.page==='C')?
    'T1 committed, so A keeps 150. T2 has no durable commit END, so B and C return to 200 and 300.':config.index===0&&committed.includes(2)?
    'Both commits reached the WAL. Keep A at 150, B at 260 and C at 370.':summary
  add('complete','Recovery is complete',result+(written.length?
    ' The log protects the repairs until the pages reach disk.':' Disk already has the recovered pages.'),values)
  for(const p of written)disk[p]=clone(memory[p])
  for(const p of Object.keys(dpt))delete dpt[p]
  add('flush','Later, the buffer manager writes to disk',
    written.length?'Write the repaired pages to disk after their log records are durable. This final flush is shown for comparison and is not required to finish ARIES recovery.':
    'Disk already holds the recovered versions. No further page writes are needed.',
    values,{written})
  return frames
}
export function crashAgain(frame,index){
  return simulate({...clone(frame),index,interrupted:true,cutoff:frame.log.length})
}

// Replay the workload, including reads, buffered changes and batch flushes.
// The last durable prefix is configurable independently of the data pages.
export function writeFrames(config){
  const {source,disk:target,index,pending=0}=config
  const frames=[],log=[],buffer=[],tt={},dpt={},work={}
  const disk=pageMap(p=>pageVersion([],p,0)),memory={},slots=Array(capacity).fill(null),lru=[]
  const pool={disk,memory,slots,lru,log,dpt,buffer,tt}
  const cp=source.find(r=>r.type==='END_CKPT')
  const schedule=transactionSchedule(index,source)
  let master=null,count=0
  function add(op,title,why,detail,meta={}){
    frames.push(clone({phase:0,setup:true,op,title,why,detail,log,cut:log.length,
      memory,disk,slots,lru,tt,dpt,work,master,buffer,schedule,count,...meta}))
  }
  function save(p){
    const {lsn,value}=memory[p]
    forceLog(pool,lsn,add,'Page '+p+' needs the WAL through '+lsn+'. Write the pending records in order before saving the page.')
    disk[p]=clone(memory[p]);delete dpt[p]
    const r=source.find(row=>row.lsn===lsn)
    const reason=r.type==='CLR'?
      'Page '+p+' now includes the reversal recorded by CLR '+lsn+'. Restart Undo follows UndoNxtLSN '+r.undoNxtLSN+' and skips the canceled update.':
      tt[r.tx]?.state==='U'?
      'T'+r.tx+' has not committed. Undo can restore the old value from the durable log if a crash happens now.':
      'The log for this version is durable. The stored page now matches memory.'
    add('flush','Write page '+p+' to disk',reason,
      'Page '+p+' = '+value+'   ·   pageLSN '+lsn+'   ·   Removed from the dirty page table',
      {written:[p],page:p,tx:r.tx,lsn})
  }
  function read(){
    const {tx,page:p}=schedule[count]
    const event=count++
    const message='T'+tx+' reads '+p+' = '+(memory[p]||disk[p]).value+'. A read creates no update log record.'
    if(!fetchPage(pool,p,add,message,{tx,event}))
      add('hit','T'+tx+' reads '+p+' in memory',message,'Buffer hit   ·   No disk I/O',{tx,event,page:p})
  }
  add('initial',index===0?'Rewind to the first write':'Six pages on disk, three empty frames',
    'Read the schedule from top to bottom. Each column belongs to a transaction. Reads load pages into memory. Writes also create log records.',
    index===0&&cp?'T1 writes A and T2 writes B before the checkpoint begins.':'Select a row to jump to that operation. Reads leave no WAL record.')
  for(const _ of scenarios[index].warmup||[])read()
  for(const [i,r] of source.entries()){
    const {lsn,tx,type,page:p,after}=r
    const tag={lsn,tx,page:p}
    if(type==='UPDATE'&&schedule[count]?.op==='R')read()
    else if(p)fetchPage(pool,p,add,'Use the cached copy of '+p+'.',{tx})
    if(schedule[count]?.lsn===lsn)tag.event=count++
    const commit=r.commit
    if(p){
      // Mohan et al. §§4.4 and 5.1. This timeline serializes log appends, so
      // the next LSN at fix time is the LSN this update will actually get.
      // No other writer, flush or eviction runs inside this X-latched interval.
      const step={lsn,tx,page:p}
      const firstDirty=dpt[p]===undefined
      dpt[p]??=lsn
      memory[p]={value:after,lsn:memory[p].lsn,latch:{tx,lsn,before:r.before}}
      add('edit-page','T'+tx+' changes '+p+' in the buffer pool',
        'Pin '+p+' and take its exclusive latch. '+(type==='CLR'?'Restore '+p+' to '+after+' to undo LSN '+r.undo+'. ':'Change '+r.before+' to '+after+'. ')+
        'The latch protects the edit until logging finishes. The page cannot flush yet.',
        'In memory · §5.1',{...tag,action:'Edit '+p,firstDirty})

      buffer.push(r)
      const linked=type==='UPDATE'&&r.prev!==0
      const title=linked?'Copy T'+tx+'’s lastLSN into record '+lsn:'Append '+type+' '+lsn+' to the log buffer'
      const why=linked?'Copy '+r.prev+' from T'+tx+'’s lastLSN into prevLSN of the new UPDATE. '+p+' already holds '+after+' under the latch. The log is still in memory.':
        type==='CLR'?'CLR '+lsn+' records the reversal of LSN '+r.undo+'. Copy lastLSN '+r.prev+' into prevLSN. UndoNxtLSN points to '+r.undoNxtLSN+'.':
        'This is T'+tx+'’s first record, so it has no prevLSN. '+p+' stays X-latched while the logger assigns LSN '+lsn+'. The WAL file is unchanged.'
      add(linked?'copy-prev':'append-page',title,why,'In memory · §5.1',
        {...step,action:linked?'Copy prevLSN':'Log '+type})

      track(tt,r)
      memory[p]={value:after,lsn}
      const during=cp&&lsn>cp.begin&&lsn<cp.lsn
      add('advance-last',linked?'T'+tx+' · lastLSN '+r.prev+' → '+lsn:'Set pageLSN and lastLSN to '+lsn,
        'Set '+p+'’s pageLSN and T'+tx+'’s lastLSN to '+lsn+'. Release the latch and unpin '+p+'. '+
        (during&&cp.early?'The checkpoint copies stay frozen. ':'')+'WAL must reach disk through '+lsn+' before '+p+' can flush.',
        'In memory · §5.1',{...step,action:'Set LSNs'})
    }else{
      buffer.push(r)
      if(commit)tt[tx]={...tt[tx],pending:true,last:lsn}
      else if(tx)track(tt,r)
      add('buffer',commit?'T'+tx+' requests commit':'Stage '+type+' in the log buffer',
        type==='BEGIN_CKPT'?'The checkpoint begins at LSN '+lsn+'. Transactions can keep working while the recovery tables are captured.':
        type==='END_CKPT'?(r.early?'Write the earlier table copies into END_CKPT. T2 is still at 20 and C is missing. Compare this buffered record with live memory.':'Copy both tables into END_CKPT. This log record is still in memory.'):
        commit?'T'+tx+' has an END record in memory. Its commit succeeds only after this record reaches the WAL file.':'Record '+lsn+' is still in memory. A crash now would discard it.',
        'Buffered LSN '+buffer.map(x=>x.lsn).join(', ')+'   ·   flushedLSN '+(log.at(-1)?.lsn||0),tag)
    }
    if(i>=source.length-pending)continue
    const beforeSnapshot=cp&&lsn<cp.lsn
    if(p){
      if(beforeSnapshot&&scenarios[index].beforeCheckpoint?.[p]===lsn)save(p)
      else if(target[p].lsn===lsn&&!(beforeSnapshot&&(cp.early||cp.dpt[p])))save(p)
    }
    const boundary=i+1===source.length-pending
    if(!p||boundary||buffer.length>=logCapacity){
      const reason=commit?'T'+tx+' can now confirm success. All earlier log records are durable too. Data pages can be saved later.':
        type==='END_CKPT'?'The WAL now holds both tables inside END_CKPT. Select the row to inspect the snapshots. The master pointer can now change.':
        type==='BEGIN_CKPT'?'The checkpoint starts here. Other transactions may still change pages while it runs.':
        type==='END'?'Remove T'+tx+' from the transaction table. Its pages may still need Redo.':
        type==='PREPARE'?'The prepared state is durable. Wait for the commit or rollback decision.':
        type==='ROLLBACK'?'T'+tx+' is rolling back. Follow its previous records until all updates are reversed.':
        type==='CLR'?'The reversal and its UndoNxtLSN are now safe if rollback is interrupted.':
        'The log writer saves the pending records in order. This makes the changes recoverable without writing any data pages.'
      forceLog(pool,Infinity,add,reason)
    }
    if(type==='BEGIN_CKPT'&&cp?.early){
      add('capture','Copy the tables while work continues',
        'Copy T1 and T2 plus dirty pages A and B. T2 will write C next. That update can reach the WAL before END_CKPT without entering these copies.',
        'Frozen for END_CKPT   ·   T1 at 10, T2 at 20   ·   A at 10, B at 20',{lsn,captured:{tt,dpt}})
    }
    if(type==='END_CKPT'){
      // Record the moment between forcing END and advancing the master.
      frames.at(-1).op='checkpoint'
      frames.at(-1).title='Save END_CKPT in the WAL'
      master=r.begin
      add('publish','Update the master record',
        'The checkpoint is durable. Store its BEGIN location in the master record on disk. After a crash, Analysis can now start at '+master+'.',
        'The master points to BEGIN, while END contains the saved tables.',{lsn:master})
      for(const p of pages)if(dpt[p]&&target[p].lsn===memory[p].lsn)save(p)
    }
  }
  return frames
}
