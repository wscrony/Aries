import test from 'node:test'
import assert from 'node:assert/strict'
import {simulate,setup,writeFrames,scenarios,crashAgain,readPage,flushBuffer} from '../sim/engine.js'
import {describe} from '../sim/steps.js'

function verify(trace){
  for(const [i,f] of trace.entries()){
    const snapshot=structuredClone(f)
    const cues=describe(f,trace[i-1])
    assert.ok(cues.length===2||cues.length===3)
    assert.doesNotMatch(JSON.stringify(cues),/undefined|NaN|Infinity/)
    for(const [step,c] of cues.entries()){
      assert.ok(c.label&&c.value&&c.target)
      if(c.carry)assert.ok(c.from<step)
      if(c.target.startsWith('#wal ')){
        const n=Number(c.target.match(/"(\d+)"/)[1])
        assert.ok(f.log.some(r=>r.lsn===n))
      }
    }
    assert.deepEqual(snapshot,f)
  }
}
test('The guide describes each operation without mutating playback or restart state',()=>{
  for(const [i] of scenarios.entries()){
    const config=setup(i)
    const before=writeFrames(config)
    const trace=simulate(config)
    verify([...before,...trace])
    for(const f of trace.slice(2))verify(crashAgain(f,i))
    for(const f of before)verify(simulate({...f,index:i,cutoff:f.log.length}))
  }
})
test('Analysis shows the first durable record until the master pointer is published',()=>{
  const writes=writeFrames(setup(1))
  for(const [op,expected] of [['checkpoint',10],['publish',60]]){
    const f=writes.find(frame=>frame.op===op)
    const restart=simulate({...f,index:1,cutoff:f.log.length})
    assert.equal(restart[2].op,'master')
    assert.equal(restart[2].lsn,expected)
    assert.deepEqual(restart[2].tt,{})
    const cues=describe(restart[2],restart[1])
    assert.equal(cues[0].value,op==='publish'?'LSN 60':'No pointer')
    assert.equal(cues[1].value,'LSN '+expected)
  }
  const publication=writes.findIndex(f=>f.op==='publish')
  assert.deepEqual(describe(writes[publication],writes[publication-1]).map(c=>c.value),['LSN 80','LSN 60','LSN 60'])
})
test('Normal execution animates the link into prevLSN and the new LSN back to the same TT cell',()=>{
  const trace=writeFrames(setup())
  const i=trace.findIndex(f=>f.op==='copy-prev'&&f.lsn===40)
  const edit=describe(trace[i-1],trace[i-2])
  assert.deepEqual(edit.map(c=>c.value),['Page C','300 → 340','recLSN 40'])
  const copy=describe(trace[i],trace[i-1])
  const advance=describe(trace[i+1],trace[i])
  const tail='#live-tx [data-device="tt-2"] .last'
  assert.deepEqual(copy.map(c=>c.target),[tail,'#volatile-log [data-record="40"] .prev-lsn'])
  assert.equal(copy[1].carry,'20')
  assert.deepEqual(advance.map(c=>c.target),['#volatile-log [data-record="40"] > b',tail,'#frames [data-pg="C"] .page-lsn'])
  assert.equal(advance[1].carry,'40')
  assert.equal(advance[1].value,'20 → 40')
  assert.equal(advance[2].value,'0 → 40')
})
test('A scan, replay, skip and reversal each display the concrete decision',()=>{
  const trace=simulate(setup())
  const cuesFor=op=>{
    const n=trace.findIndex(f=>f.op===op)
    return describe(trace[n],trace[n-1]).map(c=>c.value)
  }
  assert.deepEqual(cuesFor('register'),['prevLSN 20','20'])
  assert.deepEqual(cuesFor('scan'),['LSN 40','20 → 40'])
  assert.deepEqual(cuesFor('dirty'),['LSN 40','recLSN 40'])
  assert.deepEqual(cuesFor('apply'),['T1 UPDATE','0 < 10','100 → 150'])
  assert.deepEqual(cuesFor('skip'),['T2 UPDATE','20 ≥ 20','20 → 21'])
  assert.deepEqual(cuesFor('revert'),['T2 · C','340 → 300','CLR 200'])
})
test('Analysis reads END 60 while T1 exists and removes only T1 on the next step',()=>{
  const trace=simulate(setup())
  const i=trace.findIndex(f=>f.op==='read-end')
  const [merged,read,removed]=trace.slice(i-1,i+2)
  assert.deepEqual(describe(read,merged).map(c=>c.target),['#wal [data-record="60"]','#live-tx [data-device="tt-1"]'])
  assert.deepEqual(read.tt,merged.tt)
  assert.deepEqual(describe(removed,read).map(c=>c.target),['#wal [data-record="60"]','#live-tt .caption','#live-dpt .caption'])
  assert.deepEqual(removed.tt,{2:merged.tt[2]})
  assert.deepEqual(removed.dpt,merged.dpt)
  assert.deepEqual(removed.log,merged.log)
  assert.deepEqual(removed.disk,merged.disk)
  assert.deepEqual(removed.memory,{})
})
test('The animation reads prevLSN, then LSN from the same WAL row before setting recLSN',()=>{
  const trace=simulate(setup())
  const cues=trace.flatMap((f,i)=>f.phase===2&&f.lsn===40?[describe(f,trace[i-1])]:[])
  assert.deepEqual(cues.map(([source])=>source.target),[
    '#wal [data-record="40"] .prev-lsn',
    '#wal [data-record="40"] > b',
    '#wal [data-record="40"] > b'
  ])
  assert.deepEqual(cues.map(([,dest])=>dest.carry),['20','40','LSN 40'])
  assert.match(cues[0][1].target,/undo-nxt/)
  assert.equal(cues[0][1].target,cues[1][1].target)
  assert.match(cues[2][1].target,/live-dirty/)
})
test('Manual branches show the actual durable boundary for a full or partial flush',()=>{
  const before=simulate(setup())[0]
  assert.equal(describe(flushBuffer(before)[0],before)[2].value,'60 → 80')
  const hitA=readPage(before,'A')[0]
  const hitB=readPage(hitA,'B')[0]
  const events=readPage(hitB,'D')
  verify([before,hitA,hitB,...events])
  assert.equal(describe(events[0],hitB)[2].value,'60 → 70')
})

test('The two tables flow into the buffered END record before that record reaches the WAL',()=>{
  const frames=writeFrames(setup())
  const i=frames.findIndex(f=>f.op==='checkpoint')
  const staged=describe(frames[i-1],frames[i-2])
  assert.deepEqual(staged.map(c=>c.value),['lastLSN 40','recLSN 40','lastLSN 20'])
  const capture=frames.find(f=>f.op==='capture')
  assert.deepEqual(capture.captured.dpt,{A:10,B:20})
  assert.equal(capture.captured.tt[2].last,20)
  assert.match(staged[2].target,/#volatile-log .*50/)
  assert.match(describe(frames[i],frames[i-1])[1].target,/#wal .*50/)
})

test('A requested page C flush still leaves the early snapshot visible while END_CKPT is staged',()=>{
  const writes=writeFrames(setup(0,8,{C:40},2))
  verify(writes)
  const staged=writes.find(f=>f.op==='buffer'&&f.lsn===50)
  assert.equal(staged.dpt.C,40)
  assert.equal(staged.buffer.at(-1).dpt.C,undefined)
  assert.equal(writes.at(-1).disk.C.lsn,40)
})
