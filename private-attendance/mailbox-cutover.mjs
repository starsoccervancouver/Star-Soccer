import {createHash} from 'node:crypto';
import {createSharedLedgerQueue,readMailboxQueue} from './shared-ledger-queue.mjs';
import {checkCheckpoint,restoreCheckpoint} from './ledger-checkpoint.mjs';

export const draftHistoryFields=['Email key','Status','Gmail draft ID','Sent Gmail ID','Gmail thread ID','Recipient','Source record'];
function canonical(value){
 if(Array.isArray(value))return value.map(canonical);
 if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
 return value;
}
const hash=value=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
export const mailboxQueueHash=entries=>hash([...entries].sort(([a],[b])=>a<b?-1:a>b?1:0));
export function compareDraftHistory(source,stage){
 const clean=rows=>new Map(rows.map(({id,fields})=>[id,hash(draftHistoryFields.map(name=>fields[name]??null))]));
 const a=clean(source),b=clean(stage);
 if(a.size!==source.length||b.size!==stage.length)throw Error('Duplicate draft record ID');
 const duplicateCount=field=>{
  const values=source.map(row=>row.fields[field]).filter(Boolean);
  return values.length-new Set(values).size;
 };
 return {live:source.length,imported:stage.length,missing:[...a.keys()].filter(id=>!b.has(id)).length,
  changed:[...a].filter(([id,value])=>b.has(id)&&b.get(id)!==value).length,extra:[...b.keys()].filter(id=>!a.has(id)).length,
  duplicateKeys:duplicateCount('Email key'),duplicateDraftIds:duplicateCount('Gmail draft ID'),duplicateSentIds:duplicateCount('Sent Gmail ID')};
}

export async function rehearseMailboxRestore(db,{copy,entries,queueHash,history}){
 if(queueHash!==mailboxQueueHash(entries))throw Error('Mailbox queue checksum mismatch');
 restoreCheckpoint(db,copy);
 const check=checkCheckpoint(db,copy.id);
 const queue=createSharedLedgerQueue(db);
 queue.restore(entries);
 queue.restore(entries);
 const stored=await readMailboxQueue(queue);
 if(stored.length!==entries.length||mailboxQueueHash(stored)!==queueHash)throw Error('Restored mailbox queue differs');
 const fields=JSON.parse(db.get('SELECT schema_json FROM ol_import').schema_json)
  .find(table=>table.name==='Email Draft Log')?.fields;
 if(!fields)throw Error('Ledger checkpoint has no draft history');
 const imported=db.all("SELECT source_id,evidence FROM ol_record WHERE kind='Email Draft Log'").map(row=>{
  const raw=JSON.parse(row.evidence);
  return {id:row.source_id,fields:Object.fromEntries(fields.filter(field=>draftHistoryFields.includes(field.name))
   .map(field=>[field.name,raw[field.id]?.name??raw[field.id]]))};
 });
 return {records:check.records,queuedRecords:stored.length,queueHash,history:compareDraftHistory(history,imported)};
}
