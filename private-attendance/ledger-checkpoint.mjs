import {createHash} from 'node:crypto';
import {initializeLedger,ledgerQuery} from './native-ledger.mjs';

// These are the only tables that can travel through the private migration binding.
// Session cookies, staff auth, queued operations and connector credentials stay in place.
const layout=[
 ['ol_import','hash,base,checked,schema_json'],['ol_catalog','kind,source_id,expected'],
 ['ol_record','id,kind,source_id,created,label,status,day,evidence'],['ol_link','origin,field,target'],
 ['ol_money','record,field,cents'],['ol_finance','record,entry,cents'],['ol_issue','record,reason'],
 ['ol_event','key,actor,action,time,record,payload']
];
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const validCheckpoint=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
const noteFields=['Technical notes','Game intelligence notes','Physical & coordination notes','Confidence & teamwork notes','Next coaching priority','Session-specific observation'];
export function importedCoachingNotes(db){
 const schema=JSON.parse(db.get('SELECT schema_json FROM ol_import').schema_json).find(t=>t.name==='Player Coaching Notes');
 if(!schema)throw Error('Missing coaching notes table');
 const ids=new Map(schema.fields.map(f=>[f.name,f.id]));
 if(['Player profile',...noteFields].some(name=>!ids.has(name)))throw Error('Incomplete coaching notes schema');
 const notes=[];
 for(const row of db.all("SELECT source_id,evidence FROM ol_record WHERE kind='Player Coaching Notes' ORDER BY source_id")){
  const raw=JSON.parse(row.evidence),fields=Object.fromEntries(noteFields.map(name=>[name,raw[ids.get(name)]||'']));
  if(Object.values(fields).some(Boolean))notes.push({id:row.source_id,title:raw[ids.get('Player profile')],fields});
 }
 return notes;
}
export function exportCheckpoint(db,{liveDay}={}){
 const data=layout.map(([table,columns])=>{
  const fields=columns.split(',');
  // The native reader applies edits in insertion order. Sorting a live journal
  // by UUID can restore an older contact or draft over the last committed one.
  // Keep the canonical sort for migration checkpoints and their existing IDs.
  const order=liveDay&&table==='ol_event'?'rowid':columns;
  return db.all('SELECT '+columns+' FROM '+table+' ORDER BY '+order).map(row=>fields.map(f=>row[f]));
 });
 return {id:digest(data),data};
}
export function checkCheckpoint(db,id,{liveDay}={}){
 const copy=exportCheckpoint(db,{liveDay});
 if(copy.id!==id)throw Error('Checkpoint verification failed');
 const source=db.get('SELECT base,checked FROM ol_import');
 if(source?.base!=='appnaG94HQpEaRios'||db.get('SELECT COUNT(*) n FROM ol_import').n!==1)throw Error('Unexpected ledger');
 const tables=db.all('SELECT kind,expected,(SELECT COUNT(*) FROM ol_record r WHERE r.kind=c.kind) AS actual FROM ol_catalog c');
 if(!tables.length||!liveDay&&tables.some(t=>t.expected!==t.actual))throw Error('Incomplete ledger');
 if(liveDay&&(!/^\d{4}-\d{2}-\d{2}$/.test(liveDay)||db.get('PRAGMA foreign_key_check')))throw Error('Invalid live snapshot');
 const day=liveDay||new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver'}).format(new Date(source.checked));
 const books=ledgerQuery(db,{role:'owner'},{view:'books'},day);
 return {id,checked:source.checked,tables:tables.length,records:copy.data[2].length,links:copy.data[3].length,
  journal:copy.data[7].length,unpaid:books.owing.length,receipts:books.receipts.length,booksHash:digest(books)};
}
export function restoreCheckpoint(db,{id,data},{prepareWriter=false,liveDay}={}){
 if(!validCheckpoint(id)||!Array.isArray(data)||data.length!==layout.length||digest(data)!==id)throw Error('Invalid checkpoint');
 initializeLedger(db);
 if(prepareWriter)db.run('CREATE TABLE IF NOT EXISTS prepared_checkpoint (slot INTEGER PRIMARY KEY CHECK(slot=1), id TEXT NOT NULL)');
 return db.transaction(()=>{
  if(prepareWriter&&db.get('SELECT hash FROM ol_import')){
   const previous=db.get('SELECT id FROM prepared_checkpoint WHERE slot=1')?.id;
   if(!previous||exportCheckpoint(db).id!==previous)throw Error('Writable ledger contains changes');
   if(previous!==id)for(const [table] of [...layout].reverse())db.run('DELETE FROM '+table);
  }
  if(!db.get('SELECT hash FROM ol_import')){
   for(let i=0;i<layout.length;i++){
    const [table,columns]=layout[i],count=columns.split(',').length;
    const sql='INSERT INTO '+table+' ('+columns+') VALUES ('+Array(count).fill('?').join(',')+')';
    if(!Array.isArray(data[i]))throw Error('Invalid table');
    for(const row of data[i]){
     if(!Array.isArray(row)||row.length!==count)throw Error('Invalid row');
     db.run(sql,...row);
    }
   }
  }
  const verified=checkCheckpoint(db,id,{liveDay});
  if(prepareWriter)db.run('INSERT OR REPLACE INTO prepared_checkpoint(slot,id) VALUES(1,?)',id);
  return verified;
 });
}
