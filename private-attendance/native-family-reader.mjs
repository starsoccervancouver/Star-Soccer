import {createFamilyLedger} from './family-ledger.mjs';
import {currentLedgerBooks} from './native-ledger-books.mjs';
import {statusField} from './native-ledger.mjs';

const tables={families:'Families',players:'Players',bookings:'Bookings',payments:'Payments',
 allocations:'Payment Allocations',registrations:'Website Registrations',intake:'Email Intake'};

// Plug native rows into the existing profile and directory logic, preserving
// its public response shapes and its checks on reverse links and receipts.
export function createNativeFamilyReader(db,today){
 const schema=JSON.parse(db.get('SELECT schema_json FROM ol_import').schema_json);
 const project=()=>currentLedgerBooks(db,schema,today(),statusField,[tables.registrations,tables.intake]).records;
 function read(table,fields,ids,select=()=>true){
  const definitions=project().get(tables[table]);
  if(!definitions)throw Error('Unknown directory table');
  const rows=[];
  for(const id of ids??definitions.keys()){
   const current=definitions.get(id);
   if(!current||!select(current,id))continue;
   rows.push({id,fields:Object.fromEntries(fields.filter(name=>Object.hasOwn(current,name)).map(name=>[name,current[name]]))});
  }
  return rows;
 }
 return createFamilyLedger(read,{readDirectoryPlayers(fields,ids){
  const relevant=new Set(ids);
  return read('players',fields,null,(current,id)=>!current.Family?.length||relevant.has(id));
 }});
}
