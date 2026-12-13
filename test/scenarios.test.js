import test from 'node:test'
import assert from 'node:assert/strict'
import {scenarios,setup,simulate,writeFrames} from '../sim/engine.js'
import {describe} from '../sim/steps.js'

// Hand-computed traces independent of the code that generates WAL records.
// TT rows are [transaction ID, lastLSN, UndoNxtLSN]. The only survivors
// of Analysis in these five default runs are unprepared transactions.
const examples=[
  {name:'Basic recovery',master:30,tt:[[2,40,40]],dpt:{A:10,B:20,C:40},redo:10,
    apply:[10,40],check:[20],filter:[],undo:[40,20],values:[150,200,300,400,500,600]},
  {name:'Checkpoint',master:60,tt:[[3,110,110]],dpt:{A:20,C:70,B:90},redo:20,
    apply:[20,70,110],check:[90],filter:[30],undo:[110,90],values:[140,200,360,400,500,600]},
  {name:'Interrupted rollback',master:null,tt:[[2,70,20],[3,40,40]],dpt:{A:10,B:20,C:50},redo:10,
    apply:[20,70],check:[10,50],filter:[40],undo:[40,20],values:[125,200,300,400,500,600]},
  {name:'Buffer replacement',master:null,tt:[[2,40,40]],dpt:{D:10,E:20,F:40},redo:10,
    apply:[10,20,40],check:[],filter:[],undo:[40,20],values:[100,200,300,450,500,600]},
  {name:'Dirty twice',master:10,tt:[],dpt:{A:30},redo:30,
    apply:[30],check:[],filter:[],undo:[],values:[140,200,300,400,500,600]}
]

test('Reference traces cover the full scenario menu',()=>{
  assert.deepEqual(scenarios.map(s=>s.name),examples.map(s=>s.name))
})

for(const [i,e] of examples.entries()){
  test(e.name+' matches the reference analysis, redo decisions, undo order and page values',()=>{
    const frames=simulate(setup(i))
    const analysis=frames.find(f=>f.op==='classify')
    assert.equal(analysis.master,e.master)
    assert.deepEqual(analysis.tt,Object.fromEntries(e.tt.map(([id,last,undoNxtLSN])=>
      [id,{state:'U',last,undoNxtLSN}])))
    assert.deepEqual(analysis.dpt,e.dpt)
    assert.equal(analysis.redoLSN,e.redo)
    const lsns=predicate=>frames.filter(predicate).map(f=>f.lsn)
    assert.deepEqual(lsns(f=>f.op==='apply'),e.apply)
    assert.deepEqual(lsns(f=>f.op==='skip'&&f.checkedPage),e.check)
    assert.deepEqual(lsns(f=>f.op==='skip'&&!f.checkedPage),e.filter)
    assert.deepEqual(lsns(f=>f.op==='revert'),e.undo)
    const disk=frames.at(-1).disk
    assert.deepEqual([disk.A,disk.B,disk.C,disk.D,disk.E,disk.F].map(p=>p.value),e.values)
  })
}

test('Figure 11 raises the bound once and filters the next covered update without accessing A',()=>{
  const frames=simulate(setup(2))
  const i=frames.findIndex(f=>f.op==='skip'&&f.lsn===10)
  const first=frames[i],prev=frames[i-1]
  assert.equal(prev.dpt.A,10)
  assert.equal(first.memory.A.lsn,40)
  assert.equal(first.dpt.A,41)
  assert.deepEqual(first.memory,prev.memory)
  assert.deepEqual(first.log,prev.log)
  assert.deepEqual(describe(first,prev).map(c=>c.value),['T1 UPDATE','40 ≥ 10','10 → 41'])
  const j=frames.findIndex(f=>f.op==='skip'&&f.lsn===40)
  assert.equal(frames[j].dpt.A,41)
  assert.deepEqual(frames[j].lru,frames[j-1].lru)
  assert.equal(describe(frames[j],frames[j-1])[2].value,'No page read')
  const undo=frames.find(f=>f.op==='revert'&&f.page==='A')
  assert.equal(undo.dpt.A,200)
  assert.equal(undo.memory.A.lsn,200)
})

test('A bound between log records lets later changes through, including a CLR',()=>{
  const frames=simulate(setup(2))
  const first=frames.find(f=>f.op==='skip'&&f.page==='C')
  const replay=frames.find(f=>f.op==='apply'&&f.page==='C')
  assert.equal(first.dpt.C,51)
  assert.equal(replay.lsn,70)
  assert.deepEqual(replay.memory.C,{lsn:70,value:300})
  assert.equal(replay.dpt.C,51)
})

test('A CLR written to disk before the crash never becomes a second undo target',()=>{
  const c=setup(2,7,{C:70})
  const writes=writeFrames(c)
  const staged=writes.find(f=>f.op==='append-page'&&f.lsn===70)
  assert.equal(staged.tt[2].undoNxtLSN,50)
  assert.equal(staged.buffer.at(-1).undoNxtLSN,20)
  assert.equal(writes.find(f=>f.op==='advance-last'&&f.lsn===70).tt[2].undoNxtLSN,20)
  assert.match(staged.why,/CLR 70/)
  const saved=writes.find(f=>f.op==='flush'&&f.page==='C')
  assert.match(saved.why,/UndoNxtLSN 20/)
  const f=simulate(c)
  assert.equal(f.find(s=>s.op==='skip'&&s.lsn===50).dpt.C,71)
  assert.deepEqual(f.filter(s=>s.op==='revert').map(s=>s.lsn),[40,20])
})

test('An empty WAL and an incomplete checkpoint both recover without any data page access',()=>{
  const c=setup(4,1)
  const empty=writeFrames(c).find(f=>f.op==='buffer')
  for(const state of [c,{...empty,index:4,cutoff:0}]){
    const frames=simulate(state)
    assert.equal(frames[1].master,null)
    assert.equal(frames.find(f=>f.op==='classify').redoLSN,null)
    assert.deepEqual(frames.at(-1).disk,c.disk)
    assert.ok(!frames.some(f=>f.op==='load'||f.op==='revert'))
  }
})
