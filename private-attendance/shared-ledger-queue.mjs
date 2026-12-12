// SQLite storage for queue entries, draft claims and recovery markers. All
// callers use the same database, including when the worker restarts.
export function createSharedLedgerQueue(db,{schedule}={}){
 db.run('CREATE TABLE IF NOT EXISTS ledger_queue(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
 db.run('CREATE TABLE IF NOT EXISTS ledger_queue_version(id INTEGER PRIMARY KEY,revision INTEGER NOT NULL)');
 db.run('INSERT OR IGNORE INTO ledger_queue_version VALUES(1,0)');
 const revision=()=>db.get('SELECT revision FROM ledger_queue_version WHERE id=1').revision;
 function apply(changes){
  for(const [key,value] of changes){
   if(value===undefined)db.run('DELETE FROM ledger_queue WHERE key=?',key);
   else db.run('INSERT INTO ledger_queue VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,JSON.stringify(value));
  }
  if(changes.size)db.run('UPDATE ledger_queue_version SET revision=revision+1 WHERE id=1');
 }
 function batch(keys){return Array.isArray(keys)?keys:[keys];}
 return {
  restore(entries){
   if(!Array.isArray(entries)||entries.some(row=>!Array.isArray(row)||row.length!==2||!canMove(row[0])||row[1]===undefined)||
     new Set(entries.map(row=>row[0])).size!==entries.length)throw Error('Invalid mailbox queue snapshot');
   db.transaction(()=>{
    const changes=new Map();
    for(const [key,value] of entries){
     const prior=db.get('SELECT value FROM ledger_queue WHERE key=?',key);
     if(prior&&prior.value!==JSON.stringify(value))throw Error('Mailbox queue changed');
     if(!prior)changes.set(key,value);
    }
    apply(changes);
   });
   return {entries:entries.length};
  },
  async get(key){const row=db.get('SELECT value FROM ledger_queue WHERE key=?',key);return row?JSON.parse(row.value):undefined;},
  async put(key,value){db.transaction(()=>apply(new Map([[key,value]])));},
  async delete(keys){db.transaction(()=>apply(new Map(batch(keys).map(key=>[key,undefined]))));},
  async getAlarm(){return this.get('ledger-queue:alarm');},
  async setAlarm(at){
   await this.put('ledger-queue:alarm',at);
   await schedule?.(at);
  },
  async list({prefix='',startAfter='',limit=1000}={}){
   const rows=db.all('SELECT key,value FROM ledger_queue WHERE substr(key,1,?)=? AND key>? ORDER BY key LIMIT ?',prefix.length,prefix,startAfter,limit);
   return new Map(rows.map(row=>[row.key,JSON.parse(row.value)]));
  },
  async transaction(work){
   // No mailbox calls run inside this callback. It only claims or updates
   // state. Retry if another request committed while the callback yielded.
   for(let attempt=0;attempt<8;attempt++){
    const expected=revision(),changes=new Map();
    const result=await work({
     get:async key=>changes.has(key)?structuredClone(changes.get(key)):await this.get(key),
     put:async(key,value)=>{changes.set(key,structuredClone(value));},
     delete:async keys=>{for(const key of batch(keys))changes.set(key,undefined);}
    });
    const committed=db.transaction(()=>{
     if(revision()!==expected)return false;
     apply(changes);return true;
    });
    if(committed)return result;
   }
   throw Error('LEDGER_QUEUE_BUSY');
  }
 };
}
const queueKeys=new Set(['scan','filing:enabled']);
const queuePrefixes=['q:','retry:','mail-drafts:','confirmation:','studio:','filing:receipt:'];
const canMove=key=>typeof key==='string'&&(queueKeys.has(key)||queuePrefixes.some(prefix=>key.startsWith(prefix)));

// Snapshot the existing mailbox queue after its writers have drained. The
// OAuth connection stays with the mailbox and never travels with this data.
export async function readMailboxQueue(storage){
 const entries=[];
 for(const key of queueKeys){
  const value=await storage.get(key);
  if(value!==undefined)entries.push([key,value]);
 }
 for(const prefix of queuePrefixes){
  let startAfter;
  for(;;){
   const page=await storage.list({prefix,limit:256,...(startAfter&&{startAfter})});
   if(!page.size)break;
   entries.push(...page);
   const last=[...page.keys()].at(-1);
   if(last===startAfter)throw Error('Mailbox queue page did not advance');
   if(page.size<256)break;
   startAfter=last;
  }
 }
 return entries;
}
