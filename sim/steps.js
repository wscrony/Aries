// A cue names an actual table row or heading. Only draw a transfer when a
// value is copied or a pointer is followed. Other cues are observations.
const cue=(label,value,target,carry='',from=0)=>({label,value:String(value),target,carry,from})
const wal=n=>'#wal [data-record="'+n+'"]'
const buffered=n=>'#volatile-log [data-record="'+n+'"]'
const memory=p=>'#frames [data-pg="'+p+'"]'
const disk=p=>'#disk-pages [data-pg="'+p+'"]'
const tx=id=>'#live-tx [data-device="tt-'+id+'"]'
const dirty=p=>'#live-dirty [data-pg="'+p+'"]'
const master='#disk-meta [data-device="master"]'
const work='#ram-meta [data-device="work"]'
const flushed='#ram-meta [data-device="buffer"]'
const tt='#live-tt .caption',dpt='#live-dpt .caption',file='#wal-device .caption'
const buffer='#buffer-device .caption',pool='#pool-device .caption',stored='#disk-device .caption'
const lsn=n=>'LSN '+n
const names=ids=>ids.map(id=>'T'+id).join(', ')
const list=a=>a.join(', ')||'Empty'
const count=(n,unit)=>n+' '+unit+(n===1?'':'s')
const commit=r=>r.commit
const logged=r=>r.tx?'T'+r.tx+' '+r.type:r.type
const readMaster=f=>cue('Read master',f.master?lsn(f.master):'No pointer',master)

// Build the comparison from the snapshot, including the bounds *before*
// Redo raised recLSN or changed pageLSN. Playback never mutates a table.
export function decisionFor(f,previous){
  const {op,page:p,lsn:n}=f
  if(f.draft||op==='revert'){
    const saved=op==='revert'
    const clr=f.draft||f.log.find(r=>r.lsn===f.generated[0])
    const id=clr.tx,update=f.log.find(r=>r.lsn===clr.undo)
    const before=previous.tt[id],after=f.tt[id]
    // Each route is an actual field copy. A blank destination is a field
    // the draft has not read yet. Zero is a valid end-of-chain pointer.
    const routes=saved?[
      {from:'CLR '+clr.lsn+' · LSN',value:clr.lsn,to:'lastLSN',old:before.last,result:after.last,device:'lsn-'+clr.lsn,
        source:wal(clr.lsn)+' > b',target:tx(id)+' .last'},
      {from:'UPDATE '+n+' · prevLSN',value:update.prev,to:'UndoNxtLSN',old:before.undoNxtLSN,result:after.undoNxtLSN,
        source:wal(n)+' .prev-lsn',target:tx(id)+' .undo-nxt',device:'lsn-'+n}
    ]:[
      {from:'T'+id+' · lastLSN',value:before.last,to:'prevLSN',result:clr.prev,
        source:tx(id)+' .last',target:'#clr-prev',device:'tt-'+id},
      {from:'UPDATE '+n+' · prevLSN',value:update.prev,to:'UndoNxtLSN',result:clr.undoNxtLSN,
        source:wal(n)+' .prev-lsn',target:'#clr-next',device:'lsn-'+n}
    ]
    return {kind:'clr',title:'CLR '+clr.lsn+' · T'+id,clr,saved,routes,active:op==='clr-prev'?0:1}
  }
  if(op==='pass'){
    const r=f.log.find(x=>x.lsn===n)
    return {kind:'test',title:'Redo scan',rows:[
      {label:'Redoable edit',value:r.type,pass:false,source:wal(n),device:'lsn-'+n}
    ],lsn:n,result:f.nextLSN?'Next · LSN '+f.nextLSN:'End of scan',action:'Skip'}
  }
  const loading=f.phase===3&&op==='load'
  if(op==='apply'||op==='skip'||loading){
    const bound=previous.dpt[p]
    const present=bound!==undefined
    const candidate=present&&n>=bound
    const onPage=candidate?(loading?f:previous).memory[p].lsn:null
    const rows=[
      {label:p+' in DPT',value:present?'recLSN '+bound:'Absent',pass:present,
        device:present?'dpt-'+p:'dpt',source:present?dirty(p):dpt},
      {label:'LSN ≥ recLSN',value:present?n+' ≥ '+bound:'Skipped',pass:present?candidate:null,
        device:'lsn-'+n,source:wal(n)},
      {label:loading?'Read pageLSN':'pageLSN < LSN',value:loading?onPage:candidate?onPage+' < '+n:'No page read',pass:candidate&&!loading?onPage<n:null,
        device:'page-'+p,source:candidate?memory(p)+' .page-lsn':null}
    ]
    if(loading)return {kind:'test',title:'Fetch page '+p,rows,lsn:n,result:'pageLSN '+onPage,action:'Compare with'}
    const result=op==='apply'?p+'  '+previous.memory[p].value+' → '+f.memory[p].value:
      candidate?'Keep '+p+' = '+f.memory[p].value:'No page read'
    return {kind:'test',title:'Redo test · '+p,rows,lsn:n,result,action:op==='apply'?'Replay':'Skip'}
  }
  const redo=op==='begin-redo'
  const next=op==='end'||(op==='follow'&&f.work[f.tx])
  if(!redo&&op!=='begin-undo'&&op!=='select-undo'&&!(next&&Object.keys(f.work).length))return null
  // Only outstanding undo pointers participate. A prepared transaction
  // may have a large lastLSN but cannot win this comparison.
  let best=null
  const rows=Object.entries(redo?f.dpt:f.work).map(([id,value])=>{
    const before=best
    best=before===null?value:redo?Math.min(before,value):Math.max(before,value)
    return {label:redo?id:'T'+id,value,before,best,device:redo?'dpt-'+id:'tt-'+id,
      source:redo?dirty(id):tx(id)+' .undo-nxt'}
  })
  return {kind:redo?'min':'max',title:redo?'Redo start':'Next undo',rows,lsn:best,
    action:redo?'Scan WAL from':'Undo next',next:!!next}
}

export function describe(f,previous){
  const {op,page:p,tx:id,lsn:n,log,tt:live,dpt:pages}=f
  const r=log.find(x=>x.lsn===n)||f.buffer.find(x=>x.lsn===n)
  const last=log.at(-1)?.lsn||0
  const writes=f.written||[]
  const cp=log.find(x=>x.type==='END_CKPT')
  const event=f.event!==undefined?'#events [data-device="event-'+f.event+'"]':p?disk(p):tt
  const fromLog=()=>cue('Read '+lsn(n),logged(r),wal(n))
  const queue=Object.values(f.work).sort((a,b)=>b-a)
  const active=Object.keys(live).filter(id=>live[id].state==='U')
  const classify=()=>cue('Needs undo',names(active)||'None',active.length===1?tx(active[0]):'#live-tx')
  const onDisk=()=>cue('Saved WAL',last?'Through '+last:'Empty',last?wal(last):file)

  if(f.flushed?.length){
    const saved=f.flushed
    if(op==='checkpoint')return [
      cue('Flush in order',list(saved),buffer),
      cue('WAL · END_CKPT',lsn(cp.lsn),wal(cp.lsn),'TT + DPT'),
      cue('Next','Set master',master)
    ]
    return [
      cue('Flush in order',list(saved),buffer),
      cue('Append to WAL',count(saved.length,'record'),wal(last),'LSN '+list(saved)),
      cue('flushedLSN', (previous?.log.at(-1)?.lsn||0)+' → '+last,flushed,lsn(last),1)
    ]
  }
  switch(op){
    case 'before': {
      const pending=f.buffer.find(commit)
      if(pending){
        const safe=log.find(commit)
        if(f.master&&safe)return [readMaster(f),
          cue('T'+safe.tx+' committed',lsn(safe.lsn),wal(safe.lsn)),
          cue('T'+pending.tx+' pending',lsn(pending.lsn),buffered(pending.lsn))]
        return [safe?cue('Saved commit','T'+safe.tx+' · '+lsn(safe.lsn),wal(safe.lsn)):onDisk(),
          cue('In memory','T'+pending.tx+' · '+lsn(pending.lsn),buffered(pending.lsn)),
          cue('At risk','T'+pending.tx+' pending',tx(pending.tx))]
      }
      if(f.master)return [readMaster(f),cue('BEGIN_CKPT',lsn(f.master),wal(f.master),lsn(f.master)),
        cue('Saved tables',lsn(cp.lsn),wal(cp.lsn))]
      return [onDisk(),cue('In memory',count(f.buffer.length,'record'),buffer),
        cue('Cached pages',list(f.slots.filter(Boolean)),pool)]
    }
    case 'initial':return [cue('On disk','6 pages',stored),cue('Buffer pool','3 free frames',pool),cue('Next','Read schedule','#schedule')]
    case 'restart':return [onDisk(),cue('Crash again','Clear memory','#ram .band h2')]
    case 'crash':return [
      cue('Memory lost',f.lost.length?'LSN '+list(f.lost):'Cache cleared','#ram .band h2'),
      cue('Disk survives',count(log.length,'record'),file),
      cue('Scan from',log.length?lsn(f.master||log[0].lsn):'Empty WAL',master)]
    case 'master':
      return [readMaster(f),
        cue(f.master?'BEGIN_CKPT':'First record',n?lsn(n):'No records',n?wal(n):file,n?lsn(n):''),
        cue('Analysis',n?'Scan forward':'No changes',tt)]
    case 'capture':return [cue('Copy TT',names(Object.keys(f.captured.tt)),tt),
      cue('Copy DPT',list(Object.keys(f.captured.dpt)),dpt),
      cue('Checkpoint open',lsn(n),wal(n))]
    case 'publish':
      return [cue('END on disk',lsn(cp.lsn),wal(cp.lsn)),cue('Find BEGIN',lsn(n),wal(n),lsn(n)),
        cue('Set master',lsn(n),master,lsn(n),1)]
    case 'checkpoint': {
      const {scan,saved}=f.merge
      const added=Object.keys(saved.tt).filter(id=>!scan.tt[id])
      return [cue('Read END_CKPT',lsn(n),wal(n)),
        cue('TT · keep scan',added.length?'Add '+names(added):'Keep rows',tt,added.length?names(added):''),
        cue('DPT · use saved',list(Object.keys(saved.dpt)),dpt,list(Object.keys(saved.dpt)))]
    }
    case 'read-end':
      return [cue('Read '+lsn(n),'T'+id+' · END',wal(n)),
        live[id]?cue('Find T'+id,'lastLSN '+live[id].last,tx(id),'T'+id):cue('Find T'+id,'No row yet',tt)]
    case 'register':
      return [cue('Read '+lsn(n),r.prev?'prevLSN '+r.prev:'No prevLSN',wal(n)+' .prev-lsn'),
        cue('T'+id+' · UndoNxtLSN',live[id].undoNxtLSN,tx(id)+' .undo-nxt',String(live[id].undoNxtLSN))]
    case 'dirty':
      return [cue('Redoable '+r.type,lsn(n),wal(n)+' > b'),
        cue('Page '+p,'recLSN '+pages[p],dirty(p),lsn(n))]
    case 'scan': {
      if(!id)return [fromLog(),cue('Keep scanning','Next record',file)]
      if(r.type==='END')return [cue('Process '+lsn(n),'T'+id+' · END',wal(n)),
        cue('Remove row','T'+id,tt,'END · T'+id),
        cue('Keep DPT',list(Object.keys(pages)),dpt)]
      if(!p)return [fromLog(),cue('T'+id,r.type==='PREPARE'?'Prepared':'Rollback',tx(id),lsn(n))]
      const next=live[id].undoNxtLSN
      const changed=next!==f.previousUndo
      const source=r.type==='CLR'?'CLR '+n:r.undoable===false?'Redo only':'Undoable UPDATE'
      return [cue(source,r.type==='CLR'?'UndoNxtLSN '+next:lsn(n),wal(n)+(r.type==='CLR'?' .kind':' > b')),
        cue('T'+id+' · UndoNxtLSN',changed?f.previousUndo+' → '+next:'Keep '+next,tx(id)+' .undo-nxt',changed?String(next):'')]
    }
    case 'classify':
      return [cue('Missing END',names(f.closed)||'None',f.closed.length?wal(last):file),classify(),
        cue('RedoLSN',f.redoLSN??'Skip',dpt)]
    case 'begin-redo':
      if(!n)return [cue('Dirty pages','None',dpt),cue('Redo','Skip scan',file)]
      return [cue('Check recLSN',list(Object.values(pages)),dpt),
        cue('Find minimum',lsn(n),dirty(Object.keys(pages).find(k=>pages[k]===n))),
        cue('Start Redo',lsn(n),wal(n),lsn(n),1)]
    case 'pass':
      return [fromLog(),cue('Page read','None',pool),
        cue('Scan forward',f.nextLSN?lsn(f.nextLSN):'End of WAL',f.nextLSN?wal(f.nextLSN):file)]
    case 'load': {
      const value=f.disk[p].value
      const first=f.phase===0?
        cue(f.evicted?'Evict '+f.evicted:'Read request','Page '+p,f.evicted?pool:event):
        cue('Check '+lsn(n),'Page '+p,wal(n))
      return [first,cue('Read disk',p+' = '+value,disk(p)),
        cue('Fill frame '+(f.slots.indexOf(p)+1),p+' = '+value,memory(p),p+' = '+value,1)]
    }
    case 'hit':return [cue('Read request','Page '+p,event),cue('Cache hit',p+' = '+f.memory[p].value,memory(p)),cue('Disk reads','0',stored)]
    case 'edit-page':return [
      cue('Pin + X-latch','Page '+p,memory(p)),
      cue('Change '+p,f.memory[p].latch.before+' → '+f.memory[p].value,memory(p)+' b'),
      cue(f.firstDirty?'Next LSN':'Keep recLSN','recLSN '+pages[p],dirty(p))]
    case 'append-page':return [
      cue('Page '+p+' latched',p+' = '+r.after,memory(p)),
      cue('Log buffer',r.type+' '+n,buffered(n)),
      cue('prevLSN',r.prev||'None',buffered(n)+' .prev-lsn')]
    case 'copy-prev':return [
      cue('T'+id+' · lastLSN',live[id].last,tx(id)+' .last'),
      cue('Record '+n+' · prevLSN',r.prev,buffered(n)+' .prev-lsn',String(r.prev))]
    case 'advance-last':return [
      cue('Log buffer',lsn(n),buffered(n)+' > b'),
      cue('T'+id+' · lastLSN',(r.prev||'—')+' → '+live[id].last,tx(id)+' .last',String(n)),
      cue(p+' · pageLSN',previous.memory[p].lsn+' → '+n,memory(p)+' .page-lsn',String(n))]
    case 'buffer': {
      const staged=cue('Log buffer',lsn(n),buffered(n),lsn(n))
      if(r.type==='END_CKPT'&&r.early)return [
        cue('Live T2','lastLSN '+live[2].last,tx(2)),
        cue('Live page C','recLSN '+pages.C,dirty('C')),
        cue('Saved T2','lastLSN '+r.tt[2].last,buffered(n))]
      if(r.type==='END_CKPT')return [
        cue('Copy TT',count(Object.keys(r.tt).length,'row'),tt),
        cue('Copy DPT',count(Object.keys(r.dpt).length,'row'),dpt),
        {...cue('END_CKPT',lsn(n),buffered(n)),copies:['TT','DPT']}
      ]
      if(!id)return [cue('Checkpoint',r.type,event),staged]
      return [cue('T'+id+' requests',r.commit?'Commit':r.type,event),staged,cue('Still volatile',r.commit?'Pending':'Await flush',live[id]?tx(id):tt)]
    }
    case 'flush': {
      if(!writes.length)return [cue('Data pages','Up to date',stored),cue('Writes','0',pool)]
      const one=writes.length===1,a=writes[0]
      return [cue('Check WAL','Through '+last,flushed),
        cue('Write pages',list(writes),one?memory(a):pool),
        cue('On disk',one?a+' = '+f.disk[a].value:count(writes.length,'page'),one?disk(a):stored,list(writes),1)]
    }
    case 'apply':
    case 'skip': {
      if(f.checkedPage)return [fromLog(),cue('pageLSN vs LSN',f.memory[p].lsn+' ≥ '+n,memory(p)),
        cue(p+' · recLSN',previous.dpt[p]+' → '+pages[p],dirty(p),String(pages[p]),1)]
      if(!pages[p]||n<pages[p])return [fromLog(),cue('Page '+p,pages[p]?'recLSN '+pages[p]:'Not dirty',pages[p]?dirty(p):dpt),
        cue('Skip','No page read',pool)]
      const was=previous.memory[p]
      return [fromLog(),cue('pageLSN vs LSN',was.lsn+' < '+n,memory(p)),
        cue('Replay '+p,was.value+' → '+f.memory[p].value,memory(p)+' b',p+' = '+f.memory[p].value)]
    }
    case 'begin-undo':
    case 'select-undo':
      if(!queue.length)return [classify(),cue('Undo','No work',work)]
      return [cue('Compare UndoNxtLSN',list(Object.values(f.work)),tt),
        cue('Maximum',lsn(queue[0]),'#ram-meta [data-device="pending-'+queue[0]+'"]'),
        cue('Undo next',lsn(queue[0]),wal(queue[0]),lsn(queue[0]),1)]
    case 'follow': {
      const next=r.type==='CLR'?r.undoNxtLSN:r.prev
      return [fromLog(),cue(r.type==='CLR'?'UndoNxtLSN':'prevLSN',next?lsn(next):'End of chain',wal(n)+(r.type==='CLR'?' .kind':' > span:last-child')),
        cue('ToUndo',list(queue),work,next?lsn(next):'')]
    }
    case 'clr-prev':
    case 'clr-next': {
      const d=decisionFor(f,previous)
      const route=d.routes[d.active]
      return [cue(route.from,route.value,route.source),
        cue('CLR '+d.clr.lsn+' · '+route.to,route.result,route.target,String(route.result))]
    }
    case 'revert': {
      const clr=log.find(x=>x.lsn===f.generated[0])
      return [cue('Undo '+lsn(n),'T'+id+' · '+p,wal(n)),
        cue('Restore '+p,clr.before+' → '+clr.after,memory(p),p+' = '+clr.after),
        cue('Log reversal','CLR '+clr.lsn,wal(clr.lsn),'CLR '+clr.lsn,1)]
    }
    case 'end':
      return [cue('Write END','T'+id+' · '+lsn(n),wal(n)),cue('Remove T'+id,active.length+' left',tt,'END'),
        cue('ToUndo',list(queue),work)]
    case 'complete': {
      const winners=log.filter(commit).map(x=>x.tx)
      const repairs=Object.keys(f.memory).filter(k=>f.memory[k].lsn!==f.disk[k].lsn)
      return [cue('Committed',names(winners)||'None',file),cue('Undo left','None',work),
        cue('Awaiting write',repairs.length?list(repairs):'None',pool)]
    }
    default:throw new Error('No explanation for '+op)
  }
}
