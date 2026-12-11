const test=require('node:test');
const assert=require('node:assert/strict');

test('mailbox queue migration preserves draft claims and leaves OAuth credentials out',async()=>{
 const {openStore}=await import('../private-attendance/sqlite-store.mjs');
 const {createSharedLedgerQueue,readMailboxQueue}=await import('../private-attendance/shared-ledger-queue.mjs');
 const db=openStore();
 try{
  const queue=createSharedLedgerQueue(db);
  const source=new Map([['refresh','simulated OAuth secret'],['scan',{cursor:'fixture'}],['filing:enabled',true],
   ['q:abc',true],['studio:reply:source:abc',{phase:'creating'}],['mail-drafts:lock:Confirmation:abc',{phase:'requested'}]]);
  for(let i=0;i<270;i++)source.set('retry:'+String(i).padStart(3,'0'),{attempts:1});
  const snapshot=await readMailboxQueue({
   async get(key){return source.get(key);},
   async list({prefix,startAfter,limit}){
    return new Map([...source].filter(([key])=>key.startsWith(prefix)&&(!startAfter||key>startAfter)).sort().slice(0,limit));
   }
  });
  assert.equal(snapshot.length,275);
  assert.equal(queue.restore(snapshot).entries,275);
  assert.equal(queue.restore(snapshot).entries,275);
  assert.equal(await queue.get('refresh'),undefined);
  assert.throws(()=>queue.restore([['refresh','wrong']]),/Invalid mailbox queue snapshot/);
  assert.throws(()=>queue.restore([['q:next',true],['scan',{cursor:'stale'}]]),/Mailbox queue changed/);
  assert.equal(await queue.get('q:next'),undefined);
  const enter=()=>queue.transaction(async tx=>{
   if(await tx.get('studio:reply:source:new'))return false;
   await tx.put('studio:reply:source:new',{phase:'creating'});return true;
  });
  assert.deepEqual((await Promise.all([enter(),enter()])).sort(),[false,true]);
 }finally{db.close();}
});
