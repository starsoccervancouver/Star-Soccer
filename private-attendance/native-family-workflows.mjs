import {ownerCampChange} from './camp-corrections.mjs';
import {randomBytes,randomUUID} from 'node:crypto';
import {CoachError,deny} from './coach-store.mjs';
import {classifyMessage,normalize} from './gmail-message.mjs';
import {syncLedgerEvent} from './gmail-ledger.mjs';
import {verifyCampPlacement} from './camp-placement.mjs';
import {nativeRosterOverview} from './owner-overview.mjs';
import {addParentForUnlinkedPlayer,linkPlayerToExistingFamily,readPlayerFamilyLink,validatePlayerFamilyLink} from './unlinked-player-parent.mjs';
import {createDirectoryRecord} from './directory-create.mjs';
import {currentLedgerBooks,projectCurrentBooks,deriveRestoredBooking} from './native-ledger-books.mjs';
import {timelineIndex,activityForWrite} from './correspondence-timing.mjs';
import {nativeId,statusField} from './native-ledger.mjs';
import {nativeFamilyContacts} from './native-family-contact.mjs';
import {createNativeFamilyReader} from './native-family-reader.mjs';
import {createSessionRoster} from './coach-session-roster.mjs';
import {planPlayerFamilyFinances} from './player-family-finances.mjs';
import {touchesPayment} from './player-family-transfer.mjs';
import {validateAttendanceCommand} from './coach-attendance.mjs';
import {prepareAttendedVisit} from './attendance-billing.mjs';
import {applyPassVisit,checkAutomaticPassVisit,previewPassVisits} from './flexible-pass.mjs';
import {createBookingPayments} from './booking-payments.mjs';
import {readPaymentBooks} from './session-books.mjs';
import {runStudioLedger} from './studio-ledger.mjs';
import {MirrorError,mirrorNotes,parseMirrorNotes,validateMirrorEvent} from './airtable-adapter.mjs';

const tables={families:'Families',players:'Players',registrations:'Website Registrations',intake:'Email Intake',
 sessions:'Dated Attendance (internal)',programs:'Session Dates',attendance:'Attendance',bookings:'Bookings',
 enrollments:'Recurring Enrollments',payments:'Payments',allocations:'Payment Allocations',
 draftLog:'Email Draft Log',templates:'Email Templates',suppression:'Newsletter Suppression','RSVP Reminders':'RSVP Reminders',
 staff:'Staff',expenses:'Business Expenses',attribution:'Registration Attribution'};
const additional=[tables.registrations,tables.intake,tables.programs,tables.enrollments,tables.draftLog,tables.templates,tables.suppression,
 tables['RSVP Reminders'],tables.staff,tables.expenses,tables.attribution];
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const emailFields=new Set(['Email','Secondary guardian email','Parent email']);
const equal=(field,a,b)=>emailFields.has(field)&&typeof a==='string'&&typeof b==='string'?a.toLowerCase()===b.toLowerCase():a===b;
const calculated=new Set(['formula','rollup','count','multipleLookupValues','autoNumber','createdTime','lastModifiedTime']);

async function reviewFamilyMatch(db,event,families){
 if(families.length>1)return true;
 const players=await db.list('players',['Player','Family','Player status']);
 const matching=players.filter(p=>normalize(p.fields.Player)===normalize(event.child));
 if(!matching.length)return false;
 return matching.length!==1||matching[0].fields['Player status']==='Inactive'||
  matching[0].fields.Family?.length!==1||matching[0].fields.Family[0]!==families[0]?.id;
}

// Support the bounded filters our directory, billing and mailbox workflows generate.
function matches(filter){
 if(!filter)return ()=>true;
 if(filter==='NOT({Family})')return row=>!row.fields.Family?.length;
 if(filter.startsWith('OR(NOT({Family}),')&&filter.endsWith(')')){
  const byId=matches('OR('+filter.slice('OR(NOT({Family}),'.length));
  return row=>!row.fields.Family?.length||byId(row);
 }
 const prefix=/^LEFT\(\{Allocation ID\},(\d+)\)='([\w-]+)'$/.exec(filter);
 if(prefix&&Number(prefix[1])===prefix[2].length)return row=>row.fields['Allocation ID']?.startsWith(prefix[2]);
 const accepted=/^AND\(\{Source\}='Accepted inquiry via Gmail',\{Gmail thread ID\}='([a-f0-9]{10,32})',LEFT\(\{Web client reference\},(\d+)\)='([\w-]+)'\)$/i.exec(filter);
 if(accepted&&Number(accepted[2])===accepted[3].length)return ({fields})=>fields.Source==='Accepted inquiry via Gmail'&&
  fields['Gmail thread ID']===accepted[1]&&fields['Web client reference']?.startsWith(accepted[3]);
 const gmail=/^FIND\('gmail ([a-z0-9]+);',LOWER\(\{Evidence reference\}\)\)>0$/.exec(filter);
 if(gmail)return row=>String(row.fields['Evidence reference']||'').toLowerCase().includes('gmail '+gmail[1]+';');
 const payment=/^FIND\('([A-Z0-9]+)',UPPER\(\{Source payment ID\}&' '&\{Payment reference\}&' '&\{Evidence reference\}\)\)>0$/.exec(filter);
 if(payment)return row=>['Source payment ID','Payment reference','Evidence reference'].map(key=>row.fields[key]||'').join(' ').toUpperCase().includes(payment[1]);
 const notes=/^OR\(\{Message ID\}='([a-f0-9]{10,32})',\{Gmail thread ID\}='([a-f0-9]{10,32})',FIND\(' \| \1 \| ',\{Parent email notes\}\)>0\)$/i.exec(filter);
 if(notes)return row=>row.fields['Message ID']===notes[1]||row.fields['Gmail thread ID']===notes[2]||
  String(row.fields['Parent email notes']||'').includes(' | '+notes[1]+' | ');
 const or=filter.startsWith('OR(')&&filter.endsWith(')');
 const source=or?filter.slice(3,-1):filter,terms=[];
 const token=/(?:\{([^}]+)\}|(RECORD_ID\(\)))='((?:[^'\\]|\\['\\])*)'/y;
 let offset=0;
 do{
  token.lastIndex=offset;
  const term=token.exec(source);
  if(!term)throw Error('Unsupported directory filter');
  const [,field,,quoted]=term,value=quoted.replace(/\\(['\\])/g,'$1');
  terms.push(row=>field?equal(field,row.fields[field],value):row.id===value);
  offset=token.lastIndex;
  if(offset===source.length)break;
  if(!or||source[offset++]!==','||offset===source.length)throw Error('Unsupported directory filter');
 }while(offset<source.length);
 return row=>terms.some(term=>term(row));
}

export function nativeFamilyWorkflows(db,today,{placementSince,readPublished,clock=()=>Date.now(),readDeposit,preferenceFields,baseId,verifiedContacts={}}={}){
 const source=db.get('SELECT base,schema_json FROM ol_import');
 const schema=JSON.parse(source.schema_json),byName=new Map(schema.map(t=>[t.name,t])),byId=new Map(schema.map(t=>[t.id,t]));
 const revision=()=>db.get('SELECT coalesce(max(rowid),0) AS n FROM ol_event').n;
 const createdTimes=()=>new Map(db.all('SELECT source_id,created FROM ol_record').map(r=>[r.source_id,r.created]));
 function listRows(records,created,name,fields,filter){
  const rows=records.get(tables[name]);
  if(!rows)throw Error('Unsupported directory table');
  return [...rows].map(([id,fields])=>({id,fields})).filter(matches(filter))
   .map(row=>({id:row.id,createdTime:created.get(row.id),fields:Object.fromEntries(fields.filter(key=>Object.hasOwn(row.fields,key)).map(key=>[key,structuredClone(row.fields[key])]))}));
 }
 let snapshot;
 function getCurrentProjection(){
  const version=revision(),day=today();
  if(snapshot?.version!==version||snapshot?.day!==day){
   const activity=timelineIndex();
   const {records,nativeIds}=currentLedgerBooks(db,schema,day,statusField,additional,activity);
   snapshot={version,day,records,nativeIds,activity,created:createdTimes()};
  }
  return snapshot;
 }
 function listCurrent(name,fields,filter){
  const snapshot=getCurrentProjection();
  // The mailbox report and Books use different readers. Carry owner split evidence to both.
  const requested=name==='payments'&&['Family','Verification','Direction','Amount CAD'].every(k=>fields.includes(k))?[...fields,'campSplit']:fields;
  return listRows(snapshot.records,snapshot.created,name,requested,filter);
 }
 function checkSource(){
  if(!source.base||baseId!==undefined&&baseId!==source.base||db.get('SELECT base FROM ol_import')?.base!==source.base)
   deny('LEDGER_SOURCE_MISMATCH',409);
 }
 // Both the workspace roster route and the mailbox read this committed club projection.
 const campReader={
  baseId:source.base,nativeCampPlacement:true,
  projectionVersion:()=>revision()+':'+today(),
  readCampRoster(){
   checkSource();
   return nativeRosterOverview(getCurrentProjection().records,schema,source.base,verifiedContacts,new Date(clock()).toISOString());
  }
 };
 async function capture(actor,operation,work,mailEvent){
  const expected=revision();
  const {records,nativeIds}=currentLedgerBooks(db,schema,today(),statusField,additional);
  const changed=new Map(),commands=[];
  const created=createdTimes();
  let changedSinceRead=false;
  function mark(kind,id,row){
   const native=nativeIds.get(kind).get(id);
   if(!changed.has(native))changed.set(native,{kind,id,native,before:structuredClone(row)});
  }
  function save(name,input,{id,key,activity}={}){
   const kind=tables[name],definition=byName.get(kind),rows=records.get(kind);
   if(!rows||!definition)throw Error('Unsupported directory table');
   const fields=Object.fromEntries(Object.entries(input).filter(([,v])=>v!==undefined&&v!==null&&v!==''));
   if(!id){
    if(!key||!Object.hasOwn(fields,key))throw Error('Missing upsert key');
    const found=[...rows].filter(([,row])=>equal(key,row[key],fields[key]));
    if(found.length>1)deny('DIRECTORY_CREATE_CONFLICT',409);
    id=found[0]?.[0];
   }else if(!rows.has(id))throw Error('Unknown native record');
   if(!id){
    id='rec'+randomBytes(7).toString('hex');
    created.set(id,new Date(clock()).toISOString());
    nativeIds.get(kind).set(id,nativeId(source.base,definition.id,id));
    mark(kind,id,undefined);
    rows.set(id,{});
   }
   const row=rows.get(id);
   for(const [name,value] of Object.entries(fields)){
    const field=definition.fields.find(f=>f.name===name);
    if(!field)throw Error('Unknown directory field '+name);
    if(same(row[name],value))continue;
    changedSinceRead=true;
    mark(kind,id,row);
    if(field.type==='multipleRecordLinks'){
     const peer=byId.get(field.config.linkedTableId),peerRows=records.get(peer?.name);
     const reverse=peer?.fields.find(f=>f.id===field.config.inverseLinkFieldId);
     if(!reverse||!Array.isArray(value)||new Set(value).size!==value.length)throw Error('Invalid directory links');
     for(const target of new Set([...(row[name]||[]),...value])){
      const record=peerRows?.get(target);
      if(!record)throw Error('Missing linked directory record');
      mark(peer.name,target,record);
      const others=(record[reverse.name]||[]).filter(v=>v!==id);
      record[reverse.name]=value.includes(target)?[...others,id]:others;
     }
    }
    row[name]=structuredClone(value);
   }
   if(operation==='camp-restore'&&name==='bookings')deriveRestoredBooking(row);
   const change=changed.get(nativeIds.get(kind).get(id));
   if(activity && change && ['draftLog','registrations','intake'].includes(name))change.activity=activity;
   return {id,createdTime:created.get(id),fields:structuredClone(row)};
  }
  const adapter={
   ...(operation==='camp-shared'?{authorizeCampSplit(id,parts){
    records.get('Payments').get(id).campSplit=parts;
   }}:{}),
   recordId:(name,id)=>nativeIds.get(tables[name])?.get(id),
   list(name,fields,filter){
    if(changedSinceRead){
     projectCurrentBooks(records,today());
     changedSinceRead=false;
    }
    return listRows(records,created,name,fields,filter);
   },
   save,
   saveMany:(name,rows,options)=>rows.map(row=>save(name,row,options)),
   updateExisting:(name,ids,fields)=>ids.map(id=>save(name,fields,{id}))
  };
  const commandStore={get:db.get.bind(db),all:db.all.bind(db),run(sql,...args){
   if(!sql.startsWith('CREATE TABLE'))commands.push([sql,...args]);
  }};
  const result=await work(adapter,commandStore);
  db.transaction(()=>{
   if(mailEvent)checkSource();
   if(revision()!==expected)deny('LEDGER_CONFLICT',409);
   const time=new Date(clock()).toISOString();
   for(const {kind,id,native,before} of changed.values()){
    if(before)continue;
    const row=records.get(kind).get(id),definition=byName.get(kind),primary=definition.fields.find(f=>f.id===definition.primaryFieldId);
    const day=String(row['Payment date']||row['Received at']||row['Received date']||row['Start date']||row['Session date']||'').slice(0,10);
    db.run('INSERT INTO ol_record VALUES(?,?,?,?,?,?,?,?)',native,kind,id,time,String(row[primary.name]||id),row[statusField[kind]]||'',day,'{}');
   }
   for(const {kind,id,native,before,activity} of changed.values()){
    const row=records.get(kind).get(id),patch={};
    for(const field of byName.get(kind).fields){
     if(calculated.has(field.type))continue;
     if(same(before?.[field.name],row[field.name]))continue;
     if(field.type==='multipleRecordLinks'){
      const peer=byId.get(field.config.linkedTableId);
      db.run('DELETE FROM ol_link WHERE origin=? AND field=?',native,field.name);
      for(const target of row[field.name]||[])db.run('INSERT INTO ol_link VALUES(?,?,?)',native,field.name,nativeIds.get(peer.name).get(target));
     }else patch[field.name]=row[field.name];
    }
    if(!Object.keys(patch).length&&before&&same(before,row))continue;
    const status=statusField[kind];
    if(status&&Object.hasOwn(patch,status))db.run('UPDATE ol_record SET status=? WHERE id=?',patch[status],native);
    if(kind==='Payments'&&patch['Payment date'])db.run('UPDATE ol_record SET day=? WHERE id=?',patch['Payment date'],native);
    const timing=activityForWrite({kind,patch,before,activity,mailEvent,time});
    db.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)','directory:'+randomUUID(),actor,'directory-record-updated',time,native,JSON.stringify({operation,fields:patch,activity:timing}));
   }
   for(const [sql,...args] of commands)db.run(sql,...args);
   if(commands.length&&!changed.size&&operation!=='family-transfer')db.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)','directory:'+randomUUID(),actor,'ledger-command',time,null,JSON.stringify({operation}));
  });
  return result;
 }
 function staff(actor){
  if(actor?.role!=='owner'&&!(actor?.role==='admin'&&actor.familyAccess===true))deny('ACCESS_DENIED',403);
  return actor.email;
 }
 const roster=(adapter,store)=>createSessionRoster({db:adapter,store,today,sessionRateField:'Session rate CAD'});
 const payments=(adapter,store)=>createBookingPayments({store,db:adapter,today,
  books:input=>readPaymentBooks(adapter.list,new Date(today()+'T12:00:00Z'),'America/Vancouver',input)});
 async function scanEvent(actor,operation,event,options){
  checkSource();
  const verified=event.type==='registration'&&event.form&&event.sender==='noreply@formspree.io';
  const result=await capture(actor,operation,adapter=>syncLedgerEvent({...adapter,nativeCampPlacement:true},event,
   {...options,...(verified?{reviewFamilyMatch}:{})}),event);
  if(!result?.placed||!verified)return result;
  // capture has committed every inverse link and event. A failed read must
  // remain retryable even when the transaction itself succeeded.
  let checked,transient=false;
  try{
   checked=await verifyCampPlacement({...campReader,list:listCurrent},{event,...result});
  }catch{
   transient=true;
   checked={placed:false,message:'Coach Desk could not read the saved camp roster. Retry this registration.'};
  }
  if(!checked.placed){
   await capture(actor,'camp-readback',adapter=>adapter.save('intake',{
    Review:'Needs clarification','Next action':checked.message
   },{id:result.intakeId}));
   return {status:'review',...(transient?{retryable:true}:{})};
  }
  await options.onCampPlaced?.();
  if(options.confirmedDraftFlow)await options.queueConfirmation?.();
  return {status:result.status};
 }
 function registrationEvent(event){
  if(event?.type!=='registration'||event.sender!=='noreply@formspree.io'||!event.form)deny('UNVERIFIED_REGISTRATION',400);
  return scanEvent('service:formspree','registration-capture',event,{
   campPlacementSince:placementSince,confirmedDraftFlow:!!placementSince,readPublished,now:new Date(clock())});
 }
 async function attendance(adapter,store,actor,input){
  const cmd=validateAttendanceCommand(input);
  const [a]=await adapter.list('attendance',['Player','Session','Attendance status','Coverage state','Session date'],"RECORD_ID()='"+cmd.attendanceId+"'");
  const [s]=await adapter.list('sessions',['Date','Session status','Weekly program'],"RECORD_ID()='"+cmd.sessionId+"'");
  const exactly=(list,id)=>list?.length===1&&list[0]===id;
  if(!a||!s||!exactly(a.fields.Player,cmd.playerId)||!exactly(a.fields.Session,cmd.sessionId)||
    a.fields['Coverage state']!=='Active'||a.fields['Session date']!==s.fields.Date)deny('ATTENDANCE_IDENTITY_CHANGED',409);
  if(s.fields['Session status']==='Cancelled'||cmd.status!=='Not marked'&&s.fields.Date>today())deny('SESSION_NOT_STARTED',409);
  const key='native-attendance:'+cmd.commandId,payload=JSON.stringify(cmd),current=a.fields['Attendance status']||'Not marked';
  const prior=db.get('SELECT actor,payload FROM ol_event WHERE key=?',key);
  if(prior){
   if(prior.actor!==actor||prior.payload!==payload)deny('COMMAND_CONFLICT',409);
   return {saved:true,duplicate:true,status:current,...(current!==cmd.status&&{superseded:true})};
  }
  if(current!==cmd.expectedStatus)throw Object.assign(new CoachError('ATTENDANCE_CHANGED',409),{currentStatus:current});
  if(cmd.status==='Present'){
   const seats=(await adapter.list('attendance',['Player','Session','Coverage state'])).filter(row=>exactly(row.fields.Session,s.id)&&row.fields['Coverage state']==='Active');
   const session={id:s.id,date:s.fields.Date,programId:s.fields['Weekly program']?.[0],players:seats.map(row=>({playerId:row.fields.Player?.[0]}))};
   await prepareAttendedVisit(adapter,cmd,session,{holdWeeklyCharge:true,checkPassVisit:(db,args)=>checkAutomaticPassVisit(db,args,{now:new Date(clock())})});
  }
  await adapter.save('attendance',{'Attendance status':cmd.status},{id:a.id});
  const record=db.get("SELECT id FROM ol_record WHERE kind='Attendance' AND source_id=?",a.id).id;
  store.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)',key,actor,'attendance-correction',new Date(clock()).toISOString(),record,payload);
  return {saved:true,status:cmd.status};
 }
 async function transfer(adapter,raw){
  const move=validatePlayerFamilyLink(raw);
  if(!move.expectedFamilyId||!move.familyId)return linkPlayerToExistingFamily(adapter,move);
  const current=await readPlayerFamilyLink(adapter,move);
  const player=db.get("SELECT id FROM ol_record WHERE kind='Players' AND source_id=?",move.playerId);
  const receipt=db.get("SELECT payload FROM ol_event WHERE record=? AND action='family-transfer-completed' ORDER BY rowid DESC LIMIT 1",player.id);
  if(current===move.familyId){
   const prior=receipt&&JSON.parse(receipt.payload);
   const transferred=prior?.move.expectedFamilyId===move.expectedFamilyId&&prior.move.familyId===move.familyId?prior.transferred:{bookings:0,payments:0};
   return {playerId:move.playerId,familyId:move.familyId,changed:false,transferred};
  }
  if(current!==move.expectedFamilyId)deny('INCONSISTENT_FAMILY_LINK',409);
  const plan=await planPlayerFamilyFinances(adapter,move);
  if(db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='booking_payment_commands'")&&
     db.all('SELECT plan FROM booking_payment_commands WHERE done=0').some(row=>touchesPayment(JSON.parse(row.plan),move.playerId,plan))){
   plan.issues.push({kind:'payment',reference:'Pending payment',reason:'Finish saving the pending payment for this player before moving their records.'});
  }
  if(plan.issues.length){
   const error=new CoachError('FAMILY_TRANSFER_REVIEW',409);
   error.issues=plan.issues;
   throw error;
  }
  for(const table of ['bookings','payments','enrollments']){
   const fields={Family:[move.familyId],...(table==='enrollments'?{}:{'Family reference':plan.familyReference})};
   await adapter.updateExisting(table,plan[table],fields);
  }
  const verified=await planPlayerFamilyFinances(adapter,move,plan,true);
  if(verified.issues.length||verified.evidence!==plan.evidence)deny('FAMILY_TRANSFER_REVIEW',409);
  const result=await linkPlayerToExistingFamily(adapter,move,plan.familyReference);
  return {...result,transferred:{bookings:plan.bookings.length,payments:plan.payments.length}};
 }
 return {
  addParent:(actor,input)=>capture(staff(actor),'add-parent',db=>addParentForUnlinkedPlayer(db,input)),
  create:(actor,input)=>capture(staff(actor),'directory-create',db=>createDirectoryRecord(db,input)),
  attendance(actor,input){
   if(!['owner','admin','coach'].includes(actor?.role))deny('ACCESS_DENIED',403);
   return capture(actor.email,'attendance',(adapter,store)=>attendance(adapter,store,actor.email,input));
  },
  payment(actor,input){
   if(actor?.role!=='owner')deny('OWNER_ONLY',403);
   payments(null,db);
   return capture(actor.email,'payment',(adapter,store)=>payments(adapter,store).save(actor.email,input));
  },
  paymentOptions(actor,input){
   if(actor?.role!=='owner')deny('OWNER_ONLY',403);
   payments(null,db);
   return capture(actor.email,'payment-options',(adapter,store)=>payments(adapter,store).allocationOptions(input));
  },
  pendingPayments(){
   return payments(null,db).pending();
  },
  pass(actor,action,input){
   if(actor?.role!=='owner')deny('OWNER_ONLY',403);
   if(!['preview','apply'].includes(action))deny('INVALID_REQUEST',400);
   return capture(actor.email,'pass-'+action,db=>action==='preview'?
    previewPassVisits(db,input,{now:new Date(clock())}):applyPassVisit(db,input,{actor,now:new Date(clock())}));
  },
  outcome(actor,{decision,bookingId,attendanceId}){
   if(actor?.role!=='owner')deny('OWNER_ONLY',403);
   const id=decision==='Cancelled'?bookingId:attendanceId;
   if(!['Cancelled','Did not attend'].includes(decision)||typeof id!=='string'||!/^rec[A-Za-z0-9]{14}$/.test(id))deny('INVALID_REQUEST',400);
   return capture(actor.email,'books-outcome',db=>decision==='Cancelled'?
    db.save('bookings',{'Booking status':'Cancelled'},{id}):db.save('attendance',{'Attendance status':'Absent'},{id}));
  },
  studio(input){
   if(!['lookup','preview','enrich'].includes(input?.operation)||!/^[a-f0-9]{10,32}$/i.test(input?.messageId||''))deny('INVALID_REQUEST',400);
   return capture('service:studio','studio-'+input.operation,db=>runStudioLedger(db,input));
  },
  correspondence:{
   ...campReader,
   list:(table,fields,filter)=>capture('service:correspondence','mail-read',db=>db.list(table,fields,filter)),
   save(table,fields,options){
    if(!['draftLog','registrations','intake'].includes(table))deny('ACCESS_DENIED',403);
    return capture('service:correspondence','mail-update',db=>db.save(table,fields,options));
   }
  },
  mailboxEvent(event,options){
   if(!event)return;
   return scanEvent('service:mailbox','scanner-event',event,options);
  },
  projectRsvp(input){
   const event=validateMirrorEvent(input),identity=[event.attendanceId,event.playerId,event.sessionId];
   const [notes,status,updated]=['RSVP response notes','RSVP status','RSVP updated at'];
   if(identity.some(id=>!/^rec[A-Za-z0-9]{14}$/.test(id)))throw new MirrorError('invalid_live_record_identity');
   return capture('service:rsvp','rsvp-response',adapter=>{
    const [row]=adapter.list('attendance',['Player','Session',notes,status,updated],"RECORD_ID()='"+event.attendanceId+"'");
    const fields=row?.fields,one=(links,id)=>links?.length===1&&links[0]===id;
    if(!one(fields?.Player,event.playerId)||!one(fields?.Session,event.sessionId))throw new MirrorError('airtable_identity_mismatch');
    const {humanNotes,event:previous}=parseMirrorNotes(fields[notes]);
    const label=response=>response==='yes'?'Yes':'No';
    if(previous){
     if(['attendanceId','playerId','sessionId'].some(key=>previous[key]!==event[key]))throw new MirrorError('remote_metadata_identity_mismatch');
     if(fields[status]!==label(previous.response)||Date.parse(fields[updated])!==Date.parse(previous.timestamp))throw new MirrorError('remote_projection_mismatch');
     if(previous.version>event.version)return {status:'superseded',eventId:event.eventId,readbackVersion:previous.version};
     if(previous.version===event.version){
      if(Object.keys(event).some(key=>event[key]!==previous[key]))throw new MirrorError('remote_version_conflict');
      return {status:'delivered',eventId:event.eventId,readbackVersion:event.version,recovered:true};
     }
    }
    adapter.save('attendance',{[notes]:mirrorNotes(humanNotes,event),[status]:label(event.response),[updated]:event.timestamp},{id:event.attendanceId});
    return {status:'delivered',eventId:event.eventId,readbackVersion:event.version,recovered:false};
   });
  },
  projectPreference(event,targets){
   const ids=[...new Set(targets.filter(t=>t.playerId===event.player_id&&t.familyId===event.family_id).map(t=>t.enrollmentId))];
   if(!ids.length||ids.some(id=>!/^rec[A-Za-z0-9]{14}$/.test(id)))throw Error('PREFERENCE_TARGET_REQUIRES_REVIEW');
   const fields=byName.get(tables.enrollments)?.fields||[];
   const mapped=['player','family','preference','updatedAt'].map(key=>fields.find(f=>f.id===preferenceFields?.[key])?.name);
   if(mapped.some(f=>!f)||new Set(mapped).size!==4)throw Error('INVALID_PREFERENCE_MAPPING');
   const [player,family,preference,updated]=mapped;
   return capture('service:rsvp','rsvp-preference',adapter=>{
    for(const id of ids){
     const [row]=adapter.list('enrollments',mapped,"RECORD_ID()='"+id+"'");
     const one=(links,expected)=>links?.length===1&&links[0]===expected;
     if(!one(row?.fields[player],event.player_id)||!one(row?.fields[family],event.family_id))throw Error('PREFERENCE_IDENTITY_CONFLICT');
     if(row.fields[preference]!=='Opted out')adapter.save('enrollments',{[preference]:'Opted out',[updated]:event.occurred_at},{id});
    }
    return {delivered:true};
   });
  },
  campChange(actor,input){
   checkSource();
   return ownerCampChange({actor,input,db,projection:getCurrentProjection,capture,today,clock,readDeposit});
  },
  currentRecords:()=>getCurrentProjection().records,
  nativeHistory:getCurrentProjection,
  mailboxLedger:{
   ...campReader,
   list:async(name,fields,filter)=>listCurrent(name,fields,filter),
   // Internal read model for Reports. Reuse the existing correspondence
   // indexes within this club and revision. Never send the projection to clients.
   reportProjection:getCurrentProjection,
   save:(name,fields,options)=>capture('service:mailbox','mail-save',db=>db.save(name,fields,options)),
   saveMany:(name,rows,options)=>capture('service:mailbox','mail-save-many',db=>db.saveMany(name,rows,options)),
   updateExisting:(name,ids,fields)=>capture('service:mailbox','mail-update',db=>db.updateExisting(name,ids,fields))
  },
  transfer(actor,input){
   const email=staff(actor);
   return capture(email,'family-transfer',async(adapter,store)=>{
    const result=await transfer(adapter,input);
    if(result.changed&&result.transferred){
     const player=db.get("SELECT id FROM ol_record WHERE kind='Players' AND source_id=?",input.playerId);
     store.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)','directory:'+randomUUID(),email,'family-transfer-completed',
      new Date().toISOString(),player.id,JSON.stringify({move:validatePlayerFamilyLink(input),transferred:result.transferred}));
    }
    return result;
   });
  },
  roster(actor,operation,input){
   if(actor?.role!=='owner')deny('OWNER_ONLY',403);
   if(!['options','add','sync'].includes(operation))deny('INVALID_REQUEST',400);
   roster(null,db);
   return capture(actor.email,'roster-'+operation,(adapter,store)=>{
    const service=roster(adapter,store);
    if(operation==='add')return service.add(actor.email,input);
    if(operation==='options')return service.options(input.sessionId);
    return service.sync();
   });
  },
  registrationEvent,
  registration:(message,labels,ownerEmail)=>registrationEvent(classifyMessage(message,labels,ownerEmail))
 };
}

export function createNativeFamilyOperations(db,today,actorFor,options){
 const workflow=nativeFamilyWorkflows(db,today,options),contacts=nativeFamilyContacts(db);
 const familyLedger=createNativeFamilyReader(db,today);
 async function update(work){
  const result=await work();
  familyLedger.invalidateDirectory();
  return result;
 }
 return {
  familyLedger,
  directoryCreate:(email,input)=>update(()=>workflow.create(actorFor(email),input)),
  familyContact:(email,input)=>update(()=>contacts.update(actorFor(email),input)),
  familyPlayerLink:(email,input)=>update(()=>workflow.transfer(actorFor(email),input)),
  sessionRoster(op,{actor,input}){
   if(!['coach-roster-add','coach-roster-options'].includes(op))deny('INVALID_REQUEST',400);
   return update(()=>workflow.roster(actorFor(actor),op==='coach-roster-add'?'add':'options',input));
  },
  familyParentName:(email,input)=>update(async()=>{
   const actor=actorFor(email);
   if(!input.playerId)return contacts.addName(actor,input);
   const {id,name,changed}=await workflow.addParent(actor,input);
   return {family:{id,name},changed};
  }),
  registration:(message,labels,ownerEmail)=>update(()=>workflow.registration(message,labels,ownerEmail))
 };
}
