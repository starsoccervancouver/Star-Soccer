import {planReconciliation} from './camp-reconciliation.mjs';
import {deny} from './coach-store.mjs';
import {canonical,digest} from './native-ledger-schema.mjs';
import {claimPaymentIds} from './payment-claim.mjs';
import {noticeMatches,paymentDay} from './deposit-match.mjs';

const one=a=>Array.isArray(a)&&a.length===1?a[0]:null;
const cents=x=>Number.isFinite(x)?Math.round(x*100):null;
const reject=(code='CAMP_CONFLICT')=>deny(code,409);
const validId=v=>typeof v==='string'&&/^rec[A-Za-z0-9]{14}$/.test(v);
const validMail=v=>typeof v==='string'&&/^[a-f0-9]{16}$/.test(v);
const cash=n=>'CAD $'+(n/100).toFixed(2);
const same=(a,b)=>canonical(a)===canonical(b);
const days=b=>String(b['Covered dates']||b['Start date']||'').match(/\d{4}-\d\d-\d\d/g)||[];
const camp=s=>s&&paymentDay(s.Date)&&s.Time&&s.Venue&&['Planned','Confirmed'].includes(s['Session status'])&&
 (/^winter-[a-z]+-(am|pm):\d{4}-\d\d-\d\d$/.test(s['Source session ID'])&&s['Source session ID'].endsWith(':'+s.Date)||
 /^SS-\d{8}-.+-PROD$/.test(s['Source session ID'])&&/\bcamp\b/i.test(s.Session));
const options=(map,test,label)=>[...map].filter(([,r])=>test(r)).map(([id,r])=>({id,label:label(r)}));
const allowed={
 restore:['bookingId','lines'],shared:['bookingId','secondId','lines'],
 package:['playerId','sessions','feeCents'],price:['bookingId','feeCents'],
 deposit:['bookingId','messageId','reference','amountCents','depositDate','sentId'],
 date:['paymentId','depositDate'],move:['bookingId','allocationId']
};
export async function ownerCampChange({actor,input,db,projection,capture,today,clock,readDeposit}){
 if(actor?.role!=='owner'||!actor.email)deny('OWNER_ONLY',403);
 const {records,version}=projection(), get=name=>records.get(name);
 const players=get('Players'),families=get('Families'),sessions=get('Dated Attendance (internal)'),attendance=get('Attendance');
 const bookings=get('Bookings'),payments=get('Payments'),allocations=get('Payment Allocations'),intakes=get('Email Intake'),logs=get('Email Draft Log');
 const active=b=>['Accepted','Completed'].includes(b?.['Booking status'])&&camp(sessions.get(one(b['First session'])));
 const label=b=>[players.get(one(b.Player))?.Player,b['Booking reference'],days(b).join(', '),b['Charge review']==='Agreed'&&cents(b['Charge CAD'])!=null?cash(cents(b['Charge CAD'])):'Price pending'].join(' · ');
 const undated=p=>p.Verification==='Verified'&&p.Direction==='Incoming'&&p.Method==='E-transfer'&&!p['Payment date']&&
  /^INTERAC-[A-Z0-9]{6,24}$/.test(p['Source payment ID']||'')&&claimPaymentIds(p).length===1&&p['Payment Allocations']?.length>0;
 if(input?.action==='options'){
  return {
   players:options(players,p=>p['Player status']==='Active',p=>[p.Player,families.get(one(p.Family))?.Family].filter(Boolean).join(' · ')),
   sessions:options(sessions,camp,s=>[s.Date,s.Time,s.Venue,s.Session].join(' · ')).sort((a,b)=>a.label.localeCompare(b.label)),
   bookings:options(bookings,active,label),
   cancelled:options(bookings,b=>b['Booking status']==='Cancelled'&&b['Booking type']==='Camp package',label),
   owing:options(bookings,b=>active(b)&&b['Booking type']==='Drop-in'&&b['Due now CAD']>0,b=>label(b)+' · due '+cash(cents(b['Due now CAD']))),
   undated:options(payments,undated,p=>[p['Source payment ID'],cash(cents(p['Amount CAD'])),families.get(one(p.Family))?.Family].filter(Boolean).join(' · ')),
   allocations:options(allocations,a=>!payments.get(one(a.Payment))?.campSplit&&a['Review status']==='Verified allocation'&&active(bookings.get(one(a.Booking)))&&a['Applied CAD']>0,
    a=>[payments.get(one(a.Payment))?.['Payment reference'],cash(cents(a['Applied CAD'])),label(bookings.get(one(a.Booking)))].join(' · '))
  };
 }
 const {action,reason,id,preview,...args}=input||{};
 if(!Object.hasOwn(allowed,action)||!Object.keys(args).every(k=>allowed[action].includes(k))||
    typeof reason!=='string'||!reason.trim()||reason.length>300||/[\p{C}<>]/u.test(reason)||
    typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))deny('INVALID_REQUEST',400);
 const key='camp-change:'+id,signature=digest(canonical([actor.email,action,reason,args]));
 const prior=db.get('SELECT payload FROM ol_event WHERE key=?',key);
 if(prior){
  const saved=JSON.parse(prior.payload);
  if(saved.signature!==signature)reject('COMMAND_CONFLICT');
  return {...saved.result,duplicate:true};
 }
 const {feeCents,bookingId,playerId,messageId,depositDate,sentId,allocationId}=args;
 // The time of an invitation or label change cannot establish the bank date.
 // This command cannot change the amount, payment identity, or any allocation.
 if(action==='date'){
  const pid=args.paymentId,p=payments.get(pid);
  if(!validId(pid)||!p||!undated(p)||!paymentDay(depositDate)||depositDate>today()||!readDeposit)reject('DEPOSIT_DATE_CONFLICT');
  const [gmail]=claimPaymentIds(p),fid=one(p.Family);
  const event=await readDeposit({messageId:gmail});
  const matches=[...payments.values()].filter(v=>event?.verified&&noticeMatches(v,event));
  const lines=[...allocations].filter(([,a])=>a.Payment?.includes(pid));
  const received=event?.received&&new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver'}).format(new Date(event.received));
  if(!fid||!families.has(fid)||!received||depositDate<received||event?.type!=='payment'||event.id!==gmail||
     'INTERAC-'+event.ref?.toUpperCase()!==p['Source payment ID']||matches.length!==1||matches[0]!==p||
     !(event.amount>0)||cents(event.amount)!==cents(p['Amount CAD'])||
     lines.length!==p['Payment Allocations'].length||lines.some(([aid,a])=>!p['Payment Allocations'].includes(aid)||
      a['Review status']!=='Verified allocation'||one(a.Payment)!==pid||!(a['Applied CAD']>0)||cents(a['Amount CAD'])!==cents(a['Applied CAD'])||
      one(bookings.get(one(a.Booking))?.Family)!==fid)||
     lines.reduce((s,[,a])=>s+cents(a['Applied CAD']),0)!==cents(p['Training portion CAD']??p['Amount CAD']))reject('DEPOSIT_NOT_VERIFIED');
  const summary=[families.get(fid).Family,p['Source payment ID'],cash(cents(event.amount)),depositDate,'Verify bank date only. Normal receipt draft checks apply.'].join(' · ');
  const token=digest(canonical([id,version,signature,summary,gmail,today()]));
  if(preview===undefined)return {summary,preview:token};
  if(preview!==token||projection().version!==version)reject('CAMP_PREVIEW_STALE');
  return capture(actor.email,'interac-date',async(ledger,store)=>{
   ledger.save('payments',{'Payment date':depositDate},{id:pid});
   const result={saved:true,receiptId:pid,recordId:ledger.recordId('payments',pid)};
   store.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)',key,actor.email,'camp-correction',new Date(clock()).toISOString(),null,
    JSON.stringify({reason,signature,result,changes:[{paymentId:pid,messageId:gmail,depositDate}]}));
   return result;
  });
 }
 const b=bookings.get(bookingId);
 if(action!=='package'&&(!validId(bookingId)||!b||action!=='restore'&&!active(b)))reject('CAMP_BOOKING_REQUIRED');
 const pid=action==='package'?playerId:one(b.Player),person=players.get(pid),fid=one(person?.Family),family=families.get(fid);
 if(!validId(pid)||!person||person['Player status']!=='Active'||(person.Family?.length&&!family)||
    b&&(one(b.Family)!==fid||b.Family?.length>1))reject('CAMP_FAMILY_CONFLICT');
 if(['price','package'].includes(action)&&!(action==='package'&&feeCents===null)&&
   (!Number.isSafeInteger(feeCents)||feeCents<0||feeCents>10000000))deny('INVALID_PRICE',400);
 const checks=[],changes=[];
 const rowsFor=bid=>[...attendance].filter(([,a])=>a.Booking?.includes(bid)&&a['Coverage state']==='Active');
 function checkCoverage(bid){
  const book=bookings.get(bid),coverage=rowsFor(bid);
  if(!active(book)||!coverage.length||!same(coverage.map(([,a])=>a['Session date']).sort(),days(book).sort())||
     coverage.some(([,a])=>one(a.Player)!==one(book.Player)||one(a.Booking)!==bid||!camp(sessions.get(one(a.Session)))||
       sessions.get(one(a.Session)).Date!==a['Session date'])||
     !coverage.some(([,a])=>one(a.Session)===one(book['First session'])))reject('CAMP_COVERAGE_CONFLICT');
 }
 if(b&&action!=='restore')checkCoverage(bookingId);
 let summary,operation;
 if(action==='restore'||action==='shared'){
  ({summary,operation}=planReconciliation({records,actor,input,day:today(),camp,changes}));
 }else if(action==='package'){
  if(!Array.isArray(args.sessions)||!args.sessions.length||args.sessions.length>14||!args.sessions.every(validId))deny('INVALID_REQUEST',400);
  const slots=args.sessions.map(sid=>[sid,sessions.get(sid)]);
  if(slots.some(([,s])=>!camp(s)))reject('CAMP_COVERAGE_CONFLICT');
  slots.sort((a,b)=>a[1].Date.localeCompare(b[1].Date));
  const dates=slots.map(([,s])=>s.Date);
  if(new Set(dates).size!==slots.length||new Set(slots.map(([,s])=>s['Source session ID'].split(':')[0])).size!==1)reject('CAMP_COVERAGE_CONFLICT');
  const source='owner-camp:'+digest(canonical([pid,slots.map(([sid])=>sid)])).slice(0,32);
  if([...bookings.values()].some(r=>r['Source booking ID']===source))reject('CAMP_BOOKING_EXISTS');
  const supersede=[],seats=[];
  for(const [sid,s] of slots){
   const activeSeats=[...attendance].filter(([,a])=>a.Session?.includes(sid)&&a['Coverage state']==='Active');
   const own=activeSeats.filter(([,a])=>a.Player?.includes(pid));
   if(own.length>1||activeSeats.some(([,a])=>!one(a.Player)||one(a.Session)!==sid||a['Session date']!==s.Date))reject('CAMP_COVERAGE_CONFLICT');
   const reported=s['Expected headcount (owner reported)']??0;
   const auto=activeSeats.filter(([,a])=>/^(gmail-camp:|owner-camp:)/.test(a['Source coverage key']||'')).length;
   if(!Number.isInteger(s.Capacity)||!Number.isInteger(reported)||reported<0||
      Math.max(activeSeats.length,reported+auto)+(own.length?0:1)>s.Capacity)reject('CAMP_FULL');
   const [aid,a]=own[0]||[],oldId=one(a?.Booking),old=bookings.get(oldId);
   if([...bookings].some(([bid,r])=>bid!==oldId&&r.Player?.includes(pid)&&r['Booking status']!=='Cancelled'&&
     (r['First session']?.includes(sid)||days(r).includes(s.Date)&&sessions.get(one(r['First session']))?.Time===s.Time)))reject('CAMP_BOOKING_EXISTS');
   if(a){
    if(a.Enrollment?.length||a['Website Registrations']?.length||a['Pass visit assignment']||a.Booking?.length>1)reject();
    if(oldId){
     if(!old||old['Source booking ID']!=='coach:'+sid+':'+pid||old['Booking type']!=='Drop-in'||old['Booking status']!=='Accepted'||
       one(old.Player)!==pid||one(old.Attendance)!==aid||old['Payment Allocations']?.length||old.Payments?.length||
       old['Website Registrations']?.length||old['Verified applied CAD']!==0||old['Fixed-price package']||
       [...allocations.values()].some(v=>v.Booking?.includes(oldId))||[...logs.values()].some(v=>v['Email key']==='Confirmation:'+oldId&&['Draft','Creating','Sent'].includes(v.Status)))reject();
     checkCoverage(oldId);
     supersede.push([oldId,old]);
    }
   }else if([...attendance.values()].some(a=>a.Player?.includes(pid)&&a.Session?.includes(sid)||a['Source coverage key']===source+':'+sid))reject();
   seats.push({aid,sid,s});
  }
  const pricing=feeCents===null?'Price pending owner review':cash(feeCents);
  summary=person.Player+' · '+slots.map(([,s])=>s.Date+' '+s.Time).join(', ')+' · '+pricing+' · supersede '+supersede.length+' unpaid drop-ins · keep attendance and notes';
  operation=async ledger=>{
   const saved=ledger.save('bookings',{'Source booking ID':source,'Booking reference':'CAMP-'+id,'Booking status':'Accepted',
    'Booking type':'Camp package','Fixed-price package':true,Player:[pid],...(fid?{Family:[fid]}:{}),
    'First session':[slots[0][0]],'Accepted date':today(),'Start date':dates[0],'Covered dates':dates.join(', '),
    'Charge review':feeCents===null?'Needs pricing confirmation':'Agreed',...(feeCents===null?{}:{'Charge CAD':feeCents/100}),
    Notes:[reason,...supersede.map(([,v])=>v.Notes)].filter(Boolean).join('\n')},{key:'Source booking ID'});
   for(const [oldId,old] of supersede){
    ledger.save('bookings',{'Booking status':'Cancelled',Notes:[old.Notes,'Superseded by '+saved.id+'. '+reason].filter(Boolean).join('\n')},{id:oldId});
    changes.push({superseded:oldId,price:old['Charge CAD']});
   }
   for(const {aid,sid,s} of seats){
    const savedSeat=aid?ledger.save('attendance',{Booking:[saved.id]},{id:aid}):
     ledger.save('attendance',{'Source coverage key':source+':'+sid,'Attendance entry':person.Player+' · '+s.Session,
       Player:[pid],Session:[sid],Booking:[saved.id],'Coverage state':'Active','Coverage approved':true,'Session date':s.Date,
       'Attendance status':'Not marked'},{key:'Source coverage key'});
    changes.push({seat:savedSeat.id,previous:attendance.get(aid)?.Booking||[]});
   }
   return {bookingId:saved.id};
  };
 }else if(action==='price'){
  if(b['Booking type']!=='Camp package'||cents(b['Verified applied CAD'])==null||cents(b['Verified applied CAD'])>feeCents||
     !['Accepted','Completed'].includes(b['Booking status']))reject('CAMP_PRICE_CONFLICT');
  summary=label(b)+' → '+cash(feeCents);
  operation=async ledger=>{
   changes.push({bookingId,previous:b['Charge CAD']??null,feeCents});
   ledger.save('bookings',{'Charge review':'Agreed','Charge CAD':feeCents/100,'Fixed-price package':true,
    Notes:[b.Notes,'Owner fee correction. '+reason].filter(Boolean).join('\n')},{id:bookingId});
   return {bookingId};
  };
 }else{
  if(!family||!fid||b['Charge review']!=='Agreed'||!(b['Charge CAD']>0)||cents(b['Verified applied CAD'])==null||b['Verified applied CAD']<0)reject('CAMP_FAMILY_CONFLICT');
  const remaining=cents(b['Charge CAD'])-cents(b['Verified applied CAD']);
  const verify=(ledger,aid,value)=>{
   const row=ledger.list('allocations',['Applied CAD'],"RECORD_ID()='"+aid+"'")[0];
   if(cents(row?.fields['Applied CAD'])!==value)reject('CAMP_ALLOCATION_FAILED');
  };
  if(action==='move'){
   const a=allocations.get(allocationId),oldId=one(a?.Booking),old=bookings.get(oldId),payment=payments.get(one(a?.Payment));
   const value=cents(a?.['Applied CAD']);
   if(payment?.campSplit||!validId(allocationId)||oldId===bookingId||!active(old)||one(old.Family)!==fid||one(payment?.Family)!==fid||
      payment.Verification!=='Verified'||payment.Direction!=='Incoming'||a['Review status']!=='Verified allocation'||!value||value<0||
      cents(a['Amount CAD'])!==value||value>remaining||payment['Credit owner']?.length||
      [...allocations.values()].some(x=>x.Booking?.includes(bookingId)&&x.Payment?.includes(one(a.Payment))))reject('CAMP_ALLOCATION_CONFLICT');
   checkCoverage(oldId);
   summary=cash(value)+' · '+label(old)+' → '+label(b)+' · review any existing receipt';
   operation=async ledger=>{
    ledger.save('allocations',{Booking:[bookingId],'Booking reference':b['Booking reference'],Notes:[a.Notes,reason].filter(Boolean).join('\n')},{id:allocationId});
    verify(ledger,allocationId,value);
    changes.push({allocationId,from:oldId,to:bookingId,value});
    return {bookingId,allocationId};
   };
  }else{
   if(!validMail(messageId)||!/^([a-zA-Z0-9]{6,24})$/.test(args.reference)||!Number.isSafeInteger(args.amountCents)||args.amountCents<=0||
     sentId&&!validMail(sentId)||depositDate&&(!paymentDay(depositDate)||depositDate>today())||!readDeposit)deny('INVALID_REQUEST',400);
   const event=await readDeposit({messageId,sentId,family,person});
   if(event?.type!=='payment'||event.id!==messageId||event.verified!==true||event.ref?.toUpperCase()!==args.reference.toUpperCase()||
      cents(event.amount)!==args.amountCents||sentId&&event.sentId!==sentId)reject('DEPOSIT_NOT_VERIFIED');
   if(depositDate&&depositDate<new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver'}).format(new Date(event.received)))reject('DEPOSIT_DATE_CONFLICT');
   if(/\b(?:tip|gratuity|gift|donation)\b/i.test(event.memo||''))reject('DEPOSIT_CONFLICT');
   const intake=[...intakes].filter(([,i])=>i['Message ID']===messageId);
   const i=intake[0]?.[1],amount=args.amountCents,source='INTERAC-'+event.ref.toUpperCase();
   if(intake.length!==1||i.Kind!=='Payment claim'||!['Needs clarification','Matched'].includes(i.Review)||
      i.Family?.length&&one(i.Family)!==fid||cents(i['Candidate amount CAD'])!==amount)reject('DEPOSIT_INTAKE_CONFLICT');
   const matches=[...payments].filter(([,p])=>noticeMatches(p,event));
   const [rid,p]=matches[0]||[];
   if(matches.length>1||p&&(one(p.Family)!==fid||p.Verification!=='Verified'||p.Direction!=='Incoming'||p.Method!=='E-transfer'||
      cents(p['Amount CAD'])!==amount||p['Thank-you gift CAD']||p['Credit owner']?.length||
      p['Source payment ID']?.toUpperCase()!==source||p['Payment date']&&depositDate&&p['Payment date']!==depositDate||
      [...String(p['Evidence reference']).matchAll(/\bGmail ([a-f0-9]{16})\b/gi)].some(m=>m[1]!==messageId))||
      !p&&[...payments.values()].some(v=>one(v.Family)===fid&&cents(v['Amount CAD'])===amount&&!/^INTERAC-/i.test(v['Source payment ID']||'')))reject('DEPOSIT_CONFLICT');
   const lines=rid?[...allocations].filter(([,a])=>a.Payment?.includes(rid)):[];
   if(lines.length!== (p?.['Payment Allocations']?.length||0)||lines.length>1||lines.some(([,a])=>
      one(a.Payment)!==rid||one(a.Booking)!==bookingId||cents(a['Applied CAD'])!==amount||a['Review status']!=='Verified allocation')||
      !lines.length&&(amount>remaining||[...allocations.values()].some(a=>a['Allocation ID']===source+'-'+bookingId)))reject('CAMP_ALLOCATION_CONFLICT');
   const linkedLogs=[...logs.values()].filter(l=>rid&&l['Email key']==='Receipt:'+rid);
   if(linkedLogs.length>1)reject('RECEIPT_CONFLICT');
   const log=linkedLogs[0];
   if(sentId&&(log&&(!['Review','Sent'].includes(log.Status)||log['Gmail draft ID']||log['Sent Gmail ID']&&log['Sent Gmail ID']!==sentId)||
      [...logs.values()].some(l=>l['Sent Gmail ID']===sentId&&l!==log)))reject('RECEIPT_CONFLICT');
   summary=label(b)+' · '+event.ref+' · '+cash(amount)+(lines.length?' already applied':' to apply')+' · '+(depositDate||p?.['Payment date']||'Date in review')+
     (sentId?' · keep sent receipt in review, no replacement':' · normal draft checks');
   checks.push(event.ref,event.sentId||null);
   operation=async ledger=>{
    const ref=b['Family reference']||family.Family||fid;
    const evidence='Gmail '+messageId+'; Interac '+event.ref;
    const receipt=ledger.save('payments',{...(!p?{'Source payment ID':source,'Payment reference':source,'Amount CAD':amount/100,Direction:'Incoming',
     Verification:'Verified','Verified by':actor.email,Method:'E-transfer',Family:[fid],'Family reference':ref}:{}),
     'Evidence reference':p?.['Evidence reference']?.includes(evidence)?p['Evidence reference']:[p?.['Evidence reference'],evidence].filter(Boolean).join('\n'),
     ...(depositDate?{'Payment date':depositDate}:{}),'Payment context':[p?.['Payment context'],reason].filter(Boolean).join('\n')},rid?{id:rid}:{key:'Source payment ID'});
    if(!b['Family reference'])ledger.save('bookings',{'Family reference':ref},{id:bookingId});
    const aid=lines[0]?.[0]||ledger.save('allocations',{'Allocation ID':source+'-'+bookingId,Payment:[receipt.id],Booking:[bookingId],
     'Review status':'Verified allocation','Amount CAD':amount/100},{key:'Allocation ID'}).id;
    verify(ledger,aid,amount);
    ledger.save('intake',{Review:'Matched',Family:[fid],'Next action':'Verified deposit allocated. '+reason},{id:intake[0][0]});
    if(sentId)ledger.save('draftLog',{'Email key':'Receipt:'+receipt.id,'Email kind':'Receipt',Status:'Review',
     'Sent Gmail ID':sentId,Recipient:event.recipient,'Source record':'https://starsoccer.ca/coachdesk#view=ledger&record='+ledger.recordId('payments',receipt.id),
     'Review detail':'Already sent. Review the original receipt date with the owner. Do not redraft.'},{key:'Email key'});
    changes.push({bookingId,receiptId:receipt.id,allocationId:aid,messageId,amount,sentId});
    return {bookingId,receiptId:receipt.id,allocationId:aid};
   };
  }
 }
 const token=digest(canonical([id,version,signature,summary,checks,today()]));
 if(preview===undefined)return {summary,preview:token};
 if(preview!==token||projection().version!==version)reject('CAMP_PREVIEW_STALE');
 return capture(actor.email,'camp-'+action,async(ledger,store)=>{
  const result={saved:true,...await operation(ledger)};
  result.recordId=ledger.recordId('bookings',result.bookingId);
  store.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)',key,actor.email,'camp-correction',new Date(clock()).toISOString(),null,
   JSON.stringify({reason,signature,result,changes}));
  return result;
 });
}
