import {createSharedNativeLedger} from './shared-native-ledger.mjs';
import {draftHistoryFields,mailboxQueueHash} from './mailbox-cutover.mjs';
import {readMailboxQueue} from './shared-ledger-queue.mjs';

export const rehearsalName=(id,queueHash)=>'operations-ledger-mailbox-rehearsal-'+id+'-'+queueHash;

// Each worker exercises its normal ledger interface on the private writable
// rehearsal binding. The deliberately synthetic claim never reaches Gmail.
export async function checkSharedWorker(db,{role,probe,queueHash}){
 const source=db.get('SELECT checked FROM ol_import');
 if(!source)throw Error('Shared ledger is missing');
 const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver'}).format(new Date(source.checked));
 const shared=createSharedNativeLedger({db,today,actorFor:()=>{throw Error('Shared worker check cannot act as staff');}});
 const key='worker-rehearsal:'+probe;
 if(role==='coach'){
  const entries=await shared.coach.familyLedger.directory();
  const saved=await shared.queue.transaction(async tx=>{
   if(await tx.get(key))return false;
   await tx.put(key,{coach:true});return true;
  });
  if(!saved)throw Error('Shared Coach Desk check was already claimed');
  return {directoryEntries:entries.length};
 }
 if(role==='mailbox'){
  const evidence=await readMailboxQueue(shared.queue);
  if(mailboxQueueHash(evidence)!==queueHash)throw Error('Shared mailbox queue has changed');
  const history=await shared.records.list('draftLog',draftHistoryFields);
  await shared.queue.transaction(async tx=>{
   const prior=await tx.get(key);
   if(!prior?.coach||prior.mailbox)throw Error('Shared mailbox check is out of sequence');
   await tx.put(key,{...prior,mailbox:true});
  });
  return {queueEntries:evidence.length,draftRecords:history.length};
 }
 if(role!=='studio')throw Error('Unknown shared worker');
 const registrations=await shared.records.list('registrations',['Source Gmail ID']);
 const messageId=registrations.map(row=>row.fields['Source Gmail ID']).find(id=>/^[a-f0-9]{10,32}$/i.test(id||''));
 if(!messageId)throw Error('No Studio lookup evidence in the ledger');
 const request=new Request('https://shared-ledger.internal/workspace/api/studio-ledger',{
  method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer rehearsal-fixture-only'},
  body:JSON.stringify({operation:'lookup',messageId})
 });
 const result=await shared.studio(request,{STUDIO_LEDGER_AUDIENCE:'rehearsal',STUDIO_LEDGER_SUBJECT:'fixture'},
  async()=>({payload:{aud:'rehearsal',sub:'fixture',email_verified:true,email:'romeo@starsoccer.ca'}}));
 if(!result.ok||!['pending','matched','ambiguous'].includes((await result.json()).status))throw Error('Shared Studio lookup failed');
 await shared.queue.transaction(async tx=>{
  const prior=await tx.get(key);
  if(!prior?.coach||!prior.mailbox)throw Error('Shared Studio check is out of sequence');
  await tx.delete(key);
 });
 return {lookupChecked:true,sharedWritesConfirmed:true};
}
