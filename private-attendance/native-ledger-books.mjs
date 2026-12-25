import {buildSessionBooks,unpaidSessionRows} from './session-books.mjs';

const names={sessions:'Dated Attendance (internal)',attendance:'Attendance',bookings:'Bookings',players:'Players',families:'Families',payments:'Payments',allocations:'Payment Allocations'};
export const hasBookFields=kind=>Object.values(names).includes(kind);
const derivedBookings=new WeakSet();
// An imported package can carry a frozen formula from before the native cutover.
// Only an audited conversion opts that row into recomputing its billing basis.
export function deriveRestoredBooking(row){
  if(row?.['Booking type']==='Drop-in')derivedBookings.add(row);
}
const one=ids=>ids?.length===1?ids[0]:null;
const amount=value=>Number.isFinite(value)?Math.round(value*100):null;
const dollars=cents=>cents==null?null:cents/100;
const sum=(rows,field)=>rows.reduce((n,r)=>n+(amount(r[field])??0),0);
const total=(rows,field)=>rows.reduce((n,r)=>n+(r[field]||0),0);
const accepted=b=>['Accepted','Completed'].includes(b?.['Booking status']);
const dates=b=>String(b?.['Covered dates']||b?.['Start date']||'').match(/\d{4}-\d{2}-\d{2}/g)||[];
const index=(rows,field)=>{
  const result=new Map();
  for(const {fields} of rows)for(const id of fields[field]||[]){
    if(!result.has(id))result.set(id,[]);
    result.get(id).push(fields);
  }
  return result;
};

function normalize(value){
  if(Array.isArray(value))return value.map(normalize).flat();
  if(value?.valuesByLinkedRecordId)return normalize(Object.values(value.valuesByLinkedRecordId));
  return value?.name??value;
}

// Read only the Books tables. Links and status come from the native ledger.
// Source facts, including dated price agreements and pass assignments, stay intact.
export function currentLedgerBooks(db,schema,today,statusFields,extraTables=[],history){
  const kinds=[...Object.values(names),...extraTables],args=kinds.map(()=>'?').join(',');
  const definitions=new Map(schema.map(t=>[t.name,t.fields]));
  const records=new Map(),nativeIds=new Map(),tables={};
  const edits=new Map();
  for(const row of db.all("SELECT record,action,payload,time FROM ol_event WHERE action IN ('family-contact-updated','directory-record-updated') ORDER BY rowid")){
    const {after,fields,activity}=JSON.parse(row.payload);
    if(history && fields)history.event(row.record,row.time,fields,activity);
    const patch=after?{'Guardian name':after.name,Email:after.email,Phone:after.phone}:fields;
    edits.set(row.record,{...edits.get(row.record),...patch});
  }
  for(const name of kinds){
    records.set(name,new Map());
    nativeIds.set(name,new Map());
  }
  for(const r of db.all('SELECT id,kind,source_id,evidence,status FROM ol_record WHERE kind IN ('+args+')',...kinds)){
    const raw=JSON.parse(r.evidence),fields={};
    for(const f of definitions.get(r.kind)||[]){
      if(f.type!=='multipleRecordLinks'&&raw[f.id]!=null)fields[f.name]=normalize(raw[f.id]);
    }
    Object.assign(fields,edits.get(r.id));
    if(statusFields[r.kind]&&r.status)fields[statusFields[r.kind]]=r.status;
    records.get(r.kind).set(r.source_id,fields);
    nativeIds.get(r.kind).set(r.source_id,r.id);
    history?.row(r,fields);
  }
  for(const e of db.all('SELECT a.kind,a.source_id,l.field,coalesce(b.source_id,l.target) AS target FROM ol_link l JOIN ol_record a ON a.id=l.origin LEFT JOIN ol_record b ON b.id=l.target WHERE a.kind IN ('+args+') ORDER BY l.origin,l.field,l.target',...kinds)){
    const fields=records.get(e.kind).get(e.source_id);
    (fields[e.field]??=[]).push(e.target);
    history?.link(e);
  }
  // Only an owner correction event can authorize two households on one receipt.
  for(const {payload} of db.all("SELECT payload FROM ol_event WHERE action='camp-correction'")){
    for(const change of JSON.parse(payload).changes||[]){
      if(change.restore){
        const booking=records.get('Bookings').get(change.bookingId);
        deriveRestoredBooking(booking);
        // A void seat imported before cutover retains its old preparation formula.
        // Discard that stale exclusion only for this exact restored seat in the read model.
        if(booking?.['Booking type']==='Drop-in'&&accepted(booking)){
          for(const {aid,sid} of change.restore){
            const a=records.get('Attendance').get(aid);
            if(a?.['Session preparation status']==='Excluded'&&a['Coverage state']==='Active'&&a['Coverage approved']===true&&
               one(a.Session)===sid&&one(a.Booking)===change.bookingId&&one(a.Player)&&one(a.Player)===one(booking.Player)&&
               booking.Attendance?.includes(aid)&&dates(booking).includes(a['Session date'])){
              delete a['Session preparation status'];
            }
          }
        }
      }
      const payment=records.get('Payments').get(change.receiptId);
      if(payment&&change.shared===true)payment.campSplit=change.parts;
    }
  }
  return {records,tables:projectCurrentBooks(records,today),nativeIds};
}

export function projectCurrentBooks(records,today){
  const tables={};
  for(const [key,name] of Object.entries(names))tables[key]=Array.from(records.get(name),([id,fields])=>({id,fields}));
  const attendanceById=records.get(names.attendance);
  for(const {fields:b} of tables.bookings){
    if(b['Billing basis']&&!derivedBookings.has(b))continue;
    derivedBookings.add(b);
    const start=b['Start date'];
    b['Billing basis']=start&&start<'2026-11-21'?'Historical':
      b['Fixed-price package']||['Four consecutive sessions','Camp package'].includes(b['Booking type'])?'Pass or package':'Attendance';
    b['Linked session count']=new Set((b.Attendance||[]).map(id=>one(attendanceById.get(id)?.Session)).filter(Boolean)).size;
  }
  for(const {fields:p} of tables.payments){
    if(p['Verified signed CAD']!=null||!Number.isFinite(p['Amount CAD']))continue;
    p['Verified signed CAD']=p.Verification==='Verified'&&p['Evidence reference']&&p['Verified by']&&['Incoming','Refund'].includes(p.Direction)?
      (p.Direction==='Refund'?-1:1)*p['Amount CAD']:0;
  }
  const visits=countBillableVisits(tables.attendance,records.get(names.bookings),records.get(names.sessions),today);
  const applied=verifiedAllocations(tables,records.get(names.bookings));
  projectBookings(tables.bookings,records.get(names.sessions),visits,applied,today);
  projectHouseholds(tables,records.get(names.families));
  return tables;
}

function countBillableVisits(attendance,bookings,sessions,today){
  const covered=new Set(),visits=new Map();
  for(const {fields:a} of attendance){
    const sid=one(a.Session),pid=one(a.Player),session=sessions.get(sid),b=bookings.get(one(a.Booking));
    const approved=a['Coverage approved']&&a['Billing review']==='Approved coverage';
    const pass=a['Pass visit assignment'];
    const active=pid&&session&&a['Coverage state']==='Active'&&session['Session status']!=='Cancelled';
    const use=pass?/^use:rec[a-zA-Z0-9]{14}$/.test(pass)&&approved&&!a['Hold weekly visit charge']&&b?.['Booking status']!=='Cancelled':
      b?.['Billing basis']==='Pass or package'&&accepted(b)&&one(b.Player)===pid&&(dates(b).includes(session?.Date)||b['Start date']===session?.Date)||
      !a.Booking?.length&&a['Billing schedule at date']==='Four-session prepaid'&&approved;
    a['Covered session key']=active&&use?sid:null;
    if(a['Covered session key'])covered.add(pid+'/'+sid);
  }
  for(const {fields:a} of attendance){
    const sid=one(a.Session),pid=one(a.Player),bid=one(a.Booking),s=sessions.get(sid),b=bookings.get(bid);
    const present=a['Attendance status']==='Present',active=a['Coverage state']==='Active'&&s&&s['Session status']!=='Cancelled';
    const prepaid=covered.has(pid+'/'+sid),registration=a['Preparation registration kind']||[];
    const billable=active&&present&&pid&&accepted(b)&&one(b.Player)===pid&&!prepaid&&!a['Hold weekly visit charge']&&
      s.Date&&s.Date<=today&&(!a['Session date']||a['Session date']===s.Date)&&dates(b).includes(s.Date)&&
      (!registration.includes('SS-PASS-V1')||/^released:rec[a-zA-Z0-9]{14}$/.test(a['Pass visit assignment']))&&
      !(registration.includes('SS-CAMP-DROPIN-V1')&&s.Date==='2026-12-25');
    a['Attended billing session']=billable?sid:null;
    a['Unlinked attended visit']=active&&present&&(a['Hold weekly visit charge']||s.Date>='2026-11-21'&&!a.Booking?.length&&!prepaid)?1:0;
    if(billable){
      if(!visits.has(bid))visits.set(bid,new Set());
      visits.get(bid).add(sid);
    }
  }
  return visits;
}

function verifiedAllocations(tables,bookings){
  const applied=new Map(),allocations=index(tables.allocations,'Payment');
  const byId=new Map(tables.allocations.map(({id,fields})=>[id,fields]));
  for(const {fields:a} of tables.allocations)a['Applied CAD']=0;
  for(const {id,fields:p} of tables.payments){
    const requests=allocations.get(id)||[];
    const parts=requests.filter(a=>one(a.Payment)===id&&a['Review status']==='Verified allocation');
    const signed=amount(p['Verified signed CAD']);
    const received=amount(p['Amount CAD']);
    if(!signed||p.Verification!=='Verified'||!p['Evidence reference']||!p['Verified by']||
      received==null||received<=0||signed!==(p.Direction==='Refund'?-received:received)||
      !['Incoming','Refund'].includes(p.Direction)||requests.some(a=>one(a.Payment)!==id||!Number.isFinite(a['Amount CAD'])||a['Amount CAD']<0)||
      sum(requests,'Amount CAD')>Math.abs(signed))continue;
    if(p.campSplit){
      const pair=p.campSplit;
      if(p.Direction!=='Incoming'||p.Method!=='E-transfer'||p['Thank-you gift CAD']||p['Credit owner']?.length||
         pair.length!==2||parts.length!==2||requests.length!==2||pair[0].fid!==one(p.Family)||
         pair[0].fid===pair[1].fid||pair[0].aid===pair[1].aid||pair[0].bid===pair[1].bid||
         pair[0].amount+pair[1].amount!==signed||!pair.every(({aid,bid,fid,pid,amount:value})=>{
           const a=byId.get(aid),b=bookings.get(bid);
           return fid&&pid&&value>0&&parts.includes(a)&&one(a.Booking)===bid&&amount(a['Amount CAD'])===value&&
             accepted(b)&&one(b.Family)===fid&&one(b.Player)===pid&&b['Booking type']==='Drop-in';
         }))continue;
    }
    for(const a of parts){
      const bid=one(a.Booking),b=bookings.get(bid),family=one(p.Family);
      if(!b||!p.campSplit&&!(family?family===one(b.Family):!p.Family?.length&&!b.Family?.length&&one(b.Player)&&p['Family reference']==='player:'+one(b.Player)))continue;
      const value=amount(a['Amount CAD']);
      if(value==null||value<0)continue;
      const net=Math.sign(signed)*value;
      a['Applied CAD']=dollars(net);
      applied.set(bid,(applied.get(bid)||0)+net);
    }
  }
  return applied;
}

function projectBookings(rows,sessions,visits,applied,today){
  for(const {id,fields:b} of rows){
    const attendance=b['Billing basis']==='Attendance',price=amount(b['Charge CAD']),unit=amount(b['Agreed per-visit CAD']);
    const count=visits.get(id)?.size||0,paid=applied.get(id)||0,cancelled=b['Booking status']==='Cancelled';
    const agreed=b['Charge review']==='Agreed'&&!cancelled;
    let charge=agreed?price??0:0;
    if(attendance){
      charge=0;
      if(accepted(b)&&count){
        charge=null;
        if(agreed&&price!=null&&price>=0){
          if(unit!=null&&unit>=0)charge=Math.min(price,count*unit);
          else if(b['Linked session count']===1&&b['Start date']&&(!b['Covered dates']||b['Covered dates'].trim()===b['Start date']))charge=price;
        }
      }
    }
    const principal=attendance?charge:price,balance=principal==null?null:principal-paid;
    const start=b['Start date'],due=attendance?accepted(b):!cancelled&&(b['Booking reference']?.startsWith('HIST-')||start&&start<=today);
    const kinds=b['Linked registration kinds']||[];
    const packageFee=b['Fixed-price package']||b['Billing basis']==='Pass or package'||['Camp package','Four consecutive sessions'].includes(b['Booking type'])||
      ['SS-CAMP-V2','SS-CAMP-DROPIN-V1','SS-CAMP-DROPIN-V2','SS-DAY-CAMP-V1','SS-PASS-V1','Camp — confirmed email registration'].some(k=>kinds.includes(k))||
      /^(SS-[0-9]{8}-[A-Z0-9-]+-PROD|winter-(christmas|boxing)-(am|pm):[0-9]{4}-[0-9]{2}-[0-9]{2})$/.test(sessions.get(one(b['First session']))?.['Source session ID']||'');
    Object.assign(b,{'Attended visits':count,'Attendance-adjusted charge CAD':dollars(charge),'Agreed booked CAD':agreed?dollars(price)||0:0,
      'Verified applied CAD':dollars(paid),'Balance CAD':dollars(balance),'Due now CAD':due?dollars(Math.max(0,balance||0)):0,
      'Upcoming booked CAD':agreed&&b['Booking status']==='Accepted'&&start>today&&packageFee?dollars(price)||0:0,
      'Unresolved price count':Number(attendance?accepted(b)&&count>0&&charge==null:!cancelled&&(!agreed||price==null))});
  }
}

function projectHouseholds(tables,families){
  const playerBookings=index(tables.bookings,'Player'),familyBookings=index(tables.bookings,'Family');
  const marks=index(tables.attendance,'Player'),children=index(tables.players,'Family');
  const receipts=index(tables.payments,'Family');
  const offsets=new Map();
  for(const {fields:p} of tables.payments){
    if(!p.campSplit)continue;
    const [payer,guest]=p.campSplit;
    if(!guest||!tables.allocations.some(a=>a.id===guest.aid&&a.fields['Applied CAD']>0))continue;
    offsets.set(payer.fid,(offsets.get(payer.fid)||0)-guest.amount);
    offsets.set(guest.fid,(offsets.get(guest.fid)||0)+guest.amount);
  }
  for(const {id,fields:f} of tables.families){
    const payments=receipts.get(id)||[];
    f['Verified family receipts CAD']=dollars(sum(payments,'Verified signed CAD')+(offsets.get(id)||0));
    f['Unverified payment claims CAD']=dollars(sum(payments,'Unverified receipt claim CAD'));
  }
  for(const {id,fields:p} of tables.players){
    const bs=playerBookings.get(id)||[],due=sum(bs,'Due now CAD'),unpriced=total(bs,'Unresolved price count'),review=total(marks.get(id)||[],'Unlinked attended visit');
    const claims=(p.Family||[]).reduce((n,id)=>n+(amount(families.get(id)?.['Unverified payment claims CAD'])||0),0);
    Object.assign(p,{'Agreed booked total CAD':dollars(sum(bs,'Agreed booked CAD')),'Verified applied total CAD':dollars(sum(bs,'Verified applied CAD')),
      'Unpriced bookings count':unpriced,'Visits awaiting billing review':review,'Unverified family claims CAD':dollars(claims),
      'Due now total CAD':dollars(due),'Future scheduled total CAD':dollars(sum(bs,'Upcoming booked CAD')),'Outstanding CAD':review||unpriced||claims?null:dollars(due)});
  }
  for(const {id,fields:f} of tables.families){
    const kids=children.get(id)||[],bs=familyBookings.get(id)||[],due=sum(bs,'Due now CAD');
    const review=total(kids,'Visits awaiting billing review'),unpriced=total(kids,'Unpriced bookings count');
    Object.assign(f,{'Agreed booked CAD':dollars(sum(kids,'Agreed booked total CAD')),'Verified applied CAD':dollars(sum(kids,'Verified applied total CAD')),
      'Visits awaiting billing review':review,'Unpriced bookings':unpriced,'Balance CAD':review||unpriced||f['Unverified payment claims CAD']?null:dollars(due),
      'Due now total CAD':dollars(due),'Future scheduled total CAD':dollars(sum(bs,'Upcoming booked CAD'))});
  }
}

export function ledgerBooksSummary(current,today){
  const report=buildSessionBooks(current.tables,today);
  return {owing:unpaidSessionRows(report).map(r=>({id:current.nativeIds.get(names.bookings).get(r.bookingId),label:r.familyName||r.playerName,day:r.date,cents:amount(r.amountDue)})),
    receipts:report.receipts.map(r=>({id:current.nativeIds.get(names.payments).get(r.id),label:r.accountName,day:r.date,cents:amount(r.amount)}))};
}
