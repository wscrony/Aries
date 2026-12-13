// Mohan et al., ACM TODS 17(1), Fig. 10. U = unprepared, P = prepared.
// UndoNxtLSN is the next record to visit. last is the transaction's log tail.
function initialEntry(r){
  return {state:'U',last:r.lsn,undoNxtLSN:r.prev??0}
}

export function track(tt,r){
  const id=r.tx
  if(!id)return
  if(r.type==='END'){delete tt[id];return}
  const t=tt[id]??=initialEntry(r)
  t.last=r.lsn
  switch(r.type){
    case 'UPDATE':if(r.undoable!==false)t.undoNxtLSN=r.lsn;break
    case 'CLR':t.undoNxtLSN=r.undoNxtLSN;break
    case 'PREPARE':t.state='P';break
    case 'ROLLBACK':t.state='U';break
    default:throw new Error('Unknown transaction record '+r.type)
  }
}

export function analyzeRecord(tt,dpt,r,onStep){
  if(r.type==='BEGIN_CKPT')return
  if(r.type==='END_CKPT'){
    // Preserve both inputs for the on-screen explanation. Retain an existing
    // transaction in its entirety. For shared pages the saved recLSN wins.
    const scan=structuredClone({tt,dpt})
    for(const [id,entry] of Object.entries(r.tt))tt[id]??=structuredClone(entry)
    Object.assign(dpt,r.dpt)
    return {scan,saved:{tt:r.tt,dpt:r.dpt}}
  }
  if(r.type==='OSFILE_RETURN'){
    // File identity is represented by its page list in the fixed-page model.
    for(const page of r.pages)delete dpt[page]
    return
  }
  // Figure 10 inserts a missing transaction before dispatching on type.
  // Let the simulator snapshot each mutation before the next one runs.
  if(r.tx && !tt[r.tx]){
    tt[r.tx]=initialEntry(r)
    onStep?.('register')
  }
  const previousUndo=tt[r.tx]?.undoNxtLSN
  track(tt,r)
  if(r.type==='UPDATE'||r.type==='CLR'){
    onStep?.('scan',previousUndo)
    if(r.redoable!==false && dpt[r.page]===undefined){
      dpt[r.page]=r.lsn
      onStep?.('dirty')
    }
  }
}

export function finishAnalysis(tt,dpt,writeEnd){
  const closed=[],losers=[],prepared=[]
  for(const [id,t] of Object.entries(tt)){
    if(t.state==='P')prepared.push(+id)
    else if(t.undoNxtLSN===0){
      writeEnd(+id)
      closed.push(+id)
    }else losers.push(+id)
  }
  const recs=Object.values(dpt)
  return {closed,losers,prepared,redoLSN:recs.length?Math.min(...recs):null}
}
