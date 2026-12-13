// Optional browser regression test. Run from the repository root after building.
// Sample the Web Animations timeline directly so timing checks do not depend
// on how fast the test machine can draw frames.
const {chromium}=require('playwright')
const {pathToFileURL}=require('node:url')
const assert=require('node:assert/strict')
;(async()=>{
 const root=pathToFileURL(process.cwd()+'/').href
 const {setup,simulate,writeFrames,scenarios,crashAgain}=await import(root+'sim/engine.js')
 const b=await chromium.launch({channel:'chrome',headless:true})
 try{
 const p=await b.newPage({viewport:{width:1440,height:900},reducedMotion:'no-preference'})
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 p.setDefaultTimeout(15000)
 await p.goto(root+'index.html')
 const el=q=>p.locator(q)
 await el('#play').waitFor({timeout:15000})
 let count=0,inspected=0
 for(const [i,s] of scenarios.entries()){
  await el('#scenario').click()
  await el('[data-do=case-'+i+']').click()
  await el('#watch').click()
  await el('#play').click()
  const c=setup(i),fs=[...writeFrames(c),...simulate(c)]

  const audit=async(trace)=>el('#seek').evaluate((seek,fs)=>{
    const $=q=>document.querySelector(q)
    const all=q=>[...document.querySelectorAll(q)],opacity=e=>+getComputedStyle(e).opacity
    let checks=0
    if(+seek.max!==fs.length-1)throw new Error("Timeline length mismatch")
    for(const [j,f] of fs.entries()){
      const prev=fs[j-1]
      const ok=(v,msg)=>{checks++;if(!v)throw new Error(f.title+' '+msg)}
      seek.value=j
      seek.dispatchEvent(new Event('input'))
      ok($('#title').textContent===f.title,'frame')
      const tracks=document.getAnimations().filter(a=>a.effect?.target.closest('#board,#sequence'))
      const lead=$('#phase-intro')?2200:0
      const time=n=>{for(const a of tracks){a.pause();a.currentTime=n+lead}}
      ok(tracks.length>0,'no motion')
      time(100)
      if(prev&&f.op!=='crash'){
        for(const [selector,key] of [['#live-tx','tt'],['#live-dirty','dpt']]){
          const lost=Object.keys(prev[key]).filter(id=>!(id in f[key]))
          if(lost.length){
            ok(opacity($(selector))===0,'table jumped early')
            const old=all('.retiring .tx,.retiring .letter').map(e=>e.textContent)
            for(const id of lost)ok(old.includes(key==='tt'?'T'+id:id),'no previous row '+id+' '+old)
          }
        }
      }
      if(f.op==='read-end'){
        ok($('#wal [data-record="'+f.lsn+'"]').getAttribute('data-cue')==='1','read END first')
        if(f.tt[f.tx])ok(!!$('#live-tx [data-device="tt-'+f.tx+'"]'),'missing T before END')
      }
      if(f.phase===3&&['apply','skip'].includes(f.op)){
        const verdict=$('.decision-result')
        const resultTime=verdict.getAnimations().find(a=>a.effect.getKeyframes().some(k=>k.opacity==='0')).effect.getTiming().delay
        time(resultTime-10)
        ok(opacity(verdict)===0,'result shown before test')
        if(f.op==='apply')ok(opacity($('#frames [data-pg="'+f.page+'"] b'))===0,'value changed before verdict')
        if(f.checkedPage)ok(opacity($('#live-dirty [data-pg="'+f.page+'"] > :last-child'))===0,'bound changed before verdict')
      }
      if(f.op==='revert'){
        const source=$('#frames [data-pg="'+f.page+'"] .page-lsn')
        time(2200)
        ok(opacity(source)===0&&opacity($('#wal .added'))===0,'pageLSN before CLR')
        time(2900)
        ok(opacity(source)===0&&opacity($('#wal .added'))===1,'missing CLR before LSN')
        time(4390)
        ok(opacity($('#live-tx [data-device="tt-'+f.tx+'"] .last'))===1,'lastLSN not set')
        ok(opacity($('#live-tx [data-device="tt-'+f.tx+'"] .undo-nxt'))===0,'undo pointer too early')
      }
      time(20000)
      for(const e of all('#live-tx,#live-dirty,#wal .line,#live-tx .line,#live-dirty .line,#frames .line'))ok(opacity(e)===1,'not revealed '+e.outerHTML.slice(0,66))
      for(const e of all('#motion-layer .departing'))ok(opacity(e)===0,'stale row')
      ok(!/undefined|NaN/.test($('#board').textContent),'bad text')
    }
    return checks
  },trace)
  let checks=await audit(fs),total=fs.length
  for(const [idx,f] of fs.entries()){
    if(!['revert','end'].includes(f.op))continue
    await el('#seek').evaluate((seek,n)=>{seek.value=n;seek.dispatchEvent(new Event('input'))},idx)
    await el('#recrash').click()
    const other=crashAgain(f,i)
    checks+=await audit(other)
    total+=other.length
    await el('#recrash').click()
  }
  console.log(s.name,total,checks)
  count+=total;inspected+=checks
 }
 assert.deepEqual(errors,[])
 console.log('Animated frames and checks',count,inspected)
 }finally{await b.close()}
})().catch(err=>{console.error(err);process.exitCode=1})
