import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setup,simulate,writeFrames,crashAgain,flushBuffer} from '../sim/engine.js'
import {logDetails,transactionIds,operationCells,mergeTable} from '../sim/board.js'

test('The linked simulator credit stays in the header next to the inventor attribution',()=>{
  const html=readFileSync(new URL('../sim/index.html',import.meta.url),'utf8')
  const header=html.slice(html.indexOf('<header>'),html.indexOf('</header>'))
  assert.match(header,/Developed by <a [^>]*href="https:\/\/wscrony\.github\.io\/"[^>]*>Wook-Shin Han<\/a> &amp; Codex/)
  assert.match(header,/C\. Mohan<\/a><small>Main inventor of ARIES/)
})

function entries(frame){
  const html=logDetails(frame)
  assert.equal(html.match(/<span>prevLSN<\/span>/g).length,2)
  return Array.from(html.matchAll(/data-device="((?:lsn|buffered)-\d+)"/g),m=>m[1])
}

test('The expanded view keeps each record in exactly one log across a flush',()=>{
  const [before,crash]=simulate(setup())
  const disk=['lsn-10','lsn-20','lsn-30','lsn-40','lsn-50','lsn-60']
  assert.deepEqual(entries(before),['buffered-70','buffered-80',...disk])
  assert.deepEqual(entries(crash),disk)
  assert.deepEqual(entries(flushBuffer(before)[0]),[...disk,'lsn-70','lsn-80'])
})

test('The full log keeps checkpoint and restart records accessible',()=>{
  const trace=simulate(setup(1))
  const end=trace.at(-1)
  assert.equal(entries(end).length,end.log.length)
  assert.match(logDetails(end),/BEGIN_CKPT.*END_CKPT.*After restart.*CLR/)
})

test('A crash reports only the records in its own buffer, including system records',()=>{
  const trace=simulate(setup())
  assert.deepEqual(trace[1].lost,[70,80])
  assert.deepEqual(crashAgain(trace.at(-3),0)[1].lost,[])
  const pending=writeFrames(setup(1)).find(f=>f.buffer.at(-1)?.type==='END_CKPT')
  const crash=simulate({...pending,index:1,cutoff:pending.log.length})[1]
  assert.deepEqual(crash.lost,pending.buffer.map(r=>r.lsn))
  assert.ok(crash.lost.includes(80))
})

test('Checkpoint rows span transaction columns without adding a fictitious transaction',()=>{
  const {schedule}=setup()
  const ids=transactionIds(schedule)
  assert.deepEqual(ids,[1,2])
  const rows=schedule.filter(r=>!r.tx).map(r=>operationCells(ids,r,'operation'))
  assert.equal(rows.length,2)
  assert.match(rows[0],/span 2.*Begin checkpoint/)
  assert.match(rows[1],/span 2.*End checkpoint/)
})

test('A crash at BEGIN_CKPT can have a system operation before any transaction',()=>{
  const {schedule}=setup(4,1)
  const ids=transactionIds(schedule)
  assert.deepEqual(ids,[])
  assert.equal(schedule.length,1)
  assert.match(operationCells(ids,schedule[0],'operation'),/span 1.*Begin checkpoint/)
})

test('END_CKPT carries both table counts from the log buffer into the WAL and through a crash',()=>{
  for(const [index,n,txs,pages] of [[0,50,2,2],[1,80,1,2]]){
    const config=setup(index)
    const staged=writeFrames(config).find(f=>f.buffer.at(-1)?.lsn===n)
    const frames=[staged,...simulate(config)]
    for(const f of frames){
      const html=logDetails(f)
      const id=(f===staged?'buffered-':'lsn-')+n
      const row=html.split('data-device="'+id+'"')[1].split('</button>')[0]
      assert.match(row,/END_CKPT/)
      assert.ok(row.includes('TT · '+txs))
      assert.ok(row.includes('DPT · '+pages))
    }
  }
})

test('The merge view identifies the winning source and the lost update in each example',()=>{
  const basic=mergeTable(simulate(setup()).find(f=>f.merge))
  assert.match(basic,/from-saved" data-device="merge-tt-1"/)
  assert.match(basic,/from-scan" data-device="merge-tt-2"[^>]*scan 40, saved 20, use 40 from scan/)
  assert.ok(basic.includes('<span class="unused">20</span><b>40</b>'))
  assert.match(basic,/from-scan" data-device="merge-dpt-C"/)
  for(const page of ['A','B'])assert.ok(basic.includes('from-saved" data-device="merge-dpt-'+page+'"'))
  const twice=mergeTable(simulate(setup(4)).find(f=>f.merge))
  assert.match(twice,/merge-dpt-A"[^>]*scan 20, saved 30, use 30 from saved/)
})
