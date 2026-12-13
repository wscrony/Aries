import test from 'node:test'
import assert from 'node:assert/strict'
import {scenarios,pages,records,simulate,setup,writeFrames,crashAgain,base,readPage,capacity,operationState,flushBuffer,logCapacity} from '../sim/engine.js'

// The latest writes of committed or still-prepared transactions survive restart.
function expected(log) {
  const commits=new Set()
  for(const r of log){
    if(r.commit||r.type==='PREPARE')commits.add(r.tx)
    if(r.type==='ROLLBACK')commits.delete(r.tx)
  }
  const values={...base}
  for(const r of log)if(r.type==='UPDATE'&&commits.has(r.tx))values[r.page]=r.after
  return values
}
function combinations(options){
  return Object.entries(options).reduce((xs,[p,versions])=>
    xs.flatMap(x=>versions.map(v=>({...x,[p]:v}))),[{}])
}
function verifyPool(f){
  assert.deepEqual(Object.keys(f.disk),pages)
  assert.ok(f.buffer.length<=logCapacity)
  const all=[...f.log,...f.buffer]
  for(let i=1;i<all.length;i++)assert.ok(all[i].lsn>all[i-1].lsn)
  assert.equal(f.slots.length,capacity)
  const resident=Object.keys(f.memory).sort()
  assert.deepEqual(f.slots.filter(Boolean).sort(),resident)
  assert.deepEqual([...f.lru].sort(),resident)
  for(const p of resident){
    assert.ok(f.disk[p]&&f.disk[p]!==f.memory[p])
    assert.ok(f.memory[p].lsn>=f.disk[p].lsn)
    const m=f.memory[p]
    if(m.latch){
      assert.equal(f.phase,0)
      assert.ok(m.latch.lsn>m.lsn)
      assert.ok(m.latch.lsn>(f.log.at(-1)?.lsn??0))
      assert.ok(f.dpt[p]<=m.latch.lsn)
      const r=f.schedule.find(r=>r.lsn===m.latch.lsn)||f.buffer.find(r=>r.lsn===m.latch.lsn)
      if(r)assert.equal(m.value,r.after)
    }
    if(m.lsn===f.disk[p].lsn)assert.equal(m.latch?.before??m.value,f.disk[p].value)
  }
  for(const [p,v] of Object.entries(f.disk)){
    assert.equal(v.value,v.lsn?f.log.find(r=>r.lsn===v.lsn&&r.page===p)?.after:base[p])
    const m=f.memory[p]
    if(m)assert.equal(m.latch?.before??m.value,m.lsn?all.find(r=>r.lsn===m.lsn&&r.page===p)?.after:base[p])
  }
}
// Check intermediate frames against the log inputs, independent of the
// simulator's table helpers. A correct final value can hide a wrong step.
function verifyPasses(trace){
  const crash=trace[1],tt={},dpt={}
  const start=crash.master?crash.log.findIndex(r=>r.lsn===crash.master)+1:0
  let i=3 // pre-crash, crash, master
  const check=(op,lsn)=>{
    const f=trace[i++]
    assert.equal(f.phase,2)
    assert.equal(f.op,op)
    assert.equal(f.lsn,lsn)
    assert.deepEqual(f.tt,tt)
    assert.deepEqual(f.dpt,dpt)
  }
  // Figure 10. Compare the state at each instruction, including END lookup.
  for(const r of crash.log.slice(start)){
    const {lsn,tx,type,page}=r
    if(type==='BEGIN_CKPT'){check('scan',lsn);continue}
    if(type==='END_CKPT'){
      for(const [id,t] of Object.entries(r.tt))tt[id]??={...t}
      Object.assign(dpt,r.dpt)
      check('checkpoint',lsn)
      continue
    }
    if(type==='END')check('read-end',lsn)
    if(!tt[tx]){
      tt[tx]={state:'U',last:lsn,undoNxtLSN:r.prev}
      check('register',lsn)
    }
    const t=tt[tx]
    if(type==='END')delete tt[tx]
    else{
      t.last=lsn
      if(type==='PREPARE')t.state='P'
      if(type==='ROLLBACK')t.state='U'
      if(type==='UPDATE'&&r.undoable!==false)t.undoNxtLSN=lsn
      if(type==='CLR')t.undoNxtLSN=r.undoNxtLSN
    }
    check('scan',lsn)
    if(page&&r.redoable!==false&&!(page in dpt)){
      dpt[page]=lsn
      check('dirty',lsn)
    }
  }
  const closed=Object.keys(tt).filter(id=>tt[id].state==='U'&&!tt[id].undoNxtLSN)
  const classified=trace[i]
  assert.deepEqual(classified.log.slice(crash.log.length).map(r=>[r.type,r.tx,r.prev]),
    closed.map(id=>['END',+id,tt[id].last]))
  for(const id of closed)delete tt[id]
  check('classify',undefined)
  // Figure 11. Scan even the records which do not require a page read.
  const min=Math.min(...Object.values(dpt))
  assert.equal(trace[i++].lsn,Number.isFinite(min)?min:null)
  for(const r of classified.log.filter(r=>r.lsn>=min)){
    const {page:p,lsn}=r
    const candidate=p&&r.redoable!==false&&dpt[p]<=lsn
    const prev=trace[i-1]
    if(candidate&&!prev.memory[p]){
      if(trace[i].op==='flush'){
        for(const victim of trace[i].written)delete dpt[victim]
        i++
      }
      assert.equal(trace[i].op,'load')
      assert.equal(trace[i++].page,p)
    }
    const page=prev.memory[p]||prev.disk[p]
    const f=trace[i++]
    assert.equal(f.lsn,lsn)
    assert.deepEqual(f.tt,tt)
    assert.equal(f.op,!p||r.redoable===false?'pass':candidate&&page.lsn<lsn?'apply':'skip')
    if(f.op==='apply')assert.deepEqual(f.memory[p],{value:r.after,lsn})
    if(f.op==='skip'&&candidate)dpt[p]=page.lsn+1
    assert.deepEqual(f.dpt,dpt)
  }
  // Figure 12. A completed reversal must be logged before END removes the row.
  assert.equal(trace[i].op,'begin-undo')
  for(;trace[i].phase===4;i++){
    const f=trace[i],prev=trace[i-1],r=f.log.at(-1)
    if(f.op==='revert'||f.op==='follow'){
      assert.equal(f.lsn,Math.max(...Object.values(prev.work)))
      const update=prev.log.find(x=>x.lsn===f.lsn)
      assert.equal(f.tt[f.tx].undoNxtLSN,update.type==='CLR'?update.undoNxtLSN:update.prev)
      if(f.op==='revert'){
        assert.equal(r.type,'CLR')
        assert.equal(r.prev,prev.tt[f.tx].last)
        assert.equal(r.undoNxtLSN,update.prev)
        assert.equal(f.tt[f.tx].last,r.lsn)
        assert.deepEqual(f.memory[f.page],{value:update.before,lsn:r.lsn})
      }
    }
    if(f.op==='end'){
      assert.equal(prev.tt[f.tx].undoNxtLSN,0)
      assert.equal(r.type,'END')
      assert.equal(r.prev,prev.tt[f.tx].last)
      assert.equal(f.tt[f.tx],undefined)
    }
  }
}

function verify(trace,wanted){
  verifyPasses(trace)
  trace.forEach(verifyPool)
  const done=trace.at(-2),saved=trace.at(-1)
  assert.equal(done.op,'complete')
  const prepared=new Set()
  for(const r of done.log){
    if(r.type==='PREPARE')prepared.add(r.tx)
    if(['ROLLBACK','END'].includes(r.type))prepared.delete(r.tx)
  }
  assert.deepEqual(Object.keys(done.tt).map(Number),[...prepared])
  for(const t of Object.values(done.tt))assert.equal(t.state,'P')
  assert.deepEqual(done.work,{})
  assert.deepEqual(saved.dpt,{})
  const tails={}
  for(const r of saved.log){
    if(!r.tx)continue
    assert.equal(r.prev,tails[r.tx]??0,'prevLSN must link to the prior record of the same transaction')
    tails[r.tx]=r.lsn
  }
  for(const p of pages){
    assert.equal((done.memory[p]||done.disk[p]).value,wanted[p])
    assert.equal(saved.disk[p].value,wanted[p])
  }
  const undone=new Set()
  for(const r of saved.log)if(r.type==='CLR'){
    assert.ok(!undone.has(r.undo),'an edit was reversed twice')
    undone.add(r.undo)
    const source=saved.log.find(rec=>rec.lsn===r.undo)
    assert.equal(source.type,'UPDATE')
    assert.equal(r.after,source.before)
    assert.equal(r.undoNxtLSN,source.prev)
  }
}

test('The introductory trace distinguishes volatile, durable and reconstructed state',()=>{
  const f=simulate(setup())
  assert.deepEqual(f[0].dpt,{A:10,C:40})
  assert.deepEqual(f[1].memory,{})
  assert.deepEqual(f[0].disk,f[1].disk)
  assert.deepEqual(f.find(s=>s.op==='classify').dpt,{A:10,B:20,C:40})
  assert.deepEqual(f.filter(s=>s.op==='apply').map(s=>s.lsn),[10,40])
  assert.deepEqual(f.filter(s=>s.op==='skip').map(s=>s.lsn),[20])
  assert.deepEqual(f.filter(s=>s.op==='revert').map(s=>s.lsn),[40,20])
  assert.equal(f.at(-2).disk.A.value,100)
  assert.equal(f.at(-2).memory.A.value,150)
  verify(f,{...base,A:150})
})

test('A checkpoint can point back to earlier writes and skip a clean version without reading it',()=>{
  const f=simulate(setup(1))
  assert.equal(f[2].lsn,60)
  assert.equal(f.find(s=>s.op==='begin-redo').lsn,20)
  const skip=f.find(s=>s.op==='skip'&&s.lsn===30)
  assert.equal(skip.memory.C,undefined)
  assert.equal(skip.dpt.C,70)
})
test('After an interrupted rollback, an old CLR is replayed and followed rather than undone',()=>{
  const f=simulate(setup(2))
  assert.equal(f.find(s=>s.op==='apply'&&s.lsn===70).memory.C.value,300)
  const scan=f.find(s=>s.op==='scan'&&s.lsn===70)
  assert.deepEqual(scan.tt[2],{state:'U',last:70,undoNxtLSN:20})
  assert.deepEqual(f.find(s=>s.op==='begin-undo').work,{2:20,3:40})
  assert.ok(!f.some(s=>s.op==='follow'&&s.lsn===70))
  assert.deepEqual(f.filter(s=>s.op==='revert').map(s=>s.lsn),[40,20])
})
for(const [index,example] of scenarios.entries()){
  test(example.name+' recovers each disk version, including crashes during writes and restart',t=>{
    let settings=0,normal=0,restarts=0
    for(let i=1;i<=records(index).length;i++){
      const max=i===example.rows.length?example.pending||0:0
      for(let held=0;held<=max;held++){
        const {options}=setup(index,i,undefined,held)
        for(const versions of combinations(options)){
          const config=setup(index,i,versions,held), original=structuredClone(config)
          const result=simulate(config)
          const wanted=expected(config.log)
          verify(result,wanted)
          settings++
          const writes=writeFrames(config)
          const end=writes.at(-1)
          for(const step of writes.filter(f=>f.op==='checkpoint')){
            const snapshot=step.log.at(-1)
            const copy=snapshot.early?writes.find(f=>f.op==='capture'):step
            assert.deepEqual(snapshot.tt,copy.tt)
            assert.deepEqual(snapshot.dpt,copy.dpt)
          }
          for(const k of ['log','memory','disk','tt','dpt','slots','lru','buffer','count','schedule'])assert.deepEqual(end[k],original[k])
          assert.deepEqual(original,config)
          for(const f of writes){
            verifyPool(f)
            const crash=simulate({...f,index,cutoff:f.log.length})
            assert.deepEqual(crash[1].log,f.log)
            assert.deepEqual(crash[1].disk,f.disk)
            verify(crash,expected(f.log))
            normal++
          }
          for(const f of result.slice(2)){
            const second=crashAgain(f,index)
            assert.deepEqual(second[1].disk,f.disk)
            assert.deepEqual(second[1].log,f.log)
            verify(second,wanted)
            restarts++
          }
        }
      }
    }
    t.diagnostic(settings+' configurations, '+normal+' normal steps, '+restarts+' restart steps')
  })
}

test('A master record is published only after the completed checkpoint reaches disk',()=>{
  const writes=writeFrames(setup(1))
  const end=writes.find(f=>f.op==='checkpoint'),published=writes.find(f=>f.op==='publish')
  assert.equal(end.master,null)
  assert.equal(end.log.at(-1).type,'END_CKPT')
  assert.deepEqual(end.log.at(-1).tt,end.tt)
  assert.deepEqual(end.log.at(-1).dpt,end.dpt)
  assert.equal(published.master,60)
  assert.deepEqual(published.log,end.log)
  for(const f of [end,published]){
    const restart=simulate({...f,index:1,cutoff:f.log.length})
    assert.equal(restart[1].master,f.master)
    assert.equal(restart[2].lsn,f===end?10:60)
    verify(restart,expected(f.log))
  }
})
test('Analysis merges updates made during a checkpoint and keeps historical copies independent',()=>{
  const frames=simulate(setup(1))
  const snap=frames[0].log.find(r=>r.type==='END_CKPT')
  assert.equal(snap.begin,60)
  assert.equal(snap.tt[2].last,70)
  assert.deepEqual(snap.dpt,{A:20,C:70})
  assert.equal(frames[0].tt[2],undefined)
  assert.deepEqual(frames[1].tt,{})
  const merge=frames.findIndex(f=>f.merge)
  assert.deepEqual(frames[merge-1].dpt,{C:70})
  assert.deepEqual(frames[merge].dpt,{C:70,A:20})
  assert.deepEqual(frames.at(-1).log.find(r=>r.lsn===80),snap)
})
test('A buffered commit disappears on crash and its effects are rolled back',()=>{
  const pending=writeFrames(setup()).find(f=>f.buffer[0]?.commit)
  assert.equal(pending.log.at(-1).lsn,50)
  assert.equal(pending.buffer[0].lsn,60)
  const restart=simulate({...pending,index:0,cutoff:pending.log.length})
  assert.deepEqual(restart[1].buffer,[])
  assert.equal(restart[1].log.at(-1).lsn,50)
  verify(restart,base)
})
test('Transaction pointers identify records and page bounds identify records or pageLSN + 1',()=>{
  for(const [i] of scenarios.entries()){
    const config=setup(i)
    for(const f of [...writeFrames(config),...simulate(config)]){
      const records=[...f.log,...f.buffer]
      for(const table of [f.tt,...records.filter(r=>r.tt).map(r=>r.tt)]){
        for(const [tx,t] of Object.entries(table)){
          assert.ok(records.some(r=>r.lsn===t.last&&r.tx===+tx))
          assert.ok(t.undoNxtLSN===0||records.some(r=>r.lsn===t.undoNxtLSN&&r.tx===+tx))
          assert.ok(t.undoNxtLSN<=t.last)
        }
      }
      for(const [p,rec] of Object.entries(f.dpt)){
        if(records.some(r=>r.page===p&&r.lsn===rec))continue
        if(f.memory[p]?.latch?.lsn===rec){
          assert.equal(f.op,'edit-page')
          continue
        }
        assert.ok(f.phase>=3)
        assert.equal(rec,f.disk[p].lsn+1)
        assert.ok(f.log.some(r=>r.lsn===rec-1&&r.page===p))
      }
      for(const [tx,n] of Object.entries(f.work)){
        assert.equal(f.tt[tx].undoNxtLSN,n)
        assert.equal(f.tt[tx].state,'U')
        assert.ok(f.log.some(r=>r.lsn===n&&r.tx===+tx))
      }
      if(f.master)assert.ok(f.log.some(r=>r.type==='BEGIN_CKPT'&&r.lsn===f.master))
    }
  }
})

test('Disk keeps every page while a clean frame changes identity',()=>{
  const frames=writeFrames(setup(3))
  assert.deepEqual(frames[0].memory,{})
  assert.deepEqual(frames[0].slots,[null,null,null])
  const replace=frames.find(f=>f.evicted)
  assert.equal(replace.evicted,'B')
  assert.deepEqual(replace.slots,['F','D','E'])
  assert.equal(replace.memory.B,undefined)
  assert.deepEqual(replace.disk.B,{value:200,lsn:0})
  assert.deepEqual(replace.memory.F,replace.disk.F)
})
test('A dirty victim reaches disk before reuse, including a crash between the two operations',()=>{
  const before=simulate(setup())[0]
  const [flush,load]=readPage(before,'D')
  assert.equal(before.disk.A.value,100)
  assert.deepEqual(flush.disk.A,{value:150,lsn:10})
  assert.equal(flush.memory.A.value,150)
  assert.equal(flush.dpt.A,undefined)
  assert.deepEqual(load.slots,['D','B','C'])
  assert.equal(load.memory.A,undefined)
  assert.deepEqual(load.disk.A,flush.disk.A)
  for(const f of [flush,load]){
    assert.deepEqual(f.log,before.log)
    const restart=simulate({...f,index:0,cutoff:f.log.length})
    assert.deepEqual(restart[1].slots,[null,null,null])
    verify(restart,expected(before.log))
    assert.ok(restart.some(step=>step.op==='skip'&&step.lsn===10))
  }
})
test('A cache hit updates recency without writing disk or the log',()=>{
  const before=simulate(setup())[0]
  const [hit]=readPage(before,'A')
  assert.equal(hit.op,'hit')
  assert.deepEqual(hit.lru,['B','C','A'])
  const events=readPage(hit,'E')
  assert.equal(events.length,1)
  assert.deepEqual(events[0].slots,['A','E','C'])
  assert.deepEqual(events[0].disk,before.disk)
  assert.deepEqual(events[0].log,before.log)
})
test('Repeated cache misses and evictions preserve committed outcomes in every scenario',()=>{
  for(const [index] of scenarios.entries()){
    let f=simulate(setup(index))[0]
    const wanted=expected(f.log)
    for(const p of 'EFDBCDAFEBC'){
      const steps=readPage(f,p)
      steps.forEach(verifyPool)
      f=steps.at(-1)
      verify(simulate({...f,index,cutoff:f.log.length}),wanted)
    }
  }
})

test('Two buffered entries are lost together and cannot alias restart records',()=>{
  const trace=simulate(setup())
  const [before,crash]=trace
  assert.deepEqual(before.buffer.map(r=>r.lsn),[70,80])
  assert.deepEqual(before.tt[2],{pending:true,state:'U',last:80,undoNxtLSN:70})
  assert.equal(before.memory.C.value,370)
  assert.equal(before.log.at(-1).lsn,60)
  assert.deepEqual(crash.buffer,[])
  assert.deepEqual(crash.log,before.log)
  for(const f of trace.slice(1)){
    assert.equal(operationState(f,9),'Lost')
    assert.equal(operationState(f,10),'Lost')
  }
  verify(trace,{...base,A:150})
})
test('A batch flush commits T2 without writing its data pages',()=>{
  const before=simulate(setup())[0]
  const [flushed]=flushBuffer(before)
  assert.equal(before.buffer.length,2)
  assert.deepEqual(flushed.flushed,[70,80])
  assert.deepEqual(flushed.disk,before.disk)
  assert.deepEqual(flushed.memory,before.memory)
  assert.deepEqual(flushed.buffer,[])
  assert.equal(flushed.tt[2],undefined)
  assert.equal(operationState(flushed,10),'Durable')
  const result=simulate({...flushed,index:0,cutoff:8})
  verify(result,{...base,A:150,B:260,C:370})
  assert.ok(!result.some(s=>s.op==='revert'))
})
test('A page eviction forces only the WAL through that page, leaving COMMIT pending',()=>{
  let f=simulate(setup())[0]
  for(const p of ['A','B'])f=readPage(f,p).at(-1)
  const events=readPage(f,'F')
  assert.deepEqual(events.map(e=>e.op),['log-flush','flush','load'])
  assert.deepEqual(events[0].flushed,[70])
  assert.equal(events[1].disk.C.value,370)
  for(const e of events){
    verifyPool(e)
    assert.deepEqual(e.buffer.map(r=>r.lsn),[80])
    verify(simulate({...e,index:0,cutoff:7}),{...base,A:150})
  }
})
test('Section 5.1 changes C before logging, then publishes pageLSN and lastLSN together',()=>{
  const trace=writeFrames(setup())
  const i=trace.findIndex(f=>f.op==='edit-page'&&f.lsn===40)
  const [read,edit,copy,advance]=trace.slice(i-1,i+3)
  assert.equal(read.tt[2].last,20)
  assert.equal(read.memory.C.value,300)
  assert.equal(edit.schedule[edit.event].lsn,40)
  assert.deepEqual(edit.memory.C,{value:340,lsn:0,latch:{tx:2,lsn:40,before:300}})
  assert.deepEqual(edit.buffer,[])
  assert.equal(edit.dpt.C,40)
  assert.deepEqual(edit.tt,read.tt)
  assert.equal(copy.op,'copy-prev')
  assert.deepEqual(copy.tt,edit.tt)
  assert.deepEqual(copy.memory,edit.memory)
  assert.deepEqual(copy.dpt,edit.dpt)
  assert.equal(copy.buffer.length,1)
  assert.equal(copy.buffer[0].prev,read.tt[2].last)
  assert.equal(copy.buffer[0].lsn,40)
  assert.equal(advance.op,'advance-last')
  assert.deepEqual(advance.buffer,copy.buffer)
  assert.deepEqual(advance.tt[2],{state:'U',last:40,undoNxtLSN:40})
  assert.deepEqual(advance.memory.C,{value:340,lsn:40})
  for(const f of [edit,copy,advance]){
    assert.deepEqual(f.log,read.log)
    assert.deepEqual(f.disk,read.disk)
    const crash=simulate({...f,index:0,cutoff:f.log.length})[1]
    assert.deepEqual(crash.lost,f===edit?[]:[40])
    assert.equal(operationState(crash,edit.event),f===edit?'Unlogged':'Lost')
    assert.ok(!crash.log.some(r=>r.lsn===40))
    assert.equal(crash.disk.C.value,300)
  }
})

test('All forward updates and normal CLRs hold the latch across their log append',()=>{
  for(const [index] of scenarios.entries()){
    const trace=writeFrames(setup(index))
    for(const r of records(index).filter(r=>r.page)){
      const i=trace.findIndex(f=>f.op==='edit-page'&&f.lsn===r.lsn)
      assert.ok(i>0)
      const [before,edit,append,done]=trace.slice(i-1,i+3)
      const p=r.page
      assert.deepEqual(edit.buffer,before.buffer)
      assert.equal(edit.memory[p].value,r.after)
      assert.equal(edit.memory[p].lsn,before.memory[p].lsn)
      assert.equal(edit.memory[p].latch.before,r.before)
      assert.equal(edit.dpt[p],before.dpt[p]??r.lsn)
      assert.deepEqual(edit.memory,append.memory)
      assert.deepEqual(append.tt,before.tt)
      assert.equal(append.buffer.at(-1).prev,before.tt[r.tx]?.last??0)
      assert.equal(append.buffer.at(-1).lsn,r.lsn)
      assert.deepEqual(done.buffer,append.buffer)
      assert.deepEqual(done.memory[p],{value:r.after,lsn:r.lsn})
      assert.equal(done.tt[r.tx].last,r.lsn)
      assert.equal(done.tt[r.tx].undoNxtLSN,r.type==='CLR'?r.undoNxtLSN:r.lsn)
      for(const f of [edit,append,done]){
        assert.deepEqual(f.disk,before.disk)
        assert.deepEqual(f.log,before.log)
        assert.throws(()=>readPage(f,'D'))
      }
    }
  }
})

test('Every schedule cell maps to one operation and reads generate no log records',()=>{
  for(const [i] of scenarios.entries()){
    const config=setup(i)
    const trace=writeFrames(config)
    assert.deepEqual(trace.filter(f=>f.event!==undefined).map(f=>f.event),config.schedule.map((_,i)=>i))
    for(const [n,f] of trace.entries()){
      if(f.event===undefined)continue
      const event=f.schedule[f.event]
      assert.equal(f.count,f.event+1)
      assert.equal(f.tx,event.tx)
      if(event.op==='R'){
        assert.deepEqual(f.log,trace[n-1].log)
        assert.deepEqual(f.buffer,trace[n-1].buffer)
        assert.equal(operationState(f,f.event),'Read')
        assert.equal(f.page,event.page)
      }else if(event.op==='W'){
        assert.equal(f.op,'edit-page')
        assert.equal(operationState(f,f.event),'Updating')
        assert.equal(operationState(trace[n+1],f.event),'Buffered')
      }else{
        assert.equal(f.buffer.at(-1).lsn,event.lsn)
        assert.equal(operationState(f,f.event),'Buffered')
      }
    }
  }
})

test('Basic recovery publishes a fuzzy checkpoint between updates and keeps its snapshot at restart',()=>{
  const c=setup()
  const frames=writeFrames(c)
  const saved=frames.find(f=>f.op==='checkpoint')
  const publication=frames.findIndex(f=>f.op==='publish')
  const cp=saved.log.at(-1)
  assert.deepEqual(c.schedule.map(r=>r.lsn||r.op),['R',10,'R',20,30,'R',40,50,60,70,80])
  assert.equal(cp.prev,0)
  assert.deepEqual([cp.type,cp.begin,cp.lsn],['END_CKPT',30,50])
  assert.deepEqual(cp.tt,{1:{state:'U',last:10,undoNxtLSN:10},2:{state:'U',last:20,undoNxtLSN:20}})
  assert.deepEqual(cp.dpt,{A:10,B:20})
  assert.deepEqual(frames.find(f=>f.op==='capture').captured,{tt:cp.tt,dpt:cp.dpt})
  assert.equal(saved.tt[2].last,40)
  assert.deepEqual(saved.dpt,{A:10,B:20,C:40})
  assert.equal(saved.disk.B.lsn,0)
  assert.equal(c.disk.B.lsn,20)
  assert.equal(frames[publication-1],saved)
  assert.ok(frames.slice(0,publication).every(f=>f.master===null))
  assert.ok(frames.slice(publication).every(f=>f.master===30))
  assert.equal(simulate({...saved,index:0,cutoff:saved.log.length})[2].lsn,10)
  const trace=simulate(c)
  assert.ok(trace.every(f=>f.master===30))
  assert.equal(trace[2].lsn,30)
  const merge=trace.findIndex(f=>f.merge)
  const [dirty,merged,reading,ended,classified]=trace.slice(merge-1)
  assert.deepEqual(dirty.dpt,{C:40})
  assert.deepEqual(merged.merge.scan,{tt:dirty.tt,dpt:dirty.dpt})
  assert.deepEqual(merged.merge.saved,{tt:cp.tt,dpt:cp.dpt})
  assert.deepEqual(merged.dpt,{...cp.dpt,C:40})
  assert.deepEqual(merged.tt,{1:cp.tt[1],2:{state:'U',last:40,undoNxtLSN:40}})
  assert.equal(reading.op,'read-end')
  assert.equal(reading.lsn,60)
  assert.deepEqual(reading.tt,merged.tt)
  assert.deepEqual(reading.dpt,merged.dpt)
  assert.equal(ended.tt[1],undefined)
  assert.deepEqual(ended.tt[2],reading.tt[2])
  assert.deepEqual(ended.dpt,reading.dpt)
  assert.equal(ended.lsn,60)
  assert.deepEqual(classified.generated,[])
  assert.deepEqual(trace.find(f=>f.op==='begin-undo').work,{2:40})
  assert.equal(trace.find(f=>f.op==='begin-redo').lsn,10)
  assert.deepEqual(trace.at(-1).log.find(r=>r.lsn===50),cp)
})
