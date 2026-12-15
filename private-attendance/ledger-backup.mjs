import {Buffer} from 'node:buffer';
import {createHash,randomBytes} from 'node:crypto';
import {checkCheckpoint,exportCheckpoint,restoreCheckpoint} from './ledger-checkpoint.mjs';
import {mailboxQueueHash} from './mailbox-cutover.mjs';
import {createSharedLedgerQueue,readMailboxQueue} from './shared-ledger-queue.mjs';

export const nativeBackupCron='45 11 * * *';
export const nativeBackupRoute='/native-backup';
const prefix='coach-desk/native-ledger/v1/';
const header=Buffer.from('STARSOCCER-LEDGER-01');
const limit=16*1024*1024;
const backupError=()=>Error('NATIVE_LEDGER_BACKUP_FAILED');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const dayFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',year:'numeric',month:'2-digit',day:'2-digit'});

async function keyFor(secret){
 if(typeof secret!=='string'||!/^[-_A-Za-z0-9]{43}$/.test(secret))throw backupError();
 const bytes=Buffer.from(secret,'base64url');
 if(bytes.length!==32||bytes.toString('base64url')!==secret)throw backupError();
 return crypto.subtle.importKey('raw',bytes,'AES-GCM',false,['encrypt','decrypt']);
}
const encryption=iv=>({name:'AES-GCM',iv,additionalData:header});

export async function captureLedgerBackup({db,storage,secret,now=new Date()}){
 const key=await keyFor(secret);
 const createdAt=now.toISOString(),day=dayFormatter.format(now);
 // The mailbox coordinator serializes this capture with its ledger writers and alarms.
 const {checkpoint,summary}=db.transaction(()=>{
  const checkpoint=exportCheckpoint(db,{liveDay:day});
  const summary=checkCheckpoint(db,checkpoint.id,{liveDay:day});
  return {checkpoint,summary};
 });
 const queue=await readMailboxQueue(storage);
 const plaintext=Buffer.from(JSON.stringify({createdAt,day,checkpoint,summary,queue,queueHash:mailboxQueueHash(queue)}));
 if(plaintext.length>limit)throw backupError();
 const iv=randomBytes(12);
 const encrypted=await crypto.subtle.encrypt(encryption(iv),key,plaintext);
 return Buffer.concat([header,iv,Buffer.from(encrypted)]);
}

async function openLedgerBackup(bytes,secret){
 if(bytes.length<header.length+29||bytes.length>limit+header.length+28||
    !Buffer.from(bytes.subarray(0,header.length)).equals(header))throw backupError();
 const key=await keyFor(secret),offset=header.length+12;
 const plain=await crypto.subtle.decrypt(encryption(bytes.subarray(header.length,offset)),key,bytes.subarray(offset));
 const snapshot=JSON.parse(Buffer.from(plain).toString('utf8'));
 const date=new Date(snapshot.createdAt);
 if(!Number.isFinite(date.valueOf())||dayFormatter.format(date)!==snapshot.day||!Array.isArray(snapshot.queue)||
    mailboxQueueHash(snapshot.queue)!==snapshot.queueHash||snapshot.summary?.id!==snapshot.checkpoint?.id)throw backupError();
 return snapshot;
}

export async function restoreLedgerBackup({db,bytes,secret}){
 // This function is used only by the offline verifier. Production exposes no restore route.
 if(db.get("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('ol_import','ledger_queue')"))throw backupError();
 const snapshot=await openLedgerBackup(bytes,secret);
 const actual=restoreCheckpoint(db,snapshot.checkpoint,{liveDay:snapshot.day});
 if(JSON.stringify(actual)!==JSON.stringify(snapshot.summary))throw backupError();
 const queue=createSharedLedgerQueue(db);
 queue.restore(snapshot.queue);
 if(mailboxQueueHash(await readMailboxQueue(queue))!==snapshot.queueHash)throw backupError();
 if(db.get('PRAGMA integrity_check')?.integrity_check!=='ok')throw backupError();
 return {createdAt:snapshot.createdAt,records:actual.records,relationships:actual.links,journal:actual.journal,
  balances:actual.unpaid,receipts:actual.receipts,queueEntries:snapshot.queue.length};
}

export async function storeLedgerBackup({db,storage,bucket,secret,scheduledTime,now=new Date()}){
 if(!bucket||!Number.isSafeInteger(scheduledTime)||now.valueOf()-scheduledTime>=3600000||scheduledTime>now.valueOf()+60000)throw backupError();
 const slot=new Date(scheduledTime).toISOString().slice(0,10);
 if(now.toISOString().slice(0,10)!==slot)throw backupError();
 const name=prefix+slot+'.cdesk';
 let object=await bucket.get(name),reused=!!object;
 if(!object){
  const bytes=await captureLedgerBackup({db,storage,secret,now});
  try{
   reused=!await bucket.put(name,bytes,{onlyIf:{etagDoesNotMatch:'*'},sha256:digest(bytes),
    customMetadata:{sha256:digest(bytes)},httpMetadata:{contentType:'application/octet-stream',cacheControl:'private, no-store'}});
  }catch(error){
   if(!await bucket.head(name))throw error;
   reused=true;
  }
  object=await bucket.get(name);
 }
 if(!object||object.size>limit+header.length+28)throw backupError();
 const bytes=Buffer.from(await object.arrayBuffer());
 if(bytes.length!==object.size||digest(bytes)!==object.customMetadata?.sha256)throw backupError();
 const snapshot=await openLedgerBackup(bytes,secret);
 if(snapshot.createdAt.slice(0,10)!==slot)throw backupError();
 return {slot,reused,records:snapshot.summary.records,relationships:snapshot.summary.links};
}
