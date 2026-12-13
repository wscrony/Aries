import test from 'node:test'
import assert from 'node:assert/strict'
import {setup,simulate,scenarios,crashAgain} from '../sim/engine.js'
import {decisionFor} from '../sim/steps.js'
import {decisionTable} from '../sim/board.js'

function decision(trace,op,lsn){
  const i=trace.findIndex(f=>f.op===op&&(lsn===undefined||f.lsn===lsn))
  assert.ok(i>=0,op+' '+lsn)
  return decisionFor(trace[i],trace[i-1])
}

test('Redo compares the merged DPT and scans every durable record from the minimum',()=>{
  const trace=simulate(setup())
  const start=decision(trace,'begin-redo')
  assert.deepEqual(start.rows.map(r=>[r.label,r.value,r.best]),[['C',40,40],['A',10,10],['B',20,10]])
  assert.equal(start.lsn,10)
  assert.match(decisionTable(start),/40 → 10.*Keep 10.*Scan WAL from LSN 10/)
  const redo=trace.filter(f=>f.phase===3)
  assert.ok(redo.every(f=>f.scanStart===10&&f.master===30))
  assert.deepEqual(redo.filter(f=>['apply','skip','pass'].includes(f.op)).map(f=>[f.op,f.lsn]),[
    ['apply',10],['skip',20],['pass',30],['apply',40],['pass',50],['pass',60]
  ])
  assert.equal(decision(trace,'pass',30).rows[0].value,'BEGIN_CKPT')
  assert.equal(decision(trace,'pass',60).result,'End of scan')
})

test('Redo shows pre-change values and short-circuits before fetching a page below its recLSN',()=>{
  const trace=simulate(setup())
  assert.equal(decision(trace,'load',10).rows[2].value,0)
  assert.equal(decision(trace,'apply',10).rows[2].value,'0 < 10')
  const skip=decision(trace,'skip',20)
  assert.deepEqual(skip.rows.map(r=>[r.value,r.pass]),[['recLSN 20',true],['20 ≥ 20',true],['20 < 20',false]])
  assert.equal(trace.find(f=>f.op==='skip').dpt.B,21)
  const checkpoint=simulate(setup(1))
  assert.equal(decision(checkpoint,'begin-redo').lsn,20)
  const early=decision(checkpoint,'skip',30)
  assert.deepEqual(early.rows.map(r=>r.pass),[true,false,null])
  assert.equal(early.rows[1].value,'30 ≥ 70')
  assert.equal(early.rows[2].value,'No page read')
  assert.equal(early.rows[2].source,null)
})

test('Undo chooses the largest eligible pointer, then compares the remaining work again',()=>{
  const trace=simulate(setup(2))
  const start=decision(trace,'begin-undo')
  assert.deepEqual(start.rows.map(r=>[r.label,r.value,r.best]),[['T2',20,20],['T3',40,40]])
  assert.match(decisionTable(start),/max\(20, 40\).*Undo next LSN 40/)
  assert.equal(decision(trace,'end').lsn,20)
  assert.equal(decision(simulate(setup()),'select-undo').lsn,20)
  const empty=simulate(setup(4,1))
  assert.match(decisionTable(decision(empty,'begin-redo')),/DPT is empty/)
  assert.match(decisionTable(decision(empty,'begin-undo')),/ToUndo is empty/)
})

test('The comparison panel agrees with the recovery trace after repeated crashes',()=>{
  function verify(trace){
    for(const [i,f] of trace.entries()){
      const d=decisionFor(f,trace[i-1])
      if(!d)continue
      assert.doesNotMatch(decisionTable(d),/undefined|NaN|Infinity/)
      if(d.kind==='clr'){
        for(const r of d.routes)if(r.result!==undefined)assert.equal(r.result,r.value)
      }else if(d.kind==='max'){
        const next=trace.slice(i+1).find(step=>['revert','follow'].includes(step.op))
        assert.equal(d.lsn,next?.lsn??null)
      }else if(d.kind==='min'){
        assert.equal(d.lsn,f.scanStart)
        const scan=trace.filter(step=>['apply','skip','pass'].includes(step.op))
        assert.deepEqual(scan.map(step=>step.lsn),f.log.slice(0,f.cut).map(r=>r.lsn).filter(n=>d.lsn&&n>=d.lsn))
      }else if(f.op!=='load'){
        assert.equal(d.rows.every(row=>row.pass===true),f.op==='apply')
      }
    }
  }
  for(const [i] of scenarios.entries()){
    const trace=simulate(setup(i))
    verify(trace)
    for(const f of trace.slice(2))verify(crashAgain(f,i))
  }
})
