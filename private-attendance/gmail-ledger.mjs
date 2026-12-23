import {memoTarget,noticeMatches} from './deposit-match.mjs';
import {identifyCreditOwner} from './credit-owner.mjs';
import {recordPrivateEvent} from './private-booking.mjs';
import {recordPrivateSessionReply} from './private-session-reply.mjs';
import {createHash} from 'node:crypto';
import {normalize} from './gmail-message.mjs';
import {campRequest, campVersions, placeCampRegistration,weeklyRequest,campVisitFields,campVisitColumns,preserveCampVisit} from './camp-placement.mjs';
import {wasReturnedToReceipt} from './receipt-returns.mjs';

const defaults = {draftLog:'Email Draft Log',enrollments:'Recurring Enrollments',programs:'Session Dates',suppression:'Newsletter Suppression',sessions:'Dated Attendance (internal)',attendance:'Attendance',families:'Families',players:'Players',bookings:'Bookings',payments:'Payments',allocations:'Payment Allocations',intake:'Email Intake',registrations:'Website Registrations',templates:'Email Templates',staff:'Staff',expenses:'Business Expenses',attribution:'Registration Attribution'};
const quote = s => "'" + String(s).replaceAll('\\','\\\\').replaceAll("'","\\'") + "'";
const exact = (field,value) => '{'+field+'}='+quote(value);
const compact = fields => Object.fromEntries(Object.entries(fields).filter(([,v])=>v!==undefined && v!==null && v!==''));
const cents = value => Number.isFinite(value) ? Math.round(value*100) : null;
const words = (source,term) => !!term && (' '+normalize(source)+' ').includes(' '+normalize(term)+' ');
const one = (links,id) => links?.length===1&&links[0]===id;
const depositedBy = 'Star Soccer owner via Gmail Deposited label';
const afterCutover = (received,since) => typeof since==='string'&&Date.parse(received)>=Date.parse(since);
const registrationFields=['Reference','Source Gmail ID','Received at','Parent email','Family','Child','Player','Booking','Status','Age','Registration kind','Camp session keys','Confirmation Gmail ID','Player history at registration','Landing page path','Visit ID'];
export function airtableClient(config, token, fetchFn=fetch) {
  async function request(url,options={}) {
    const res=await fetchFn(url,{...options,redirect:'manual',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}});
    if(!res.ok) throw Error('AIRTABLE_'+res.status);
    return res.json();
  }
  const urlFor = name=>new URL('https://api.airtable.com/v0/'+config.baseId+'/'+encodeURIComponent(config.tables[name]||defaults[name]));
  async function writeRecords(name,records,options={}) {
    const data = await request(urlFor(name), {method:'PATCH',body:JSON.stringify({
      records,...options
    })});
    if(data.records?.length!==records.length)throw Error('AIRTABLE_WRITE_UNCERTAIN');
    return data.records;
  }
  function saveMany(name,values,{key,id}={}) {
    const records=values.map(fields=>({...(id ? {id} : {}),fields:compact(fields)}));
    return writeRecords(name,records,id ? {} : {performUpsert:{fieldsToMergeOn:[key]}});
  }
  return {
    async listPage(name,fields,filter,offset){
      const url=urlFor(name);
      fields.forEach(f=>url.searchParams.append('fields[]',f));
      if(filter)url.searchParams.set('filterByFormula',filter);
      if(offset)url.searchParams.set('offset',offset);
      return request(url);
    },
    async list(name,fields,filter) {
      const url=urlFor(name),rows=[],seen=new Set();
      fields.forEach(f=>url.searchParams.append('fields[]',f));
      if(filter)url.searchParams.set('filterByFormula',filter);
      do {
        const page=await request(url);
        if(!Array.isArray(page.records))throw Error('AIRTABLE_PAGE');
        rows.push(...page.records);
        if(!page.offset)return rows;
        if(seen.has(page.offset)||rows.length>10000)throw Error('AIRTABLE_PAGE_LIMIT');
        seen.add(page.offset);url.searchParams.set('offset',page.offset);
      }while(true);
    },
    saveMany,
    updateExisting(name,ids,fields) {
      if (!ids.length || ids.length>10 || !ids.every(id=>/^rec[A-Za-z0-9]{14}$/.test(id))) throw Error('INVALID_AIRTABLE_UPDATE');
      return writeRecords(name,ids.map(id=>({id,fields})));
    },
    async save(name,fields,{key,id}={}) {
      const [row] = await saveMany(name,[fields],{key,id});
      return row;
    }
  };
}
import {formInquiryNote} from './parent-email-notes.mjs';
export async function syncLedgerEvent(db,event,{campPlacementSince,confirmedDraftFlow=false,readPublished,trackConfirmation=false,readPrivateForm,reviewFamilyMatch,queueConfirmation,now=new Date()}={}) {
  if(!event)return;
  const e=event;
  if(e.type==='private-session-reply')return recordPrivateSessionReply(db,e,readPrivateForm);
  if(e.type==='private-inquiry'||e.type==='private-confirmation')return recordPrivateEvent(db,e);
  if(['camp-confirmation','registration-confirmation'].includes(e.type)){
    if(e.type==='camp-confirmation'&&afterCutover(e.received,campPlacementSince))await recordCampConfirmation(db,e,campPlacementSince,now,readPrivateForm);
    if(trackConfirmation&&!(e.type==='camp-confirmation'&&afterCutover(e.received,campPlacementSince))){
      const matches=await db.list('registrations',['Reference','Parent email','Received at','Player history at registration','Confirmation Gmail ID','Status','Booking','Player','Family'],exact('Reference',e.reference));
      const r=matches[0],f=r?.fields;
      const drafted=confirmedDraftFlow&&f?.Status==='Expected'&&f.Booking?.length===1&&f.Player?.length===1&&f.Family?.length===1;
      if(matches.length===1&&f.Reference===e.reference&&(f['Player history at registration']||drafted)&&!f['Confirmation Gmail ID']&&f.Status!=='Declined'&&f['Parent email']?.trim().toLowerCase()===e.contact&&Date.parse(e.received)>=Date.parse(f['Received at'])){
        await db.save('registrations',{'Confirmation Gmail ID':e.id,...(drafted?{Status:'Confirmed'}:{})},{id:r.id});
      }
    }
    return;
  }
  const nativeCamp=db.nativeCampPlacement&&e.type==='registration'&&campVersions.includes(e.version)&&
    (!Number.isFinite(Date.parse(campPlacementSince))||afterCutover(e.received,campPlacementSince));
  const entries=await db.list('intake',['Review','Kind','Next action','Family','Web client reference'],exact('Message ID',e.id));
  if(nativeCamp&&entries.length>1)return {status:'review'};
  const existingIntake=entries[0];
  if(nativeCamp&&existingIntake&&(!['Matched','Needs clarification','New'].includes(existingIntake.fields.Review)||
     existingIntake.fields.Kind!=='Registration candidate'||existingIntake.fields['Web client reference']!==e.reference))return {status:'review'};
  const emailAcceptance=e.type==='accepted-inquiry'||e.acceptanceReview;
  if(emailAcceptance){
    if(existingIntake)return;
    const prefix='LEFT({Web client reference},'+e.reference.length+')='+quote(e.reference);
    const prior=await db.list('intake',['Web client reference'],'AND('+exact('Source','Accepted inquiry via Gmail')+','+exact('Gmail thread ID',e.thread)+','+prefix+')');
    if(prior.some(({fields:f})=>f['Web client reference']===e.reference||f['Web client reference']?.startsWith(e.reference+'-')))return;
  }
  async function intake(kind,review,next,extras={},placement) {
    const fields={'Message ID':e.id,Source:'Star Soccer Gmail',Sender:e.sender,Subject:e.subject,'Received date':e.received.slice(0,10),Kind:kind,Review:review,'Gmail thread ID':e.thread,'Original message link':'https://mail.google.com/mail/u/?authuser=starsoccervancouver%40gmail.com#all/'+e.id,'Next action':next,...extras};
    if(nativeCamp){
      let row=existingIntake;
      if(!row)row=await db.save('intake',fields,{key:'Message ID'});
      else if(row.fields.Review!==review||review==='Needs clarification'&&row.fields['Next action']!==next)
        await db.save('intake',{Review:review,'Next action':next,Family:extras.Family},{id:row.id});
      return placement?.placed?{...placement,intakeId:row.id,status:'placed'}:
        {status:'review',...(/^Check the missing or duplicated session/.test(next)?{retryable:true}:{})};
    }
    if(existingIntake){
      if(e.type!=='payment'||existingIntake.fields.Review==='Matched')return;
      // Keep historical instructions and annotations. Add the current finding once.
      const old=existingIntake.fields['Next action']||'';
      fields['Next action']=old.includes(next)?old:[old,next].filter(Boolean).join('\n');
      return db.save('intake',{'Next action':fields['Next action'],Review:review,...extras},{id:existingIntake.id});
    }
    return db.save('intake',fields,{key:'Message ID'});
  }
  if(e.type==='payment'&&entries.length>1)throw Error('PAYMENT_INTAKE_CONFLICT');
  if(e.type==='payment' && ['Ignore','Duplicate'].includes(existingIntake?.fields.Review))return;
  if(e.type==='payment'){
    // These migration holds predate live intake and require individual reconciliation.
    if(existingIntake?.fields.Review==='Needs clarification'&&/^Historical notice\. Verify settlement/im.test(existingIntake.fields['Next action']||''))return;
    return payment(db,e,intake,existingIntake);
  }
  const families=e.contact?await db.list('families',['Email','Secondary guardian email','Guardian name'], 'OR('+exact('Email',e.contact)+','+exact('Secondary guardian email',e.contact)+')'):[];
  let family=families.length===1?families[0]:null;
  const summary={'Parent email':e.contact,'Parent name':e.guardian,'Player name':e.child,'Requested training':e.option,'Web client reference':e.reference,'Body excerpt':e.excerpt,...(family?{Family:[family.id]}:{})};
  if(e.type==='inquiry')return e.acceptanceReview?
    intake('Registration candidate','Needs clarification','Confirm the player and session for this parent’s reply.',{...summary,Source:'Accepted inquiry via Gmail'}):
    e.offerReplyReview?intake('Question','Needs clarification','Read the reply and clarify the offer before approving a booking.',summary):
    intake('Question','New','Review the parent inquiry.',{...summary,...formInquiryNote(e)});
  if((!e.form&&e.type!=='accepted-inquiry')||!e.contact||!e.child||!/^SS-[A-Z0-9-]{4,100}$/i.test(e.reference||''))return intake('Registration candidate','Needs clarification','Review this registration message and match it to a child and program.',summary);
  if(nativeCamp&&(e.sender!=='noreply@formspree.io'||!/^SS-(CAMP|DAY)-[A-Z0-9-]{4,80}$/.test(e.reference)))
    return intake('Registration candidate','Needs clarification','Check the original Formspree sender and camp reference.',summary);
  if(nativeCamp&&!Number.isFinite(Date.parse(campPlacementSince)))
    return intake('Registration candidate','Needs clarification','Camp placement is not configured. Check the start date before retrying.',summary);
  const matches=emailAcceptance?[]:await db.list('registrations',registrationFields, 'OR('+exact('Source Gmail ID',e.id)+','+exact('Reference',e.reference)+')');
  if(nativeCamp&&!existingIntake&&!matches.length){
    // Ambiguous family matches stop at intake, before any registration
    // exists. A duplicate delivery must not bypass that unresolved decision.
    const prior=(await db.list('intake',['Kind','Sender','Parent email','Player name'],exact('Web client reference',e.reference)))
      .filter(({fields:f})=>f.Kind==='Registration candidate'&&f.Sender==='noreply@formspree.io');
    if(prior.length){
      if(prior.length===1&&prior[0].fields['Parent email']===e.contact&&normalize(prior[0].fields['Player name'])===normalize(e.child))
        return {status:'review'};
      return intake('Registration candidate','Needs clarification','Resolve conflicting intake identities for this reference before placing.',summary);
    }
  }
  if(matches.length>1||matches.some(r=>(r.fields.Child&&normalize(r.fields.Child)!==normalize(e.child))||(r.fields['Parent email']&&r.fields['Parent email'].toLowerCase()!==e.contact)))return intake('Registration candidate','Needs clarification','Conflicting registration reference or identity. Review the existing entries.',summary);
  if(reviewFamilyMatch&&await reviewFamilyMatch(db,e,families)){
    const {Family:unconfirmed,...details}=summary;
    return intake('Registration candidate','Needs clarification','Review the existing family and player before linking this registration.',details);
  }
  let registration=matches[0], children=[];
  if(nativeCamp&&registration){
    const r=registration.fields,request=campRequest(e,new Date(e.received));
    const slots=request?.slots.map(slot=>slot.key).sort().join('; ');
    if(r.Reference!==e.reference||r['Registration kind']!==e.version||!r.Child||!r['Parent email']||
       r['Source Gmail ID']===e.id&&Math.floor(Date.parse(e.received)/1000)!==Math.floor(Date.parse(r['Received at'])/1000)||
       r.Age!=null&&Number(e.age)!==Number(r.Age)||!request||
       r['Camp session keys']&&r['Camp session keys'].split(/;\s*/).sort().join('; ')!==slots)
      return intake('Registration candidate','Needs clarification','Check the original reference, age, dates and camp price against the existing registration.',summary);
    // A second envelope cannot replace the authenticated original. Its durable
    // queue item or single intake entry remains the source for recovery.
    if(r['Source Gmail ID']!==e.id){
      const prior=await db.list('intake',['Web client reference','Review'],exact('Message ID',r['Source Gmail ID']));
      if(prior.length===1&&prior[0].fields['Web client reference']===e.reference)
        return {status:prior[0].fields.Review==='Matched'&&r.Booking?.length===1?'already-placed':'review'};
      return intake('Registration candidate','Needs clarification','Check the original submission for this reference before retrying placement.',summary);
    }
    if(r['Confirmation Gmail ID']||r.Status==='Confirmed')return {status:'already-placed'};
    if(r.Status==='Expected'&&r.Booking?.length===1&&existingIntake?.fields.Review==='Matched'){
      const seats=await db.list('attendance',['Booking','Coverage state']);
      // Only an incomplete, unconfirmed placement can re-enter the normal
      // planner. It revalidates each original key, capacity and any voids.
      const linked=seats.filter(a=>a.fields.Booking?.includes(r.Booking[0]));
      if(linked.length>=request.slots.length||linked.some(a=>a.fields['Coverage state']!=='Active'))
        return {status:'already-placed',placed:true,intakeId:existingIntake.id,registrationId:registration.id,bookingId:r.Booking[0]};
    }
    if(!['Expected','Needs review','Processing'].includes(r.Status))
      return intake('Registration candidate','Needs clarification','Check the existing registration decision. No placement was changed.',summary);
  }
  if(registration&&registration.fields['Source Gmail ID']===e.id&&e.playerHistory&&!registration.fields['Player history at registration'])await db.save('registrations',{'Player history at registration':e.playerHistory},{id:registration.id});
  const weekly=confirmedDraftFlow && ['SS-WEEKLY-V2','SS-PASS-V1'].includes(e.version)?weeklyRequest(e,await readPublished?.()):null;
  const campFlow=afterCutover(e.received,campPlacementSince)&&(campVersions.includes(e.version)||!!weekly);
  const request=weekly||(campFlow?campRequest(e,new Date(e.received)):null);
  const awaitingPlacement=nativeCamp||!registration||['Needs review','Processing'].includes(registration.fields.Status)&&!registration.fields.Booking?.length;
  const missingProfile=registration&&registration.fields['Source Gmail ID']===e.id&&registration.fields.Status!=='Declined'&&
    (!registration.fields.Player?.length||!registration.fields.Family?.length);
  if(!registration || campFlow&&awaitingPlacement || missingProfile){
    if(!family&&!families.length&&!registration?.fields.Family?.length&&!registration?.fields.Player?.length){
      family=await db.save('families',{Family:(e.guardian||e.child)+' family',Email:e.contact,'Guardian name':e.guardian,'Contact status':'New'},{key:'Email'});
    }
    const players=family?await db.list('players',['Player','Family','Player status',...(nativeCamp?['Source player ID']:[])]):[];
    children=players.filter(p=>family&&p.fields.Family?.includes(family.id)&&normalize(p.fields.Player)===normalize(e.child));
    const childName=normalize(e.child);
    const newFirstName=e.playerHistory==='First-time verified' &&
      /^\p{L}[\p{L}\p{M}]{1,99}$/u.test(e.child) &&
      !players.some(({fields:p})=>(!p.Family?.length||p.Family.includes(family?.id)) &&
        normalize(p.Player).split(' ')[0]===childName);
    if(family&&(!registration?.fields.Family?.length||one(registration.fields.Family,family.id))&&children.length===0&&!registration?.fields.Player?.length&&
       !players.some(({fields:p})=>!p.Family?.length&&normalize(p.Player)===childName)&&
       e.child.length<=100&&(childName.includes(' ')||newFirstName)&&!/[\r\n]/.test(e.child)){
      const key=createHash('sha256').update(family.id+'\n'+normalize(e.child)).digest('hex');
      if(nativeCamp&&players.some(p=>p.fields['Source player ID']==='gmail-player:'+key))
        return intake('Registration candidate','Needs clarification','Check the existing player profile. Its name or family has changed.',summary);
      const player=await db.save('players',{Player:e.child,Family:[family.id],Age:/^\d{1,2}$/.test(e.age||'')?Number(e.age):undefined,
        'Player status':'Active','Source player ID':'gmail-player:'+key},{key:'Source player ID'});
      children=[player];
    }
  }
  const player=children.length===1&&one(children[0].fields.Family,family?.id)?children[0]:null;
  if(emailAcceptance){
    const linked=family&&player&&player.fields['Player status']!=='Inactive';
    return intake('Registration candidate','Needs clarification',linked?`Parent confirmed ${e.child} for ${e.option}. Check the latest reply and roster. To approve, open that session in Coach Desk, add the existing player and confirm the agreed fee.`:
      'Parent confirmed. Verify the family and player before approving the booking.',{...summary,Source:'Accepted inquiry via Gmail',
        ...(family?{Family:[family.id]}:{}),'Web client reference':linked?e.reference+'-'+player.id:e.reference});
  }
  if(missingProfile&&player&&(!registration.fields.Family?.length||one(registration.fields.Family,family.id))&&
     (!registration.fields.Player?.length||one(registration.fields.Player,player.id))){
    registration=await db.save('registrations',{Family:[family.id],Player:[player.id]},{id:registration.id});
  }
  if(!registration){
    registration=await db.save('registrations',compact({Reference:e.reference,'Source Gmail ID':e.id,'Received at':e.received,'Parent email':e.contact,Child:e.child,
      Age:/^\d{1,2}$/.test(e.age||'')?Number(e.age):undefined,Experience:e.experience,'Requested option':e.option,Weekday:e.training,'Next session date':e.dates?.match(/\d{4}-\d{2}-\d{2}/)?.[0],
      'Registration kind':e.version,'Player history at registration':e.playerHistory,'Referral source':e.referral,Status:'Needs review',...(family?{Family:[family.id]}:{}),...(player?{Player:[player.id]}:{}),...e.attribution}),{key:'Reference'});
  }
  if(campFlow&&awaitingPlacement&&registration.fields['Source Gmail ID']===e.id){
    if(!request&&nativeCamp)return intake('Registration candidate','Needs clarification','Check the original camp dates, slot keys, age and quoted price before placing.',summary);
    if(!request||!player||player.fields['Player status']!=='Active'||
       registration.fields.Family?.length&&!one(registration.fields.Family,family?.id)||
       registration.fields.Player?.length&&!one(registration.fields.Player,player.id)){
      return intake('Registration candidate','Needs clarification','Review the player, family and camp request before confirming.',summary);
    }
    if(!nativeCamp&&!confirmedDraftFlow&&!await hasVerifiedDeposit(db,player.id,family.id)){
      await db.save('registrations',{Status:'Processing',Family:[family.id],Player:[player.id],
        'Camp session keys':request.slots.map(slot=>slot.key).join('; '),
        'Processing notes':'Pending owner confirmation. Check availability and the original registration.'},{id:registration.id});
      return intake('Registration candidate','Matched','Player linked. Check capacity and send the first camp confirmation.',{...summary,Family:[family.id]});
    }
    const placement=await placeCampRegistration(db,{event:e,registration,family,player,now,weekly});
    if(placement.placed && confirmedDraftFlow&&!nativeCamp)await queueConfirmation?.();
    return intake('Registration candidate',placement.placed?'Matched':'Needs clarification',placement.message,{...summary,...(family?{Family:[family.id]}:{})},placement);
  }
  if(campFlow && confirmedDraftFlow && registration.fields['Source Gmail ID']===e.id &&
     registration.fields.Status==='Expected' && registration.fields.Booking?.length===1 &&
     !registration.fields['Confirmation Gmail ID'])await queueConfirmation?.();
  const linked=registration.fields.Player?.length===1&&registration.fields.Family?.length===1;
  return intake('Registration candidate',linked?'Matched':'Needs clarification',linked?'Registration captured. Review placement and availability.':'Verify the player and family before linking this registration.',{...summary,...(family?{Family:[family.id]}:{})});
}

async function hasVerifiedDeposit(db,playerId,familyId) {
  const bookings=await db.list('bookings',['Player','Family','Payment Allocations']);
  const ids=new Set(bookings.filter(({fields:f})=>one(f.Player,playerId)&&one(f.Family,familyId))
    .flatMap(({fields:f})=>f['Payment Allocations']||[]));
  if(!ids.size)return false;
  const allocations=await db.list('allocations',['Booking','Payment','Applied CAD','Review status']);
  const bookingIds=new Set(bookings.filter(({fields:f})=>one(f.Player,playerId)&&one(f.Family,familyId)).map(row=>row.id));
  const paymentIds=new Set(allocations.filter(({id,fields:f})=>ids.has(id)&&f.Booking?.length===1&&bookingIds.has(f.Booking[0])&&
    f.Payment?.length===1&&f['Review status']==='Verified allocation'&&cents(f['Applied CAD'])>0).map(({fields:f})=>f.Payment[0]));
  if(!paymentIds.size)return false;
  const payments=await db.list('payments',['Family','Direction','Method','Verification','Verified by','Source payment ID']);
  return payments.some(({id,fields:f})=>paymentIds.has(id)&&one(f.Family,familyId)&&f.Direction==='Incoming'&&f.Method==='E-transfer'&&
    f.Verification==='Verified'&&f['Verified by']===depositedBy&&/^INTERAC-/.test(f['Source payment ID']||''));
}

async function recordCampConfirmation(db,confirmation,since,now,readOriginalForm) {
  const records=await db.list('registrations',registrationFields,exact('Reference',confirmation.reference));
  const row=records[0], f=row?.fields;
  if(records.length!==1||!afterCutover(f['Received at'],since)||Date.parse(confirmation.received)<Date.parse(f['Received at'])||
     f['Parent email']?.toLowerCase()!==confirmation.contact||!campVersions.includes(f['Registration kind'])||
     f['Confirmation Gmail ID']||!['Processing','Expected'].includes(f.Status)||f.Family?.length!==1||f.Player?.length!==1)return;
  const original=readOriginalForm && f['Source Gmail ID'] ? await readOriginalForm(f['Source Gmail ID']) : null;
  const originalMatches=original?.form && original.type==='registration' && original.id===f['Source Gmail ID'] &&
    original.reference?.toUpperCase()===f.Reference?.toUpperCase() && original.contact===confirmation.contact &&
    original.version===f['Registration kind'] && Date.parse(original.received)<=Date.parse(confirmation.received);
  const attribution=Object.fromEntries(['Landing page path','Visit ID'].map(key=>
    [key,f[key] || (originalMatches ? original.attribution?.[key] : undefined)]));
  const consistent=originalMatches && Object.entries(attribution).every(([key,value])=>
    !value || !original.attribution?.[key] || original.attribution[key]===value);
  const visit={version:f['Registration kind'],attribution,originalSource:consistent?original.originalSource:undefined};
  if(f.Status==='Expected'&&f.Booking?.length===1){
    const bookings=await db.list('bookings',['Source booking ID','Booking reference','Player','Family','Booking status',...campVisitColumns],
      exact('Source booking ID','gmail-camp:'+f.Reference));
    const booking=bookings.find(b=>b.id===f.Booking[0] && b.fields['Source booking ID']==='gmail-camp:'+f.Reference &&
      b.fields['Booking reference']===f.Reference && ['Accepted','Completed'].includes(b.fields['Booking status']) &&
      one(b.fields.Player,f.Player[0]) && one(b.fields.Family,f.Family[0]));
    if(booking) await preserveCampVisit(db,booking,campVisitFields(visit));
    await db.save('registrations',{Status:'Confirmed','Confirmation Gmail ID':confirmation.id,
      'Processing notes':'Owner confirmation recorded from Gmail. Payment is recorded separately.'},{id:row.id});
    return;
  }
  const keys=(f['Camp session keys']||'').split('; ').filter(Boolean);
  const dates=[...new Set(keys.map(key=>key.split(':')[1]).filter(Boolean))];
  const slots=new Set(keys.map(key=>key.split(':')[0].split('-').at(-1)));
  const event={id:f['Source Gmail ID'],reference:f.Reference,received:f['Received at'],...visit,
    age:String(f.Age),campId:keys.length===1&&keys[0]==='SS-20261120-KITS-PROD'?'pro-d-2026-11-20':undefined,
    dates:f['Registration kind']==='SS-DAY-CAMP-V1'?'2026-11-20':dates.join(', '),campKeys:keys.join('; '),
    campWeek:keys[0]?.split('-')[1],campSlot:slots.size===2?'both':[...slots][0]};
  const players=await db.list('players',['Player','Player status','Family'],'RECORD_ID()='+quote(f.Player[0]));
  const player=players.find(({id,fields:p})=>id===f.Player[0]&&one(p.Family,f.Family[0])&&p['Player status']==='Active'&&normalize(p.Player)===normalize(f.Child));
  const result=await placeCampRegistration(db,{event,registration:row,family:{id:f.Family[0]},player,now,confirmationId:confirmation.id});
  if(!result.placed)await db.save('registrations',{'Processing notes':result.message},{id:row.id});
}

function matchesInteracGuardian(payer, guardian) {
  const name=normalize(guardian);
  if(!name)return false;
  const parts=String(payer||'').split(',');
  if(parts.length===1)return name===normalize(payer);
  if(parts.length!==2)return false;
  const surname=normalize(parts[0]), given=normalize(parts[1]);
  if(!surname||!given)return false;
  // Banks may put the surname first and include middle names omitted by the guardian.
  return name===given+' '+surname || name===given.split(' ')[0]+' '+surname;
}
const unmatchedPayer='Deposit confirmed by owner label. Match payer and transfer memo to one family.';
const unresolvedMatch='Deposit confirmed by owner label. The existing family or booking match still needs review.';
async function payment(db,e,intake,existingIntake) {
  const review = (reason,family) => intake('Payment claim','Needs clarification',reason,{'Candidate amount CAD':e.amount,...(family?{Family:[family.id]}:{})});
  const missingProof='Deposited label present. Verify notification source, transfer reference and CAD amount.';
  if(!e.verified)return review(missingProof);
  const ref=e.ref.toUpperCase(),source='INTERAC-'+ref, amount=cents(e.amount);
  const holds=existingIntake?.fields;
  const receipts=await db.list('payments',['Family','Family reference','Amount CAD','Payment reference','Direction','Method','Verification','Source payment ID','Evidence reference','Allocation requested CAD','Verified signed CAD','Payment context','Payment Allocations','Credit owner']);
  const identified=receipts.filter(({fields:f})=>noticeMatches(f,e));
  if(identified.length>1 || identified.some(p=>cents(p.fields['Amount CAD'])!==amount||p.fields.Direction&&p.fields.Direction!=='Incoming'))return review('Conflicting receipt evidence. Review the existing payment records.');
  let receipt=identified[0];
  const closed=holds?.Kind==='Payment claim' && holds.Review==='Matched';
  const sourceId=String(receipt?.fields['Source payment ID']||'').trim().toUpperCase();
  if(sourceId.startsWith('INTERAC-') && sourceId!==source){
    return review('The stored Interac reference conflicts with this notice. Check the original receipt.');
  }
  if(receipt?.fields.Method && receipt.fields.Method!=='E-transfer'){
    return review('The recorded payment method conflicts with this Interac notice. Check the original receipt.');
  }
  if(receipt?.fields.Verification==='Verified' && !receipt.fields.Method){
    if(receipt.fields.Direction!=='Incoming' || receipt.fields.Family?.length!==1 ||
       (holds?.Family?.length && !one(holds.Family,receipt.fields.Family[0]))){
      return review('Verify the receipt direction and family before assigning the Interac payment method.');
    }
    // The receipt is unique by provider reference or Gmail ID and matches the amount.
    await db.save('payments',{Method:'E-transfer'},{id:receipt.id});
  }
  if(closed)return;
  if(receipt && receipt.fields.Verification==='Verified' && !(receipt.fields['Payment context']||'').startsWith('Cloud Gmail intake.')){
    if(db.nativeCampPlacement&&!receipt.fields['Payment Allocations']?.length)return review('Existing verified receipt. Review its booking allocation.');
    return intake('Payment claim','Matched','Deposited label reconciled with the existing verified receipt. Existing allocations retained.');
  }
  const fams=await db.list('families',['Family','Guardian name','Players']);
  const players=await db.list('players',['Player','Family']);
  const namedChildren=players.filter(p=>words(e.memo,p.fields.Player));
  let candidates=fams.filter(f=>matchesInteracGuardian(e.payer,f.fields['Guardian name']));
  const native=db.nativeCampPlacement===true;
  let middleNameOnly=false;
  if(native&&!candidates.length&&normalize(e.payer).split(' ').length>=3){
    const tokens=normalize(e.payer).split(' ');
    // Allow a bank middle name to identify candidates, never a first name alone.
    const possible=fams.filter(f=>normalize(f.fields['Guardian name'])===tokens[0]+' '+tokens.at(-1));
    if(possible.length===1){candidates=possible;middleNameOnly=true;}
  }
  const target=native&&!receipt?.fields['Payment Allocations']?.length?await memoTarget(db,e,players,candidates):null;
  if(middleNameOnly&&!target&&!receipt)return review('Deposit verified. Confirm the payer and booking before allocating.');
  if(target?.review)return review('Deposit verified. Check the memo, agreed rate and exact booking before allocation.');
  if(target)candidates=fams.filter(f=>f.id===target.familyId);
  else if(native&&receipt?.fields.Verification==='Verified'&&receipt.fields.Family?.length===1)
    candidates=fams.filter(f=>one(receipt.fields.Family,f.id));
  if(namedChildren.length)candidates=candidates.filter(f=>namedChildren.some(p=>p.fields.Family?.length===1&&p.fields.Family[0]===f.id));
  if(receipt?.fields.Family?.length===1)candidates=candidates.filter(f=>f.id===receipt.fields.Family[0]);
  const priorActions=String(holds?.['Next action']||'').split('\n');
  const automaticHold=priorActions.every(line=>line===unmatchedPayer||line===unresolvedMatch||native&&(line===missingProof||line.startsWith('Deposit verified. ')));
  if(native&&holds?.Review==='Needs clarification'&&!holds.Family?.length&&!automaticHold)return review(unresolvedMatch);
  if(holds?.Review==='Needs clarification' && !holds.Family?.length && !namedChildren.length && !automaticHold)return review(unresolvedMatch);
  if(candidates.length!==1 || (holds?.Family?.length&&!one(holds.Family,candidates[0].id)))return review(unmatchedPayer);
  const family=candidates[0];
  if(!receipt && receipts.some(p=>p.fields.Family?.includes(family.id)&&cents(p.fields['Amount CAD'])===amount&&!/^INTERAC-/i.test(p.fields['Source payment ID']||'')))return review('Possible earlier receipt of the same amount. Reconcile it before adding another payment.',family);
  if(native&&!receipt&&!target){
    const open=(await db.list('bookings',['Booking status','Family','Charge review','Charge CAD','Verified applied CAD']))
     .filter(({fields:b})=>one(b.Family,family.id)&&b['Booking status']==='Accepted'&&b['Charge review']==='Agreed'&&b['Charge CAD']>b['Verified applied CAD']);
    if(!open.length)return review('Deposit verified. No accepted, unpaid booking for this family. Confirm the dates before allocating.',family);
  }
  if(receipt && receipt.fields.Verification!=='Verified'){
    if(receipt.fields.Family?.length!==1||receipt.fields.Family[0]!==family.id||receipt.fields['Payment Allocations']?.length)return review('Existing receipt needs family and allocation review before verification.',family);
    receipt=await db.save('payments',{Verification:'Verified',Method:'E-transfer','Verified by':depositedBy,
      'Evidence reference':[receipt.fields['Evidence reference'],'Gmail '+e.id+'; Interac '+e.ref].filter(Boolean).join('\n')},{id:receipt.id});
  }
  const receivedDay=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(e.received));
  if(!receipt)receipt=await db.save('payments',{'Payment reference':source,'Source payment ID':source,'Amount CAD':e.amount,Direction:'Incoming',Method:'E-transfer',Verification:'Verified',
    Family:[family.id],'Verified by':depositedBy,'Evidence reference':'Gmail '+e.id+'; Interac '+e.ref,...(native?{}:{'Payment date':receivedDay}),
    'Payment context':'Cloud Gmail intake. Sender: '+e.payer+'. Notice dated '+e.received.slice(0,10)+'. '+(e.memo||'')},{key:'Source payment ID'});
  const matched = () => intake('Payment claim','Matched','Verified receipt reconciled with its booking allocation.',{Family:[family.id],'Candidate amount CAD':e.amount});
  const existing=await db.list('allocations',['Payment','Booking','Applied CAD','Review status','Notes']);
  const posted=existing.filter(a=>a.fields.Payment?.includes(receipt.id));
  if(receipt.fields['Payment Allocations']?.length||posted.length){
    if(posted.length&&posted.every(a=>a.fields.Payment.length===1&&a.fields['Review status']==='Verified allocation')&&posted.reduce((total,a)=>total+(cents(a.fields['Applied CAD'])||0),0)===amount)return matched();
    const total=posted.reduce((sum,a)=>sum+(cents(a.fields['Applied CAD'])||0),0);
    const owner=receipt.fields['Credit owner'];
    if(total>0&&total<amount&&owner?.length===1&&posted.length===1&&posted[0].fields['Payment']?.length===1&&
       posted[0].fields['Review status']==='Verified allocation')return matched();
    return review('Verified receipt has existing allocations. Review the applied amounts before making changes.',family);
  }
  if(existing.some(a=>wasReturnedToReceipt(a.fields,receipt.id)))return review('This receipt is awaiting allocation in Coach Desk. Choose the session there.',family);
  const bookings=await db.list('bookings',['Booking reference','Family','Family reference','Payment Allocations','Player','Booking status','Charge review','Balance CAD','Booking type','Charge CAD','Verified applied CAD','Covered dates','Start date','Accepted date']);
  const registrations=await db.list('registrations',['Family','Reference','Booking']);
  const linked=new Set(registrations.filter(r=>r.fields.Family?.includes(family.id)&&words(e.memo,r.fields.Reference)).flatMap(r=>r.fields.Booking||[]));
  const own=bookings.filter(b=>b.fields.Family?.length===1&&b.fields.Family[0]===family.id);
  const explicit=own.filter(b=>linked.has(b.id)||words(e.memo,b.fields['Booking reference']));
  const outstanding=own.filter(b=>b.fields['Booking status']==='Accepted'&&(b.fields['Charge review']!=='Agreed'||cents(b.fields['Balance CAD'])===null||cents(b.fields['Balance CAD'])>0));
  const named=namedChildren.length===1&&one(namedChildren[0].fields.Family,family.id)?namedChildren[0].id:null;
  // A named, next-day drop-in can be prepaid before the attendance-based charge posts.
  const tomorrow=/\btomorrow\b/i.test(e.memo||'');
  const child=namedChildren.find(p=>p.id===named)?.fields.Player;
  const childMemo=normalize(e.memo), normalizedChild=normalize(child);
  const clearMemo=child && ['payment for ','this payment is for ','for ',''].some(prefix=>
    [' s drop off tomorrow',' s drop in tomorrow',' drop off tomorrow',' drop in tomorrow',' tomorrow'].some(end=>childMemo===prefix+normalizedChild+end));
  const nextDay=new Date(Date.parse(receivedDay+'T00:00:00Z')+86400000).toISOString().slice(0,10);
  const nextBookings=tomorrow&&clearMemo?own.filter(({fields:f})=>one(f.Player,named)&&f['Booking status']==='Accepted'&&f['Start date']===nextDay):[];
  const next=nextBookings.length===1?nextBookings[0]:null;
  const nf=next?.fields;
  const prepaid=!!nf&&nf['Booking type']==='Drop-in'&&nf['Charge review']==='Agreed'&&nf['Accepted date']&&nf['Accepted date']<=receivedDay&&
    (!nf['Covered dates']||nf['Covered dates']===nextDay)&&!nf['Payment Allocations']?.length&&cents(nf['Verified applied CAD'])===0&&cents(nf['Charge CAD'])===amount;
  const relevant=named?outstanding.filter(({fields})=>one(fields.Player,named)):outstanding;
  const only=relevant.length===1?relevant[0]:null;
  const uniqueExact=(!e.memo||named)&&only&&only.fields['Accepted date']&&only.fields['Accepted date']<=e.received.slice(0,10)&&cents(only.fields['Balance CAD'])>0&&cents(only.fields['Balance CAD'])<=amount;
  const b=target?own.find(row=>row.id===target.bookingId):tomorrow?(prepaid&&(!explicit.length||explicit.length===1&&explicit[0].id===next.id)?next:null):explicit.length===1?explicit[0]:!explicit.length&&uniqueExact?only:null;
  if(!b)return review('Verified family receipt. Select the booking or sibling split to apply the payment.',family);
  const balance=target?.remaining??cents(b.fields['Balance CAD']);
  if(native&&/\b(tip|gratuity|gift|donation)\b/i.test(e.memo||''))return review('Separate the gift from the verified training amount before allocating.',family);
  const appliedAmount=prepaid?amount:Math.min(amount,balance??0);
  if(appliedAmount<=0)return review('Review the booking balance before allocating this payment.',family);
  const excess=amount-appliedAmount;
  const creditOwner=excess?identifyCreditOwner({family,players,namedPlayer:named,bookingPlayer:b.fields.Player?.length===1?b.fields.Player[0]:null}):null;
  if(excess&&!creditOwner)return review('The payment exceeds the booking balance. Select the child who owns the credit.',family);
  if(creditOwner){
    const previous=receipt.fields['Credit owner']||[];
    if(previous.length&&!(previous.length===1&&previous[0]===creditOwner))return review('The credit owner conflicts with the existing payment.',family);
    if(!previous.length)await db.save('payments',{'Credit owner':[creditOwner]},{id:receipt.id});
  }
  const allocationId=source+'-'+b.id;
  const allocations=await db.list('allocations',['Payment','Booking','Amount CAD','Applied CAD','Allocation ID'],exact('Allocation ID',allocationId));
  if(allocations.length===1&&allocations[0].fields.Payment?.[0]===receipt.id&&allocations[0].fields.Booking?.[0]===b.id&&cents(allocations[0].fields['Applied CAD'])===amount)return matched();
  if(allocations.length||receipt.fields['Payment Allocations']?.length||b.fields['Booking status']!=='Accepted'||b.fields['Charge review']!=='Agreed'||(!prepaid&&balance<appliedAmount))return review('Verified receipt. Review the charge, balance and existing allocations.',family);
  // The Applied CAD formula compares the text references as well as using the linked records.
  const paymentFamily=receipt.fields['Family reference'];
  const bookingFamily=b.fields['Family reference'];
  if(receipt.fields.Family?.length!==1||receipt.fields.Family[0]!==family.id||
     (bookingFamily&&paymentFamily&&bookingFamily!==paymentFamily)||
     (!bookingFamily&&b.fields['Payment Allocations']?.length)){
    return review('Review the family references on the receipt and booking before applying this payment.',family);
  }
  const reference=bookingFamily||paymentFamily||family.fields.Family||family.id;
  if(!bookingFamily)await db.save('bookings',{'Family reference':reference},{id:b.id});
  if(!paymentFamily)await db.save('payments',{'Family reference':reference},{id:receipt.id});
  const allocation=await db.save('allocations',{'Allocation ID':allocationId,Payment:[receipt.id],Booking:[b.id],'Amount CAD':appliedAmount/100,'Review status':'Verified allocation'},{key:'Allocation ID'});
  const check=await db.list('allocations',['Applied CAD'],exact('Allocation ID',allocationId));
  if(check.length!==1||check[0].id!==allocation.id||cents(check[0].fields['Applied CAD'])!==appliedAmount)return review('Allocation saved. Check the Airtable applied amount before treating the booking as settled.',family);
  return matched();
}
