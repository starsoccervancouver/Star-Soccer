// Owner report only. IDs stay strings (Meta IDs exceed JS integer precision).
// Match a whole issued tag, never a referral answer, a click ID or a platform alone.
export const campAds = [
  {channel:'Instagram',source:'instagram',campaign:'120253419683900380',ad:'120253419683920380'},
  {channel:'Facebook',source:'facebook',campaign:'120253402540120380',ad:'120253402540130380'}
];
const one = ids => Array.isArray(ids) && ids.length===1 ? ids[0] : null;
const cents = value => Number.isFinite(value) && Number.isSafeInteger(Math.round(value*100)) &&
  Math.abs(Math.round(value*100)-value*100)<1e-6 ? Math.round(value*100) : null;
const localDay = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',year:'numeric',month:'2-digit',day:'2-digit'});
const rowsById = rows => new Map(rows.map(({id,fields})=>[id,fields]));
const keys = ['utm_source','utm_medium','utm_campaign'];

function issuedTag(registration, evidence) {
  const linked=evidence.filter(({fields:a})=>registration['Visit ID'] && a['Visit ID']===registration['Visit ID'] &&
    a['Registration reference']===registration.Reference).map(a=>a.fields);
  const records=[registration,...linked];
  if(keys.some(k=>new Set(records.map(r=>r[k]).filter(Boolean)).size>1))return;
  return campAds.find(a=>records.some(r=>r.utm_medium==='paid_social' && r.utm_source===a.source &&
    r.utm_campaign===a.campaign+'_'+a.ad));
}

export function campAdReport(data) {
  const bookings=rowsById(data.bookings), payments=rowsById(data.payments);
  const receipts=new Map(), totals=new Map(), links=new Map(), references=new Map();
  const results=[];
  for(const {fields:r} of data.registrations){
    const bid=one(r.Booking);
    if(bid)links.set(bid,(links.get(bid)||0)+1);
    references.set(r.Reference,(references.get(r.Reference)||0)+1);
  }
  // The native ledger projects signed Applied CAD only for verified allocations.
  // Reconcile each share, never assign the entire family receipt to each sibling.
  for(const {fields:a} of data.allocations){
    const bid=one(a.Booking), pid=one(a.Payment), amount=cents(a['Applied CAD']);
    if(a['Review status']!=='Verified allocation'||amount===0)continue;
    if(!receipts.has(bid))receipts.set(bid,[]);
    receipts.get(bid).push({pid,amount});
    totals.set(pid,(totals.get(pid)||0)+Math.abs(amount||0));
  }
  for(const {fields:r} of data.registrations){
    const kind=r['Registration kind'],ref=r.Reference;
    if(!/^SS-CAMP-(?:V2|DROPIN-V[12])$/.test(kind)||!ref||/TEST|SYNTHETIC|FIXTURE/i.test(ref)||
       ['Declined','Cancelled'].includes(r.Status))continue;
    const ad=issuedTag(r,data.attribution);
    if(!ad)continue;
    const bid=one(r.Booking), b=bookings.get(bid), family=one(r.Family);
    const received=Date.parse(r['Received at']);
    const row={...ad,reference:ref,registered:Number.isFinite(received)?localDay.format(received):'Unknown',
      kind:kind==='SS-CAMP-V2'?'Camp package':'Drop-in',state:'Needs review',receipts:[]};
    results.push(row);
    if(!b||!family||!one(r.Player)||family!==one(b.Family)||one(r.Player)!==one(b.Player)||
      links.get(bid)!==1||references.get(ref)!==1||ref!==b['Booking reference']||b['Booking type']!==row.kind||
      !['Expected','Confirmed'].includes(r.Status)||!['Accepted','Completed'].includes(b['Booking status'])||
      (b['Original visit ID'] && b['Original visit ID']!==r['Visit ID']))continue;
    row.booking=bid;
    row.family=family;
    const fee=cents(row.kind==='Drop-in'&&b['Attendance-adjusted charge CAD']>0?b['Attendance-adjusted charge CAD']:b['Charge CAD']),verified=cents(b['Verified applied CAD']);
    if(b['Charge review']!=='Agreed'||fee===null||fee<=0||verified===null)continue;
    let net=0,valid=true,refunded=false;
    for(const {pid,amount} of receipts.get(bid)||[]){
      const p=payments.get(pid);
      if(!p||amount===null||(one(p.Family)!==family&&
        !p.campSplit?.some(part=>part.fid===family&&part.bid===bid&&part.pid===one(b.Player)&&part.amount===amount))||p.Verification!=='Verified'||
        !['E-transfer','Cash'].includes(p.Method)||p.Direction!==(amount>0?'Incoming':'Refund')||
        totals.get(pid)>(cents(p['Amount CAD'])??0)){
        valid=false;break;
      }
      net+=amount;
      if(amount<0)refunded=true;
      row.receipts.push({id:pid,date:p['Payment date']||'Undated',amount:amount/100,method:p.Method});
    }
    if(!valid||net!==verified||net<0){row.receipts=[];continue;}
    row.net=net/100;
    row.fee=fee/100;
    row.state=net>=fee?'Paid':net>0?'Partial':refunded?'Refunded':'Unpaid';
  }
  return results.sort((a,b)=>b.registered.localeCompare(a.registered));
}
