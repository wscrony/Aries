import test from 'node:test'
import assert from 'node:assert/strict'
import {analyzeRecord,finishAnalysis} from '../sim/analysis.js'
import {simulate,setup,crashAgain,records} from '../sim/engine.js'

test('Figure 10 exposes three separate snapshots of LSN 40 before merging at 50',()=>{
  const trace=simulate(setup())
  const analysis=trace.filter(f=>f.phase===2)
  const [master,insert,update,dirty,merge]=analysis
  assert.deepEqual(analysis.slice(0,5).map(f=>[f.op,f.lsn]),[
    ['master',30],['register',40],['scan',40],['dirty',40],['checkpoint',50]
  ])
  assert.deepEqual(master.tt,{})
  const record=master.log.find(r=>r.lsn===40)
  assert.equal(record.prev,20)
  assert.ok(record.prev<master.lsn)
  assert.deepEqual(insert.tt,{2:{state:'U',last:40,undoNxtLSN:20}})
  assert.deepEqual(insert.dpt,{})
  assert.deepEqual(update.tt,{2:{state:'U',last:40,undoNxtLSN:40}})
  assert.deepEqual(update.dpt,{})
  assert.deepEqual(dirty.tt,update.tt)
  assert.deepEqual(dirty.dpt,{C:40})
  assert.deepEqual(merge.tt[2],update.tt[2])
  assert.equal(merge.dpt.C,40)
  for(const f of [insert,update,dirty]){
    assert.deepEqual(f.log,master.log)
    assert.deepEqual(f.disk,master.disk)
    assert.deepEqual(f.memory,{})
    assert.deepEqual(f.work,{})
  }
})

test('Registration can read prevLSN directly without the prior log or a checkpoint',()=>{
  const update=records().find(r=>r.lsn===40)
  for(const r of [update,{...update,lsn:180,prev:65}]){
    const tt={},dpt={},observed=[]
    const {lsn,prev}=r
    analyzeRecord(tt,dpt,r,op=>observed.push([op,tt[2].last,tt[2].undoNxtLSN,dpt.C]))
    assert.deepEqual(observed,[
      ['register',lsn,prev,undefined],
      ['scan',lsn,lsn,undefined],
      ['dirty',lsn,lsn,lsn]
    ])
    assert.equal(r.prev,prev)
  }
})

test('Analysis only inserts missing entries and honors non-redoable records',()=>{
  const tt={},dpt={},steps=[]
  const scan=r=>analyzeRecord(tt,dpt,r,op=>steps.push([r.lsn,op]))
  scan({type:'UPDATE',tx:1,page:'A',lsn:10,prev:0})
  scan({type:'UPDATE',tx:1,page:'A',lsn:20,prev:10})
  scan({type:'CLR',tx:1,page:'A',lsn:30,prev:20,undoNxtLSN:10})
  scan({type:'UPDATE',tx:1,page:'B',lsn:40,prev:30,redoable:false})
  assert.deepEqual(steps,[[10,'register'],[10,'scan'],[10,'dirty'],[20,'scan'],[30,'scan'],[40,'scan']])
  assert.deepEqual(dpt,{A:10})
})

test('Fig. 10 keeps an existing TT row regardless of LSN comparison and copies saved page recLSNs',()=>{
  const tt={1:{state:'P',last:40,undoNxtLSN:20}},dpt={A:20,C:40}
  const saved={type:'END_CKPT',tt:{1:{state:'U',last:40,undoNxtLSN:40},2:{state:'U',last:10,undoNxtLSN:10}},dpt:{A:30,B:10}}
  const m=analyzeRecord(tt,dpt,saved)
  assert.deepEqual(tt[1],{state:'P',last:40,undoNxtLSN:20})
  assert.deepEqual(tt[2],saved.tt[2])
  assert.deepEqual(dpt,{A:30,B:10,C:40})
  tt[2].last=60
  assert.equal(saved.tt[2].last,10)
  assert.equal(m.scan.dpt.A,20)
})

test('Dirty twice uses the newer saved recLSN after a page flush',()=>{
  const trace=simulate(setup(4))
  const step=trace.find(f=>f.merge)
  assert.equal(step.merge.scan.dpt.A,20)
  assert.equal(step.merge.saved.dpt.A,30)
  assert.equal(step.dpt.A,30)
  assert.equal(trace.find(f=>f.op==='classify').redoLSN,30)
  assert.deepEqual(trace.filter(f=>f.phase===3&&f.op==='apply').map(f=>f.lsn),[30])
  assert.ok(!trace.some(f=>f.phase===3&&f.lsn===20))
  assert.equal(trace.at(-1).disk.A.value,140)
})

test('A second crash after the final CLR writes only the missing END during Analysis',()=>{
  const initial=simulate(setup())
  const clrs=initial.filter(f=>f.op==='revert')
  assert.deepEqual(clrs.map(f=>[f.tt[2].last,f.tt[2].undoNxtLSN]),[[200,20],[210,0]])
  const repeated=crashAgain(clrs[1],0)
  const closing=repeated.find(f=>f.op==='classify').generated[0]
  assert.equal(closing,220)
  assert.ok(repeated.some(f=>f.phase===3&&f.op==='pass'&&f.lsn===closing))
  const resumed=crashAgain(clrs[0],0)
  assert.deepEqual(resumed.find(f=>f.op==='begin-undo').work,{2:20})
  const done=crashAgain(clrs[1],0)
  const final=done.find(f=>f.op==='classify')
  assert.deepEqual(final.tt,{})
  assert.deepEqual(final.generated,[220])
  assert.deepEqual(final.log.at(-1),{lsn:220,tx:2,type:'END',prev:210})
  assert.ok(!done.some(f=>f.op==='revert'))
})

test('Figure 10 honors redo and undo flags, return of a file, prepared and rollback state',()=>{
  const tt={},dpt={}
  const read=r=>analyzeRecord(tt,dpt,r)
  read({type:'UPDATE',lsn:10,prev:0,tx:1,page:'A',redoable:false})
  read({type:'UPDATE',lsn:20,prev:10,tx:1,page:'B',undoable:false})
  read({type:'PREPARE',lsn:30,prev:20,tx:1})
  assert.deepEqual(tt[1],{state:'P',last:30,undoNxtLSN:10})
  assert.deepEqual(dpt,{B:20})
  read({type:'BEGIN_CKPT',lsn:40})
  read({type:'OSFILE_RETURN',lsn:50,pages:['B']})
  assert.equal(finishAnalysis(tt,dpt,assert.fail).redoLSN,null)
  assert.deepEqual(finishAnalysis(tt,dpt,assert.fail).prepared,[1])
  read({type:'ROLLBACK',lsn:60,tx:1,prev:30})
  assert.deepEqual(tt[1],{state:'U',last:60,undoNxtLSN:10})
  assert.deepEqual(finishAnalysis(tt,dpt,assert.fail).losers,[1])
  read({type:'END',lsn:70,tx:1,prev:60})
  assert.deepEqual(tt,{})
})

test('A first ROLLBACK or PREPARE initializes UndoNxtLSN from prevLSN',()=>{
  const tt={},dpt={}
  analyzeRecord(tt,dpt,{type:'PREPARE',lsn:40,tx:1,prev:10})
  analyzeRecord(tt,dpt,{type:'ROLLBACK',lsn:50,tx:2,prev:20})
  assert.deepEqual(tt,{1:{state:'P',last:40,undoNxtLSN:10},2:{state:'U',last:50,undoNxtLSN:20}})
  const result=finishAnalysis(tt,dpt,assert.fail)
  assert.deepEqual(result.prepared,[1])
  assert.deepEqual(result.losers,[2])
})

test('Prepared transactions stay in memory, including ones without undo work',()=>{
  const tt={1:{state:'P',last:10,undoNxtLSN:0}}
  assert.deepEqual(finishAnalysis(tt,{},assert.fail).prepared,[1])
  const trace=simulate(setup(1,4))
  assert.deepEqual(trace.at(-1).tt[1],{state:'P',last:40,undoNxtLSN:30})
  assert.deepEqual(trace.find(f=>f.op==='begin-undo').work,{})
  assert.equal(trace.at(-1).disk.A.value,140)
  assert.ok(!trace.some(f=>f.op==='revert'))
})
