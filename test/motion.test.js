import test from 'node:test'
import assert from 'node:assert/strict'
import {setup,simulate,crashAgain,scenarios} from '../sim/engine.js'
import {redoTiming} from '../sim/motion.js'

test('Redo speeds up per page decision, counting a fetch and its test together',()=>{
  const trace=simulate(setup(1))
  const checks=trace.flatMap((f,i)=>{
    const t=redoTiming(trace,i)
    return t?[[f.op,f.lsn,t.gap]]:[]
  })
  assert.deepEqual(checks,[
    ['load',20,2000],['apply',20,2000],
    ['skip',30,1500],
    ['load',70,1050],['apply',70,1050],
    ['load',90,675],['skip',90,675],['apply',110,675]
  ])
})

test('Replaying a check preserves its pace and another crash restarts the progression',()=>{
  const trace=simulate(setup())
  const first=trace.findIndex(f=>f.op==='apply')
  const last=trace.findLastIndex(f=>f.op==='apply')
  const original=redoTiming(trace,first)
  assert.equal(redoTiming(trace,last).gap,1050)
  assert.deepEqual(redoTiming(trace,first),original)
  const restart=crashAgain(trace[last],0)
  assert.deepEqual(redoTiming(restart,restart.findIndex(f=>f.op==='apply')),original)
})

test('Each Redo verdict precedes the next row and the last result precedes the page change',()=>{
  for(const [index] of scenarios.entries()){
    const trace=simulate(setup(index))
    for(const [i,f] of trace.entries()){
      const timing=redoTiming(trace,i)
      if(f.phase!==3||!['load','apply','skip'].includes(f.op)){
        assert.equal(timing,null)
        continue
      }
      const {gap,verdict,check,action,extra}=timing
      assert.ok(verdict>0&&verdict+160<gap)
      assert.ok(check<action)
      assert.ok(180+3*gap+160<action-140)
      assert.equal(action-extra,2680)
    }
  }
})
