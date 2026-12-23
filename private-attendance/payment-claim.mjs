import {receiptEligible} from './owner-review-tools.mjs';

// A claim is evidence about a transfer, not a second receipt. This projection
// never edits intake, ledger amounts, report completions or correspondence.
const ids=value=>Array.isArray(value)?value.map(x=>typeof x==='string'?x:x?.id):[];
const one=value=>ids(value).length===1?ids(value)[0]:undefined;
const cents=value=>Number.isFinite(value)&&Number.isSafeInteger(Math.round(value*100))?Math.round(value*100):null;
const gmailId=value=>String(value||'').trim().toLowerCase().match(/^[a-f0-9]{10,32}$/)?.[0];
const add=(map,key,value)=>{
  if(!key)return;
  if(!map.has(key))map.set(key,[]);
  map.get(key).push(value);
};

// Only the exact Gmail identifiers written by intake or an explicit evidence
// reference qualify. No matches on amount, family, thread, date or substring.
export function claimPaymentIds(fields){
  const direct=['Source payment ID','Payment reference'].map(k=>
    gmailId(String(fields[k]||'').trim().replace(/^gmail[: ]\s*/i,'')));
  const evidence=String(fields['Evidence reference']||'');
  direct.push(gmailId(evidence));
  for(const [,id] of evidence.matchAll(/\bgmail(?:\s+message(?:\s+id)?)?[:\s]+([0-9a-f]{10,32})(?![\w-])/ig))direct.push(id.toLowerCase());
  return [...new Set(direct.filter(Boolean))];
}

function inspect(claim,matches,parts,bookings,sends){
  const state={resolved:false,fullyAllocated:false};
  const pending=status=>({...state,status});
  if(!matches.length)return pending('Match the transfer to a verified receipt');
  if(matches.length!==1)return pending('Multiple receipts reference this transfer. Check which one is correct.');
  const {id,fields:p}=matches[0];
  if(!receiptEligible(p))
    return pending('Verify the incoming transfer and payment method');
  const family=one(p.Family);
  if(!family||ids(claim.Family).length&&one(claim.Family)!==family)
    return pending('Check the family on the transfer and receipt');
  Object.assign(state,{paymentId:id,familyId:family});
  const amount=cents(p['Amount CAD']),gift=cents(p['Thank-you gift CAD']??0);
  const training=p['Training portion CAD']==null?amount-gift:cents(p['Training portion CAD']);
  if(!(amount>0)||gift===null||gift<0||!(training>0)||training+gift!==amount||
     claim['Candidate amount CAD']!=null&&cents(claim['Candidate amount CAD'])!==amount)
    return pending('Check the transfer amount against the receipt');
  let applied=0;
  const targets=new Set();
  for(const fields of parts.get(id)||[]){
    const bookingId=one(fields.Booking),b=bookings.get(bookingId);
    const value=cents(fields['Applied CAD']);
    if(one(fields.Payment)!==id||!bookingId||!b||one(b.Family)!==family||
       !['Accepted','Completed'].includes(b['Booking status'])||fields['Review status']!=='Verified allocation'||
       !(value>0)||fields['Amount CAD']!=null&&cents(fields['Amount CAD'])!==value)
      return pending('Check the booking and allocation on this receipt');
    targets.add(bookingId);
    applied+=value;
  }
  if(applied>training)return pending('Check allocations exceeding the receipt amount');
  if(applied<training)return pending('Allocate the remaining C$'+((training-applied)/100).toFixed(2)+' on this receipt');
  if(ids(p.Booking).some(bid=>!targets.has(bid)))
    return pending('Check the booking link against the allocated sessions');
  state.fullyAllocated=true;
  if(targets.size===1){
    state.bookingId=[...targets][0];
    const b=bookings.get(state.bookingId);
    state.playerId=one(b.Player);
    state.context=[b['Booking reference'],b['Start date']].filter(Boolean).join(' · ');
  }
  const logs=sends.get(id)||[];
  const sentIds=new Set(logs.map(log=>gmailId(log['Sent Gmail ID'])));
  if(logs.some(log=>log.Status==='Review'&&gmailId(log['Sent Gmail ID'])))
    return {...pending('Fully allocated. Review the date on the existing sent receipt. Do not redraft.'),sentId:sentIds.size===1?[...sentIds][0]:undefined};
  if(!logs.length)
    return pending('Fully allocated. Check receipt history for a verified send.');
  if(sentIds.has(undefined)||sentIds.size!==1)
    return pending('Fully allocated. Check the sent receipt records.');
  return {...state,resolved:true,sentId:[...sentIds][0],status:'Verified payment · fully allocated · receipt sent'};
}

export function claimStates({intake=[],payments=[],bookings=[],allocations=[],draftLog=[],paymentLinks=new Map()}){
  const claims=new Map(),receipts=new Map(),parts=new Map(),sends=new Map(),destinations=new Map(),states=new Map();
  for(const {fields:f} of intake)if(f.Kind==='Payment claim'&&!['Ignore','Duplicate'].includes(f.Review))
    add(claims,gmailId(f['Message ID']),f);
  if(!claims.size)return states;
  const paymentIds=new Set(),bookingIds=new Set(),shared=new Set();
  const linked=new Map();
  for(const [message,pid] of paymentLinks)if(gmailId(message))add(linked,pid,gmailId(message));
  for(const row of payments){
    const sources=new Set([...claimPaymentIds(row.fields).filter(id=>claims.has(id)),...(linked.get(row.id)||[])]);
    if(sources.size>1)shared.add(row.id);
    for(const id of sources)if(claims.has(id)){
      paymentIds.add(row.id);
      add(receipts,id,row);
    }
  }
  if(paymentIds.size){
    for(const {fields:f} of allocations)for(const pid of ids(f.Payment))if(paymentIds.has(pid)){
      add(parts,pid,f);
      bookingIds.add(one(f.Booking));
    }
    for(const {id,fields} of bookings)if(bookingIds.has(id))destinations.set(id,fields);
    for(const {fields:f} of draftLog){
      const pid=/^Receipt:(.+)$/.exec(f['Email key'])?.[1];
      if(paymentIds.has(pid)&&(f.Status==='Sent'||f.Status==='Review'&&gmailId(f['Sent Gmail ID'])))add(sends,pid,f);
    }
  }
  for(const [id,rows] of claims){
    const matches=receipts.get(id)||[];
    if(rows.length!==1)states.set(id,{resolved:false,fullyAllocated:false,status:'Check duplicate claims for the same transfer'});
    else if(matches.some(r=>shared.has(r.id)))
      states.set(id,{resolved:false,fullyAllocated:false,status:'Multiple transfers reference one receipt. Check the original notices.'});
    else if(paymentLinks.has(id)&&!matches.some(r=>r.id===paymentLinks.get(id)))
      states.set(id,{resolved:false,fullyAllocated:false,status:'Check the missing receipt linked by the owner'});
    else states.set(id,inspect(rows[0],matches,parts,destinations,sends));
  }
  return states;
}

// Limit reads to this page. Reuse the native history indexes, including all
// receipts sharing an intake ID so ambiguous evidence never hides a task.
export async function claimPage(ledger,claims,paymentLinks=new Map(),intakeRows=claims){
  if(!claims.length)return new Map();
  const keys=[...new Set(claims.map(f=>gmailId(f['Message ID'])).filter(Boolean))];
  if(!keys.length)return new Map();
  if(ledger.reportProjection){
    const {records,activity}=ledger.reportProjection();
    function select(table,ids){
      const rows=records.get(table);
      return [...new Set(ids)].filter(id=>rows?.has(id)).map(id=>({id,fields:rows.get(id)}));
    }
    const payments=select('Payments',keys.flatMap(id=>[...(activity.claims.get(id)||[]),paymentLinks.get(id)]));
    const sources=[...keys,...payments.flatMap(p=>claimPaymentIds(p.fields))];
    const intake=select('Email Intake',sources.flatMap(id=>activity.messages.get(id)||[]));
    const allocations=select('Payment Allocations',payments.flatMap(r=>activity.allocations.get(r.id)||[]));
    const bookings=select('Bookings',allocations.flatMap(row=>ids(row.fields.Booking)));
    const draftLog=select('Email Draft Log',payments.flatMap(r=>activity.logs.get('Receipt:'+r.id)||[]));
    const states=claimStates({intake,payments,allocations,bookings,draftLog,paymentLinks});
    // The owner-only claim list can identify a linked family even before
    // any sessions are selected. Never use a name as matching evidence.
    for(const state of states.values()){
      if(!state.familyId)continue;
      const family=records.get('Families')?.get(state.familyId);
      const name=family?.['Guardian name']||family?.Family;
      if(name)state.context=[name,state.context].filter(Boolean).join(' · ');
    }
    return states;
  }
  // The legacy adapter can request matching evidence and reverse record links
  // in small batches. Never send a bare unfiltered query for these joins.
  const or=terms=>terms.length===1?terms[0]:'OR('+terms.join(',')+')';
  const references=keys.map(id=>"FIND('"+id+"',LOWER({Source payment ID}&' '&{Evidence reference}&' '&{Payment reference}))");
  const linkedIds=new Set(keys.map(id=>paymentLinks.get(id)).filter(id=>/^rec[A-Za-z0-9]{14}$/.test(id)));
  for(const id of linkedIds)references.push("RECORD_ID()='"+id+"'");
  const payments=await ledger.list('payments',['Source payment ID','Evidence reference','Payment reference',
    'Payment Allocations','Amount CAD','Training portion CAD','Thank-you gift CAD','Method','Direction','Verification','Family','Booking'],or(references));
  const linked=payments.filter(r=>linkedIds.has(r.id)||claimPaymentIds(r.fields).some(id=>keys.includes(id)));
  const byIds=async(table,fields,recordIds,term=id=>"RECORD_ID()='"+id+"'")=>{
    const allowed=[...new Set(recordIds)].filter(id=>/^rec[A-Za-z0-9]{14}$/.test(id));
    const results=[];
    for(let i=0;i<allowed.length;i+=50)
      results.push(...await ledger.list(table,fields,or(allowed.slice(i,i+50).map(term))));
    return results;
  };
  const allocations=await byIds('allocations',['Payment','Booking','Review status','Amount CAD','Applied CAD'],
    linked.flatMap(row=>ids(row.fields['Payment Allocations'])));
  const bookings=await byIds('bookings',['Player','Family','Booking status','Start date','Booking reference'],
    allocations.flatMap(row=>ids(row.fields.Booking)));
  const draftLog=await byIds('draftLog',['Email key','Status','Sent Gmail ID'],linked.map(row=>row.id),
    id=>"{Email key}='Receipt:"+id+"'");
  const sources=new Set([...keys,...linked.flatMap(p=>claimPaymentIds(p.fields))]);
  const intake=intakeRows.filter(f=>sources.has(gmailId(f['Message ID']))).map(fields=>({fields}));
  return claimStates({intake,payments:linked,allocations,bookings,draftLog,paymentLinks});
}
