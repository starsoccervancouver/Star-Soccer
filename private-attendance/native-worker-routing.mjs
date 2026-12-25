import {buildBooksCsv,booksCsvRange} from './books-csv.mjs';
import {currentLedgerBooks} from './native-ledger-books.mjs';
import {CoachError} from './coach-store.mjs';
import {createNativeFamilyOperations,nativeFamilyWorkflows} from './native-family-workflows.mjs';
import {ledgerQuery,nativeId,statusField} from './native-ledger.mjs';
import {importedCoachingNotes} from './ledger-checkpoint.mjs';
import {searchAutomationHistory} from './automation-history.mjs';

export const usesNativeWriter=env=>env.LEDGER_DATA_PROVIDER==='native';

// The mailbox coordinator owns the SQL connection. The workspace authorizes
// the staff session before forwarding only the resolved actor and command.
export function createNativeWorkerRouting(db,today,options){
 const flows=nativeFamilyWorkflows(db,today,options);
 const family=createNativeFamilyOperations(db,today,actor=>actor,options);
 const {base,schema_json}=db.get('SELECT base,schema_json FROM ol_import');
 const schema=JSON.parse(schema_json);
 const sourceTables=new Set(schema.map(t=>t.id));
 const commands={
  'family-parent-name':({actor,input})=>family.familyParentName(actor,input),
  'family-player-link':({actor,input})=>family.familyPlayerLink(actor,input),
  'family-contact':({actor,input})=>family.familyContact(actor,input),
  'directory-create':({actor,input})=>family.directoryCreate(actor,input),
  'coach-roster-options':({actor,input})=>flows.roster(actor,'options',input),
  'coach-roster-add':({actor,input})=>flows.roster(actor,'add',input),
  'coach-roster-sync':()=>flows.roster({role:'owner',email:'service:roster'},'sync'),
  'attendance-save':({actor,input})=>flows.attendance(actor,input),
  'rsvp-project':({event})=>flows.projectRsvp(event),
  'rsvp-opt-out':({event,targets})=>flows.projectPreference(event,targets),
  'record-booking-payment':({actor,input})=>flows.payment(actor,input),
  'pending-booking-payments':()=>flows.pendingPayments(),
  'receipt-allocation-options':({actor,input})=>flows.paymentOptions(actor,input),
  'camp-change':({actor,input})=>flows.campChange(actor,input),
  'books-outcome':({actor,input})=>flows.outcome(actor,input),
  'pass-visit':({actor,action,input})=>flows.pass(actor,action,input),
  'family-transfer-active':()=>({active:false}),
  'ledger-query':({actor,input,baseId})=>{
   if(baseId!==base||options?.baseId&&options.baseId!==base)throw new CoachError('LEDGER_SOURCE_MISMATCH',403);
   return {...ledgerQuery(db,actor,input,today(),flows.currentRecords),live:true};
  },
  'books-csv':({actor,input})=>{
   if(actor?.role!=='owner')throw new CoachError('OWNER_ONLY',403);
   if(options?.baseId&&options.baseId!==base)throw new CoachError('LEDGER_SOURCE_MISMATCH',403);
   const range=booksCsvRange(input),day=today();
   return {csv:buildBooksCsv(currentLedgerBooks(db,schema,day,statusField).tables,day,range)};
  },
  'ledger-coaching-notes':()=>importedCoachingNotes(db),
  'ledger-roster':({baseId})=>{
   if(!baseId||baseId!==base)throw new CoachError('ROSTER_SOURCE_MISMATCH',409);
   return flows.mailboxLedger.readCampRoster();
  },
  'ledger-automation-history':async({query,actor,record,baseId})=>{
   if(actor?.role!=='owner')throw new CoachError('OWNER_ONLY',403);
   if((options?.baseId||baseId)&&(options?.baseId!==base||baseId!==base))throw new CoachError('HISTORY_SOURCE_MISMATCH',403);
   const decisions=record?.kind==='bookings'?undefined:await options?.readPaymentReviews?.();
   return searchAutomationHistory(flows.mailboxLedger,query,'Ledger',{projection:flows.nativeHistory(),record,decisions});
  },
  'ledger-rows':({table,fields,ids,filter})=>{
   if(!Array.isArray(fields)||fields.length>300||fields.some(f=>typeof f!=='string')||
      ids!=null&&(!Array.isArray(ids)||ids.length>100||ids.some(id=>!/^rec[A-Za-z0-9]{14}$/.test(id))))throw new CoachError('INVALID_REQUEST',400);
   if(ids?.length===0)return [];
   const terms=ids?.map(id=>"RECORD_ID()='"+id+"'");
   // Native Books and owner reports need proof for a cross-household allocation.
   const requested=table==='payments'&&['Family','Verification','Direction','Amount CAD'].every(k=>fields.includes(k))?[...fields,'campSplit']:fields;
   return flows.mailboxLedger.list(table,requested,terms?.length?(terms.length===1?terms[0]:'OR('+terms.join(',')+')'):filter);
  }
 };
 return {studio:flows.studio,ledger:flows.mailboxLedger,mailboxEvent:flows.mailboxEvent,
  link(url){
   const match=/^https:\/\/airtable\.com\/(app[A-Za-z0-9]{14})\/(tbl[A-Za-z0-9]{14})(?:\/(rec[A-Za-z0-9]{14}))?$/.exec(url);
   if(!match||match[1]!==base)return url;
   const [, ,table,record]=match;
   return 'https://starsoccer.ca/coachdesk#view=ledger'+(record&&sourceTables.has(table)?'&record='+nativeId(base,table,record):'');
  },
  handles:op=>Object.hasOwn(commands,op),
  async call(op,payload){
   if(!Object.hasOwn(commands,op))throw new CoachError('NOT_FOUND',404);
   return commands[op](payload);
  }
 };
}
