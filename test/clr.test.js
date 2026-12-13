import test from 'node:test'
import assert from 'node:assert/strict'
import {setup,simulate,crashAgain} from '../sim/engine.js'
import {decisionFor,describe} from '../sim/steps.js'
import {decisionTable} from '../sim/board.js'

test('CLR 200 copies the transaction tail and UPDATE 40’s predecessor from different cells',()=>{
  const trace=simulate(setup())
  const i=trace.findIndex(f=>f.op==='clr-prev')
  const [start,first,second,saved]=trace.slice(i-1,i+3)
  assert.deepEqual([first.op,second.op,saved.op],['clr-prev','clr-next','revert'])
  for(const draft of [first,second]){
    for(const k of ['log','buffer','memory','disk','tt','work','dpt'])assert.deepEqual(draft[k],start[k])
    assert.equal(draft.draft.lsn,200)
    assert.equal(draft.draft.prev,40)
    assert.equal(draft.draft.undo,40)
  }
  assert.equal('undoNxtLSN' in first.draft,false)
  assert.equal(second.draft.undoNxtLSN,20)
  assert.deepEqual(describe(first,start).map(c=>[c.target,c.carry]),[
    ['#live-tx [data-device="tt-2"] .last',''],['#clr-prev','40']
  ])
  assert.deepEqual(describe(second,first).map(c=>[c.target,c.carry]),[
    ['#wal [data-record="40"] .prev-lsn',''],['#clr-next','20']
  ])
  assert.deepEqual(saved.log.at(-1),second.draft)
  const panel=decisionFor(saved,second)
  assert.deepEqual(panel.routes.map(r=>[r.source,r.target,r.old,r.result]),[
    ['#wal [data-record="200"] > b','#live-tx [data-device="tt-2"] .last',40,200],
    ['#wal [data-record="40"] .prev-lsn','#live-tx [data-device="tt-2"] .undo-nxt',40,20]
  ])
  assert.equal(saved.memory.C.lsn,200)
  assert.deepEqual(saved.work,{2:20})
})

test('CLR 210 links to CLR 200 even when undoing UPDATE 20, and copies zero explicitly',()=>{
  const trace=simulate(setup())
  const i=trace.findIndex(f=>f.draft?.lsn===210)
  const [first,second,saved,end]=trace.slice(i,i+4)
  assert.equal(first.lsn,20)
  assert.equal(first.draft.prev,200)
  assert.equal(second.draft.undoNxtLSN,0)
  assert.equal(describe(second,first)[1].carry,'0')
  assert.match(decisionTable(decisionFor(second,first)),/id="clr-next">0</)
  assert.deepEqual(saved.tt[2],{state:'U',last:210,undoNxtLSN:0})
  assert.deepEqual(saved.work,{})
  assert.equal(end.op,'end')
  assert.equal(end.log.at(-1).prev,210)
  assert.deepEqual(end.tt,{})
})

test('A crash drops either draft but resumes past a saved CLR',()=>{
  const trace=simulate(setup())
  const undo=f=>crashAgain(f,0).filter(s=>s.op==='revert').map(s=>s.lsn)
  for(const stage of ['clr-prev','clr-next','revert']){
    const [a,b]=trace.filter(f=>f.op===stage)
    assert.deepEqual(undo(a),stage==='revert'?[20]:[40,20])
    assert.deepEqual(undo(b),stage==='revert'?[]:[20])
  }
})

test('An interrupted rollback uses T2’s own tail even after T3 has logged END',()=>{
  const trace=simulate(setup(2))
  const first=trace.find(f=>f.tx===2&&f.op==='clr-prev')
  assert.equal(first.log.at(-1).lsn,210)
  assert.equal(first.log.at(-1).tx,3)
  assert.equal(first.draft.prev,70)
  assert.equal(first.draft.undo,20)
  assert.equal(first.draft.lsn,220)
  const next=trace.find(f=>f.tx===2&&f.op==='clr-next')
  assert.equal(next.draft.undoNxtLSN,0)
  assert.equal(simulate(setup(4)).some(f=>f.draft),false)
})
