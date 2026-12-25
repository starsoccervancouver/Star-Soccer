import {deny} from './coach-store.mjs';
import {noticeMatches,paymentDay} from './deposit-match.mjs';

const one=v=>Array.isArray(v)&&v.length===1?v[0]:null;
const cents=n=>Number.isFinite(n)?Math.round(n*100):null;
const requireFact=(ok,code)=>{if(!ok)deny(code,409);};
const money=n=>'$'+(n/100).toFixed(2);

// Owner attestation is required, as in Books. A notice by itself never posts money.
export function planReconciliation({records,actor,input,day,camp,changes}){
 const {action,bookingId,secondId,lines,reason}=input;
 const get=k=>records.get(k),books=get('Bookings'),seats=get('Attendance'),sessions=get('Dated Attendance (internal)');
 const split=action==='shared',booking=books.get(bookingId);
 const parties=(split?[bookingId,secondId]:[bookingId]).map(id=>{
  const b=books.get(id),pid=one(b?.Player),person=get('Players').get(pid),fid=one(person?.Family);
  requireFact(person?.['Player status']==='Active'&&fid&&get('Families').has(fid)&&one(b.Family)===fid,'CAMP_FAMILY_CONFLICT');
  const roster=[...seats].filter(([,a])=>a.Booking?.includes(id));
  requireFact(roster.length&&roster.every(([aid,a])=>one(a.Booking)===id&&one(a.Player)===pid&&b.Attendance?.includes(aid))&&
   roster.length===b.Attendance.length&&!b['Payment Allocations']?.length&&!b.Payments?.length&&b['Verified applied CAD']===0&&
   ![...get('Payment Allocations').values()].some(a=>a.Booking?.includes(id)),'CAMP_LINK_OR_PAYMENT_CONFLICT');
  return {id,b,pid,fid,roster,name:person.Player};
 });
 const [payer,guest]=parties;
 requireFact(typeof lines==='string'&&lines.length<=1500,'CAMP_DEPOSIT_FORMAT');
 const used=new Set();
 const deposits=lines.trim().split(/[;\n]+/).map(line=>{
  const [visit,date,value,ref,id,...extra]=line.trim().split(/[,\s]+/);
  requireFact(typeof ref==='string'&&typeof id==='string'&&!extra.length&&paymentDay(visit)&&visit<=day&&paymentDay(date)&&date<=day&&
   /^\d{1,5}(\.\d{1,2})?$/.test(value)&&Number(value)>0&&/^[a-z0-9]{6,24}$/i.test(ref||'')&&/^[a-f0-9]{16}$/.test(id||''),'CAMP_DEPOSIT_FORMAT');
  const amount=cents(Number(value)),source='INTERAC-'+ref.toUpperCase();
  for(const key of [visit,id,source]){
   requireFact(!used.has(key),'DUPLICATE_DEPOSIT_OR_DATE');used.add(key);
  }
  requireFact(![...get('Payments').values()].some(p=>noticeMatches(p,{id,ref})||
    one(p.Family)===payer.fid&&p.Method==='E-transfer'&&p['Payment date']===date&&cents(p['Amount CAD'])===amount&&!/^INTERAC-/i.test(p['Source payment ID']||'')),'DEPOSIT_CONFLICT');
  const intake=[...get('Email Intake')].filter(([,i])=>i['Message ID']===id);
  requireFact(intake.length<=1&&intake.every(([,i])=>i.Kind==='Payment claim'&&['Matched','Needs clarification'].includes(i.Review)&&
    (!i.Family?.length||one(i.Family)===payer.fid)&&cents(i['Candidate amount CAD'])===amount),'DEPOSIT_INTAKE_CONFLICT');
  return {visit,date,amount,ref,id,source,intake:intake[0]?.[0]};
 }).sort((a,b)=>a.visit.localeCompare(b.visit));
 const total=deposits.reduce((s,d)=>s+d.amount,0),restore=[];
 let summary;
 if(split){
  requireFact(deposits.length===1&&payer.fid!==guest.fid,'CAMP_SPLIT_FAMILIES');
  let session;
  for(const party of parties){
   const {b,roster}=party;
   const attended=roster.filter(([,a])=>a['Coverage state']==='Active'&&a['Attendance status']==='Present');
   const a=attended[0]?.[1],sid=one(a?.Session),s=sessions.get(sid);
   requireFact(b['Booking type']==='Drop-in'&&['Completed','Accepted'].includes(b['Booking status'])&&b['Billing basis']==='Attendance'&&
    b['Charge review']==='Agreed'&&attended.length===1&&camp(s)&&s.Date===deposits[0].visit&&a['Session date']===s.Date&&
    (!session||sid===session)&&b['Due now CAD']>0&&b['Due now CAD']===b['Attendance-adjusted charge CAD'],'CAMP_SPLIT_ATTENDANCE');
   session=sid;party.share=cents(b['Due now CAD']);
  }
  requireFact(payer.share+guest.share===total,'CAMP_SPLIT_AMOUNT');
  summary='One transfer from '+payer.name+'’s family. '+parties.map(p=>p.name+' '+money(p.share)).join(' + ');
 }else{
  requireFact(booking['Booking status']==='Cancelled'&&booking['Booking type']==='Camp package'&&
    payer.roster.every(([,a])=>a['Coverage state']==='Void')&&deposits.length<=7,'CAMP_CANCELLED_SEATS_REQUIRED');
  const block=sessions.get(one(booking['First session']))?.['Source session ID']?.split(':')[0];
  requireFact(/^winter-(christmas|boxing)-(am|pm)$/.test(block),'CAMP_SEAT_CONFLICT');
  for(const d of deposits){
   const matched=payer.roster.filter(([,a])=>a['Session date']===d.visit);
   const [aid,a]=matched[0]||[],sid=one(a?.Session),s=sessions.get(sid);
   requireFact(matched.length===1&&camp(s)&&s['Source session ID']===block+':'+d.visit&&
    !a.Enrollment?.length&&!a['Pass visit assignment']&&!a['Hold weekly visit charge']&&
    ![...seats].some(([other,v])=>other!==aid&&v.Session?.includes(sid)&&v.Player?.includes(payer.pid)),'CAMP_SEAT_CONFLICT');
   requireFact(![...books].some(([id,b])=>id!==bookingId&&b.Player?.includes(payer.pid)&&b['Booking status']!=='Cancelled'&&
     (b['First session']?.includes(sid)||String(b['Covered dates']||b['Start date']).includes(d.visit)&&sessions.get(one(b['First session']))?.Time===s.Time)),'CAMP_BOOKING_EXISTS');
   const active=[...seats.values()].filter(v=>v.Session?.includes(sid)&&v['Coverage state']==='Active');
   const reported=s['Expected headcount (owner reported)']??0;
   requireFact(Number.isInteger(s.Capacity)&&Number.isInteger(reported)&&reported>=0&&
    Math.max(active.length,reported+active.filter(v=>/^(gmail-camp:|owner-camp:)/.test(v['Source coverage key']||'')).length)<s.Capacity,'CAMP_FULL');
   requireFact(d.amount===deposits[0].amount&&(!Number.isFinite(s['Session rate CAD'])||cents(s['Session rate CAD'])===d.amount),'CAMP_RATE_CONFLICT');
   restore.push({aid,sid,previous:a['Attendance status']});
  }
  summary=payer.name+' · replace cancelled package with '+restore.length+' attended drop-ins at '+money(deposits[0].amount)+' each. Other dates stay void.';
 }
 summary+=' '+deposits.map(d=>d.visit+' → '+money(d.amount)+' deposited '+d.date+' ('+d.ref+')').join(' · ')+'. Total '+money(total)+'. Hold receipts for review.';
 const operation=async ledger=>{
  if(!split){
   changes.push({bookingId,previous:{status:booking['Booking status'],price:booking['Charge CAD'],dates:booking['Covered dates']},restore});
   // Reinstating attendance is not a new registration. Preserve existing correspondence.
   if(![...get('Email Draft Log').values()].some(l=>l['Email key']==='Confirmation:'+bookingId)){
    ledger.save('draftLog',{'Email key':'Confirmation:'+bookingId,'Email kind':'Confirmation',Status:'Obsolete',
     'Review detail':'Past visits reconciled by owner. No new registration.'},{key:'Email key'});
   }
   ledger.save('bookings',{'Booking status':'Accepted','Booking type':'Drop-in','Fixed-price package':false,
    'Charge CAD':total/100,'Agreed per-visit CAD':deposits[0].amount/100,'Charge review':'Agreed',
    'First session':[restore[0].sid],'Start date':deposits[0].visit,'Covered dates':deposits.map(d=>d.visit).join(', '),
    Notes:[booking.Notes,reason].filter(Boolean).join('\n')},{id:bookingId});
   for(const {aid} of restore)ledger.save('attendance',{'Coverage state':'Active','Coverage approved':true,'Attendance status':'Present'},{id:aid});
  }
  for(const d of deposits){
   const receipt=ledger.save('payments',{'Source payment ID':d.source,'Payment reference':d.source,'Amount CAD':d.amount/100,
    Direction:'Incoming',Verification:'Verified','Verified by':actor.email,Method:'E-transfer',Family:[payer.fid],
    'Family reference':booking['Family reference']||get('Families').get(payer.fid).Family||payer.fid,
    'Payment date':d.date,'Evidence reference':'Gmail '+d.id+'; Interac '+d.ref,'Payment context':reason},{key:'Source payment ID'});
   const parts=parties.map(p=>{
    const amount=p.share??d.amount,key=d.source+'-'+p.id;
    requireFact(![...get('Payment Allocations').values()].some(a=>a['Allocation ID']===key),'CAMP_ALLOCATION_CONFLICT');
    const a=ledger.save('allocations',{'Allocation ID':key,Payment:[receipt.id],Booking:[p.id],'Amount CAD':amount/100,
     'Review status':'Verified allocation'},{key:'Allocation ID'});
    return {aid:a.id,bid:p.id,fid:p.fid,pid:p.pid,amount};
   });
   if(split)ledger.authorizeCampSplit(receipt.id,parts);
   changes.push({receiptId:receipt.id,parts,shared:split,messageId:d.id});
   if(d.intake)ledger.save('intake',{Review:'Matched',Family:[payer.fid],'Next action':'Owner verified deposit. '+reason},{id:d.intake});
   ledger.save('draftLog',{'Email key':'Receipt:'+receipt.id,'Email kind':'Receipt',Status:'Obsolete',
    'Source record':'https://starsoccer.ca/coachdesk#view=ledger&record='+ledger.recordId('payments',receipt.id),
    'Review detail':'Manual camp reconciliation. Check prior receipts and privacy before any correspondence.'},{key:'Email key'});
  }
  for(const p of parties){
   const b=ledger.list('bookings',['Verified applied CAD','Attendance-adjusted charge CAD','Balance CAD','Billing basis','Attended visits'],"RECORD_ID()='"+p.id+"'")[0]?.fields;
   requireFact(b?.['Billing basis']==='Attendance'&&b['Attended visits']===(split?1:deposits.length)&&b['Balance CAD']===0&&cents(b['Verified applied CAD'])===(p.share??total)&&b['Attendance-adjusted charge CAD']===b['Verified applied CAD'],'CAMP_ALLOCATION_FAILED');
  }
  return {bookingId};
 };
 return {summary,operation};
}
