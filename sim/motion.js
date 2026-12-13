import {describe,decisionFor} from './steps.js'

const $=id=>document.getElementById(id)
const ns='http://www.w3.org/2000/svg'
function svg(tag,attrs){
  const el=document.createElementNS(ns,tag)
  for(const [name,value] of Object.entries(attrs))el.setAttribute(name,value)
  return el
}
const beat=i=>180+1250*i
const soft='cubic-bezier(.2,.8,.3,1)'
const normalGap=675
const redoGaps=[2000,1500,1050,normalGap]

// Count completed page decisions in this pass, never renders. Fetching a
// page and testing it share one pace, even after a seek or Replay step.
export function redoTiming(trace,at){
  const frame=trace[at]
  if(frame.phase!==3||!['load','apply','skip'].includes(frame.op))return null
  let count=0
  for(let i=at-1;i>=0&&trace[i].phase===3&&count<redoGaps.length-1;i--){
    if(trace[i].op==='apply'||trace[i].op==='skip')count++
  }
  const gap=redoGaps[count],stretch=gap-normalGap
  // Give the reader time to check the operands before revealing Yes/No.
  // Keep the page change behind the third row and its verdict.
  return {gap,verdict:Math.round(gap*360/normalGap),
    check:beat(1)+2*stretch,action:beat(2)+3*stretch,extra:3*stretch}
}

// Motion only illustrates the current snapshot. No animation callback changes
// database state, so seeking or interrupting a step is always safe.
export function createMotion(board){
  const layer=$('motion-layer'),root=$('board'),guide=$('sequence')
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  const tracks=[]
  let rate=1,leadIn=0
  function clear(){
    for(const track of tracks)track.cancel()
    tracks.length=0
    layer.replaceChildren()
    root.querySelectorAll('[data-cue]').forEach(el=>el.removeAttribute('data-cue'))
  }
  function animate(el,frames,delay,duration,easing='linear'){
    if(reduced.matches)return
    const anim=el.animate(frames,{delay:delay+leadIn,duration,easing,fill:'backwards'})
    anim.playbackRate=rate
    tracks.push(anim)
  }
  // Share the playback clock so a paused or skipped introduction never
  // races a transfer or hides the first operation of the next phase.
  function introduce(intro){
    if(!intro||reduced.matches)return 0
    const screen=document.createElement('div')
    screen.id='phase-intro'
    screen.innerHTML=intro
    layer.append(screen)
    const duration=2200
    animate(screen,[{opacity:0},{opacity:1,offset:.1},{opacity:1,offset:.84},{opacity:0}],0,duration)
    animate(screen.firstElementChild,[
      {transform:'translateY(16px) scale(.97)'},
      {transform:'translateY(0) scale(1)'}
    ],0,380,soft)
    animate(screen.querySelector('.phase-timer'),[{transform:'scaleX(0)'},{transform:'scaleX(1)'}],0,duration)
    return duration
  }
  function relative(el){
    const base=root.getBoundingClientRect(),rect=el.getBoundingClientRect()
    return {x:rect.x-base.x,y:rect.y-base.y,w:rect.width,h:rect.height}
  }
  function place(el,box){
    Object.assign(el.style,{left:box.x+'px',top:box.y+'px',height:box.h+'px',width:box.w+'px'})
    layer.append(el)
  }
  function resolved(selector){
    const el=root.querySelector(selector)
    if(!el)return null
    const list=el.closest('#wal,#events')
    if(list){
      const r=el.getBoundingClientRect(),v=list.getBoundingClientRect()
      if(r.bottom>v.bottom+1||r.top<v.top-1)
        return list.id==='wal'?$('wal-device').querySelector('.caption'):$('schedule')
    }
    return el
  }

  // Draw a moving value along a curve between two visible pieces of data.
  // The path disappears after delivery so it never covers a table permanently.
  function transfer(source,target,text,arrival){
    if(!source||!target||source===target||reduced.matches)return
    const a=relative(source),b=relative(target)
    const dx=b.x+b.w/2-a.x-a.w/2,dy=b.y+b.h/2-a.y-a.h/2
    const across=Math.abs(dx)>Math.abs(dy)*.8
    const dir=Math.sign(dx)
    const x1=a.x+a.w*(across?(.5+.31*dir):.5),y1=a.y+a.h/2
    const x2=b.x+b.w*(across?(.5-.31*dir):.5),y2=b.y+b.h/2
    if(Math.hypot(x1-x2,y1-y2)<45)return
    const mx=(x1+x2)/2,my=(y1+y2)/2
    const bend=across&&Math.abs(dy)<46?-48:0
    const curve=across?[mx,y1+bend,mx,y2+bend]:[x1,my,x2,my]
    const path='M'+x1+' '+y1+' C'+curve.join(' ')+' '+x2+' '+y2
    const canvas=svg('svg',{class:'route',width:'100%',height:'100%'})
    const back=svg('path',{d:path,fill:'none',stroke:'white','stroke-width':6})
    const line=svg('path',{d:path,fill:'none',stroke:'currentColor','stroke-width':2.6,'stroke-linecap':'round'})
    const token=svg('g',{}),w=22+text.length*8.3
    const rect=svg('rect',{x:-w/2,y:-14,width:w,height:28,rx:8,fill:'currentColor',stroke:'white','stroke-width':1.6})
    const label=svg('text',{'text-anchor':'middle',fill:'white',y:4.5})
    label.textContent=text
    token.append(rect,label)
    canvas.append(back,line,token)
    layer.append(canvas)
    const length=line.getTotalLength()
    const start=arrival-940
    for(const stroke of [back,line]){
      stroke.style.strokeDasharray=length
      animate(stroke,[{strokeDashoffset:length},{strokeDashoffset:0}],start,940,'ease-in-out')
    }
    const points=Array.from({length:49},(_,i)=>{
      const pt=line.getPointAtLength(length*i/48)
      const x=Math.max(w/2,Math.min(root.clientWidth-w/2,pt.x))
      return {transform:'translate('+x+'px,'+pt.y+'px)'}
    })
    animate(token,points,start,940,'ease-in-out')
    animate(canvas,[{opacity:0},{opacity:1,offset:.09},{opacity:1,offset:.83},{opacity:0}],start,1120)
  }

  // Rebuild the old rows from the preceding snapshot, including on replay
  // and reverse seeks. A row must stay visible while its cause is being read.
  function departing(f,prev,at){
    if(!prev||reduced.matches)return []
    const crash=f.op==='crash'
    const ids=crash?['volatile-log','frames','live-tx','live-dirty']:f.flushed?['volatile-log']:[]
    const removed=new Set()
    function collect(id,prefix,old,live){
      const missing=Object.keys(old).filter(k=>!(k in live))
      if(!missing.length)return
      ids.push(id)
      for(const k of missing)removed.add(prefix+k)
    }
    if(!crash){
      collect('live-tx','tt-',prev.tt,f.tt)
      collect('live-dirty','dpt-',prev.dpt,f.dpt)
    }
    if(!ids.length)return []
    board.show(prev,at-1)
    return ids.map(id=>{
      const copy=$(id).cloneNode(true)
      copy.removeAttribute('id')
      copy.className='departing'
      copy.inert=true
      copy.querySelectorAll('button').forEach(el=>{
        if(removed.has(el.dataset.device))el.classList.add('retiring')
        for(const attr of [...el.attributes])if(attr.name!=='class')el.removeAttribute(attr.name)
        el.classList.remove('on','added','related')
      })
      return {id,copy}
    })
  }
  function disappear(f,clones){
    for(const [i,{id,copy}] of clones.entries()){
      const target=$(id),box=relative(target)
      const crash=f.op==='crash'
      const end=crash?650+i*100:800
      if(!copy.children.length)continue
      place(copy,box)
      copy.style.height='auto'
      if(!crash&&id!=='volatile-log'){
        const when=beat(id==='live-dirty'||f.flushed?2:1)
        const finish=when+650
        let shift=0
        for(const row of copy.children){
          if(row.classList.contains('retiring')){
            shift+=row.offsetHeight
            animate(row,[{backgroundColor:'var(--flash)',opacity:1},{backgroundColor:'#ffddd5',opacity:1,offset:.62},
              {transform:'translateX(10px)',opacity:0}],when-130,560,soft)
          }else if(shift){
            animate(row,[{transform:'translateY(0)'},{transform:'translateY(-'+shift+'px)'}],when+300,350,soft)
          }
        }
        animate(target,[{opacity:0},{opacity:1}],finish-50,100)
        animate(copy,[{opacity:1},{opacity:0}],finish-50,100)
        continue
      }
      animate(target,[{opacity:0},{opacity:1}],crash?end:beat(1),260)
      animate(copy,[
        {opacity:1,transform:'translateY(0)',background:'white'},
        {opacity:1,offset:.53,background:crash?'#ffe3dc':'#d9f7e9',transform:'translateY(0)'},
        {opacity:0,transform:'translateY('+(crash?'-10':'12')+'px)',background:'white'}
      ],0,end+100)
    }
  }
  function changeValue(cell,before,delay,extra=''){
    if(!cell||String(before)===cell.textContent||reduced.matches)return
    const old=document.createElement('span')
    old.className='old-value '+extra
    old.textContent=before
    place(old,relative(cell))
    animate(old,[{opacity:1,transform:'translateY(0)'},{opacity:0,transform:'translateY(-8px)'}],delay-140,160)
    animate(cell,[{opacity:0,transform:'translateY(8px)'},{opacity:1,transform:'translateY(0)'}],delay,360,soft)
  }
  function reveal(el,delay){
    if(el)animate(el,[{opacity:0},{opacity:1}],delay-160,320)
  }
  function changes(f,prev,action){
    if(!prev||reduced.matches)return
    const p=f.page,was=prev.memory[p],op=f.op
    if(was&&p&&['apply','edit-page','advance-last','revert'].includes(op)){
      const row=resolved('#frames [data-pg="'+p+'"]')
      const when=op==='apply'?action:beat(op==='revert'?1:op==='edit-page'?0:2)
      changeValue(row?.children[1],was.value,op==='edit-page'?beat(1):when)
      changeValue(row?.children[2],was.lsn,op==='revert'?beat(2)+330:when)
      changeValue(row?.children[3],was.latch?'X-latch':was.lsn===prev.disk[p].lsn?'Clean':'Dirty',when,'old-state')
    }
    if(op==='flush')for(const key of f.written||[]){
      const row=resolved('#disk-pages [data-pg="'+key+'"]')
      changeValue(row.children[1],prev.disk[key].value,beat(2))
      changeValue(row.children[2],prev.disk[key].lsn,beat(2))
      changeValue(resolved('#frames [data-pg="'+key+'"] > span:last-child'),'Dirty',beat(2),'old-state')
    }
    if(op==='load')reveal(resolved('#frames [data-pg="'+p+'"]'),action)
    if(op==='edit-page'&&f.firstDirty)reveal(resolved('#live-dirty [data-pg="'+p+'"]'),beat(0))
    if(op==='append-page')reveal(resolved('#volatile-log [data-record="'+f.lsn+'"]'),beat(1))
    if(op==='copy-prev'){
      const row=resolved('#volatile-log [data-record="'+f.lsn+'"]')
      reveal(row,beat(0))
      reveal(row.querySelector('.prev-lsn'),beat(1))
    }
    if(op==='advance-last'){
      const row=resolved('#live-tx [data-device="tt-'+f.tx+'"]')
      if(!prev.tt[f.tx])reveal(row,beat(1))
      else{
        changeValue(row.querySelector('.last'),prev.tt[f.tx].last,beat(1),'old-last')
        changeValue(row.querySelector('.undo-nxt'),prev.tt[f.tx].undoNxtLSN,beat(1),'old-nxt')
      }
    }
    if(op==='buffer'){
      reveal(resolved('#volatile-log [data-record="'+f.lsn+'"]'),beat(f.buffer.at(-1).type==='END_CKPT'?2:1))
      if(f.tx&&prev.tt[f.tx]){
        const row=resolved('#live-tx [data-device="tt-'+f.tx+'"]')
        changeValue(row.querySelector('.last'),prev.tt[f.tx].last,beat(2),'old-tail')
        changeValue(row.querySelector('.status'),prev.tt[f.tx].state,beat(2),'old-status')
      }
    }
    if(f.phase===2&&['register','scan','dirty','checkpoint'].includes(op)){
      for(const [id,t] of Object.entries(f.tt)){
        const row=resolved('#live-tx [data-device="tt-'+id+'"]')
        if(!prev.tt[id])reveal(row,beat(1))
        else{
          changeValue(row.querySelector('.status'),prev.tt[id].state,beat(1),'old-status')
          changeValue(row.querySelector('.last'),prev.tt[id].last,beat(1))
          changeValue(row.querySelector('.undo-nxt'),prev.tt[id].undoNxtLSN,beat(1),'old-undo')
        }
      }
      for(const key of Object.keys(f.dpt)){
        const row=resolved('#live-dirty [data-pg="'+key+'"]')
        if(!prev.dpt[key])reveal(row,beat(op==='dirty'?1:2))
        else if(prev.dpt[key]!==f.dpt[key])changeValue(row.lastElementChild,prev.dpt[key],beat(2))
      }
    }
    if(f.merge){
      for(const el of document.querySelectorAll('#merge-view .merge-row b')){
        const tt=el.closest('button').dataset.device.startsWith('merge-tt')
        reveal(el,beat(tt?1:2))
      }
    }
    if(f.checkedPage||op==='revert'){
      const row=resolved('#live-dirty [data-pg="'+p+'"]')
      if(!prev.dpt[p])reveal(row,action)
      else changeValue(row?.lastElementChild,prev.dpt[p],action)
    }
    if(op==='follow'){
      const row=resolved('#live-tx [data-device="tt-'+f.tx+'"]')
      if(row){
        changeValue(row.querySelector('.last'),prev.tt[f.tx].last,beat(2))
        changeValue(row.querySelector('.undo-nxt'),prev.tt[f.tx].undoNxtLSN,beat(2))
      }
    }
    if(op==='publish'){
      changeValue(resolved('#disk-meta [data-device="master"] b'),'Pending',beat(2),'old-pointer')
    }
    if(f.flushed){
      changeValue(resolved('#ram-meta [data-device="buffer"] b'),prev.log.at(-1)?.lsn||0,beat(2),'old-register')
    }
    if(f.flushed||f.generated?.length){
      const when=beat(f.flushed?1:op==='end'||op==='classify'?0:2)
      root.querySelectorAll('#wal .added').forEach((row,i)=>reveal(row,when+i*90))
    }
  }
  // Keep the draft out of both log displays. Animate real WAL fields back
  // to the transaction table only once the compensating record is saved.
  function clrCopies(d,prev){
    if(d?.kind!=='clr'||reduced.matches)return 0
    const panel=$('decision-view'),lines=panel.querySelectorAll('.clr-route')
    const flash=el=>[
      {backgroundColor:'transparent'},{backgroundColor:'var(--flash)',offset:.25},
      {backgroundColor:'var(--flash)',offset:.8},{backgroundColor:getComputedStyle(el).backgroundColor}
    ]
    for(const [i,r] of d.routes.entries()){
      if(!d.saved&&i!==d.active)continue
      const line=lines[i],arrow=line.querySelector('i')
      const t=d.saved?beat(3+i):beat(1)
      const origin=resolved(r.source),target=resolved(r.target)
      const source=origin?.classList.contains('caption')?line.querySelector('.clr-from b'):origin
      animate(line,flash(line),t-1060,1390)
      animate(arrow,[{opacity:0,transform:'translateX(-12px)'},{opacity:1,transform:'translateX(8px)',offset:.8},
        {opacity:1,transform:'translateX(0)'}],t-940,1060,soft)
      if(!d.saved){
        reveal(target,t)
        continue
      }
      reveal(line.querySelector('.clr-from b'),beat(2))
      reveal(line.querySelector('.clr-to b'),t)
      animate(source,flash(source),t-1060,1100)
      transfer(source,target,String(r.value),t)
      changeValue(target,r.old,t,i?'old-nxt':'old-tail')
      animate(target,flash(target),t,990)
    }
    if(!d.saved)return 0
    const oldTail=prev.log.at(-1).lsn
    changeValue(resolved('#ram-meta [data-device="buffer"] b'),oldTail,beat(2),'old-register')
    const pending=$('ram-meta').querySelector('[data-device="work"]').parentElement
    const old=document.createElement('span')
    old.className='old-value old-work'
    old.textContent='ToUndo  '+Object.values(prev.work).sort((a,b)=>b-a).join('  ')
    place(old,relative(pending))
    animate(old,[{opacity:1},{opacity:0}],beat(4)-140,160)
    reveal(pending,beat(4))
    reveal(panel.querySelector('.decision-result'),beat(4))
    return beat(4)-beat(2)
  }
  // Reveal the running minimum/maximum one row at a time. Wait for the
  // final comparison before sending the selected LSN to the WAL.
  function compare(d,timing){
    if(!d?.rows?.length)return 0
    const panel=$('decision-view'),test=d.kind==='test'
    const start=d.next?beat(2)+370:beat(0)
    const gap=timing?.gap??(test?normalGap:920)
    for(const [i,r] of d.rows.entries()){
      const t=start+gap*i
      const line=panel.querySelector('.decision-rows').children[i]
      reveal(line,t)
      const bar=line.querySelector('i')
      if(bar)animate(bar,[{transform:'scaleX(0)'},{transform:'scaleX(1)'}],t,460,soft)
      reveal(line.lastElementChild,t+(timing?.verdict??360))
      const cell=r.source&&resolved(r.source)
      if(cell&&r.pass!==null){
        const flash=[{backgroundColor:'transparent'},{backgroundColor:'var(--flash)',offset:.2},
          {backgroundColor:'var(--flash)',offset:.75},{backgroundColor:'transparent'}]
        animate(cell,flash,t-80,gap)
        animate(line,flash,t-80,gap)
      }
    }
    const done=start+gap*d.rows.length
    const result=panel.querySelector('.decision-result')
    reveal(result,done)
    const cursor=panel.querySelector('.cursor')
    if(cursor){
      const at=test?start:done+1050
      reveal(cursor,at)
      animate(cursor,[{transform:'scale(.85)'},{transform:'scale(1.15)',offset:.5},{transform:'scale(1)'}],at,370,soft)
    }
    if(test)return 0
    animate(panel.querySelector('.winner'),[
      {boxShadow:'none',color:'var(--ink)'},{boxShadow:'inset 3px 0 var(--accent)',color:'var(--accent)'}
    ],done-100,280)
    return Math.max(0,done-beat(1))
  }
  function mark(target,i,time){
    if(!target)return
    if(!target.hasAttribute('data-cue'))target.dataset.cue=i+1
    animate(target,[{'--arrived':0},{'--arrived':1}],time-140,180)
    if(!target.parentElement.matches('.line,.clr-to div')){
      animate(target,[{backgroundColor:'transparent'},{backgroundColor:'var(--flash)',offset:.27},
        {backgroundColor:'var(--cue-bg)'}],time-120,930)
    }
  }
  function show(trace,at,intro){
    clear()
    leadIn=0
    const f=trace[at],prev=trace[at-1]
    const timing=redoTiming(trace,at)
    const cues=describe(f,prev)
    const decision=decisionFor(f,prev)
    const clones=departing(f,prev,at)
    board.show(f,at,decision)
    leadIn=introduce(intro)
    guide.innerHTML=cues.map((c,i)=>'<li><i>'+(i+1)+'</i><span>'+c.label+'</span><strong>'+c.value+'</strong></li>').join('')
    const targets=cues.map(c=>resolved(c.target))
    disappear(f,clones)
    const extra=compare(decision,timing)
    const times=timing?[beat(0),timing.check,timing.action]:
      [beat(0),beat(1)+(decision?.next?0:extra),beat(2)+(decision?.next?0:extra)]
    for(const [i,c] of cues.entries()){
      const item=guide.children[i]
      const t=times[i]
      mark(targets[i],i,t)
      animate(item,[{opacity:.55,transform:'translateY(4px)'},{opacity:1,transform:'translateY(0)'}],t-120,380,soft)
      animate(item.firstElementChild,[{transform:'scale(.9)'},{transform:'scale(1.24)',offset:.45},{transform:'scale(1)'}],t-100,450,soft)
      if(c.carry)transfer(targets[c.from],targets[i],c.carry,t)
      c.copies?.forEach((label,source)=>transfer(targets[source],targets[i],label,t-(1-source)*460))
    }
    // Measure the value after its cue has sized the highlighted cell.
    changes(f,prev,times[2])
    const copies=clrCopies(decision,prev)
    return leadIn+(reduced.matches?0:extra+copies+(timing?.extra??0))
  }
  function finish(){
    for(const a of tracks)a.finish()
    layer.replaceChildren()
  }
  window.addEventListener('resize',finish)
  for(const id of ['wal','events']){
    const el=$(id)
    el.addEventListener('wheel',finish,{passive:true})
    el.addEventListener('touchmove',finish,{passive:true})
  }
  reduced.addEventListener('change',finish)
  return {
    show,finish,
    speed(value){rate=value;for(const a of tracks)a.playbackRate=value},
    pause(){for(const a of tracks)if(a.playState==='running')a.pause()},
    resume(){for(const a of tracks)if(a.playState==='paused')a.play()}
  }
}
