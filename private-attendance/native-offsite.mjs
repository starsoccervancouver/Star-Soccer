// Independent academy only. An operator provides the private R2 binding and
// pins it to this installation before the first scheduled invocation.
import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';
import {academyIdentity} from './native-starter.mjs';
import {createBackup,decodeBackup,validBackupKey} from './native-backup.mjs';

export const backupCron='17 * * * *';
export const backupRoute='/__academy/backup';
const hour=3600000;
const failed=()=>{throw Error('OFFSITE_BACKUP_FAILED');};
const sha256=value=>createHash('sha256').update(value).digest('hex');
const prefix=base=>'snapshots/v1/'+base.slice(7)+'/';
const archiveName=(base,slot)=>prefix(base)+new Date(slot).toISOString().slice(0,13)+'Z.cdesk';

async function checkedBucket(env,base) {
  const bucket=env.ACADEMY_BACKUPS;
  const marker=await bucket.get('academy-binding-v1');
  // Never auto-claim an unmarked destination or silently cross club boundaries.
  if(!marker || marker.size!==base.length || await marker.text()!==base)failed();
  return bucket;
}

async function readObject(object) {
  if(!Number.isSafeInteger(object?.size) || object.size<=35 || object.size>4*1024*1024)failed();
  const bytes=Buffer.from(await object.arrayBuffer());
  const digest=sha256(bytes);
  if(bytes.length!==object.size || digest!==object.customMetadata?.sha256)failed();
  return {bytes,digest};
}

// Only the locked recovery environment calls this. The restore handler applies
// the independently supplied file digest and the normal encrypted import checks.
export async function readOffsiteArchive(env,identity) {
  const base=academyIdentity(identity),name=env.RESTORE_OBJECT;
  if(typeof name!=='string' || !name.startsWith(prefix(base)) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}Z\.cdesk$/.test(name.slice(prefix(base).length)))failed();
  const bucket=await checkedBucket(env,base);
  const {bytes}=await readObject(await bucket.get(name));
  return bytes;
}

export function offsiteBackups({store,identity,env}) {
  const base=academyIdentity(identity);
  const enabled=env.OFFSITE_BACKUPS==='hourly';
  const configured=enabled && validBackupKey(env.ACADEMY_BACKUP_KEY) && env.ACADEMY_BACKUP_KEY!==env.COOKIE_KEY &&
    typeof env.ACADEMY_BACKUPS?.get==='function' && typeof env.ACADEMY_BACKUPS?.put==='function';
  const current=()=>store.get('SELECT * FROM academy_backup_status WHERE id=1');
  if(enabled){
    store.run(`CREATE TABLE IF NOT EXISTS academy_backup_status(
      id INTEGER PRIMARY KEY CHECK(id=1), enabled_at INTEGER NOT NULL, slot INTEGER,
      attempted INTEGER, verified INTEGER, digest TEXT, failed INTEGER NOT NULL DEFAULT 0)`);
    if(!current())store.run('INSERT INTO academy_backup_status(id,enabled_at) VALUES(1,?)',Date.now());
  }

  function status(){
    const row=enabled?current():null;
    const iso=ms=>Number.isSafeInteger(ms)?new Date(ms).toISOString():null;
    let state='disabled';
    if(enabled && configured){
      const overdue=Date.now()-(row.verified??row.enabled_at)>2*hour;
      state=row.failed?'failed':overdue?'late':row.verified?'verified':'waiting';
    }else if(env.OFFSITE_BACKUPS!==undefined && env.OFFSITE_BACKUPS!=='disabled')state='configuration';
    return {state,verifiedAt:iso(row?.verified),attemptedAt:iso(row?.attempted)};
  }

  async function save(slot){
    const before=current();
    if(before.slot!==null && before.slot>slot)failed();
    if(!store.get('SELECT 1 FROM staff_passkeys WHERE email=? LIMIT 1',identity.ownerEmail))failed();
    const bucket=await checkedBucket(env,base);
    const name=archiveName(base,slot);
    // A lost response may mean the write already succeeded. Read that object
    // before capturing another copy. Never modify or delete an existing point.
    let object=await bucket.get(name),expected;
    if(!object){
      const captured=Date.now();
      // Delayed jobs may verify an existing object, never backdate a file.
      if(before.slot===slot || captured<slot || captured>=slot+hour)failed();
      const bytes=await createBackup({store,key:env.ACADEMY_BACKUP_KEY,createdAt:new Date(captured).toISOString()});
      const digest=sha256(bytes);
      const options={
        onlyIf:{etagDoesNotMatch:'*'},sha256:digest,
        httpMetadata:{contentType:'application/octet-stream',cacheControl:'private, no-store'},
        customMetadata:{sha256:digest}
      };
      // A connection may be lost either side of a successful write. Look up
      // the file first, then retry at most once using the same ciphertext.
      for(let attempt=0;attempt<2;attempt++){
        try {
          const inserted=await bucket.put(name,bytes,options);
          if(inserted)expected=digest;
        }catch{
          object=await bucket.get(name);
          if(object)break;
          if(attempt===0)continue;
          failed();
        }
        object=await bucket.get(name);
        break;
      }
    }
    // Do not advance the owner-facing time on a successful PUT alone. An
    // interrupted or corrupt round trip leaves the last good point visible.
    const {bytes,digest}=await readObject(object);
    if(expected && expected!==digest)failed();
    const saved=await decodeBackup(bytes,env.ACADEMY_BACKUP_KEY,base);
    const captured=Date.parse(saved.createdAt);
    if(captured<slot || captured>=slot+hour || captured>Date.now()+60000)failed();
    const latest=current();
    if(latest.slot!==null && latest.slot>slot)return;
    if(latest.slot===slot){
      if(latest.digest!==digest)failed();
      if(!latest.failed)return;
    }
    store.run('UPDATE academy_backup_status SET slot=?,attempted=?,verified=?,digest=?,failed=0 WHERE id=1',
      slot,Date.now(),captured,digest);
  }

  // Same-hour duplicates can arrive before the first R2 request finishes.
  // Coalesce them within the object. The conditional PUT also guards restarts.
  const pending=new Map();
  async function run(scheduledTime){
    const now=Date.now();
    if(!configured || !Number.isSafeInteger(scheduledTime) || scheduledTime>now+60000 || now-scheduledTime>=hour)failed();
    const slot=Math.floor(scheduledTime/hour)*hour;
    if(pending.has(slot))return pending.get(slot);
    const job=save(slot).catch(()=>{
      const latest=current();
      if(latest.slot===null || latest.slot<=slot)
        store.run('UPDATE academy_backup_status SET failed=1,attempted=? WHERE id=1',Date.now());
      failed();
    }).finally(()=>pending.delete(slot));
    pending.set(slot,job);
    return job;
  }
  return {run,status};
}
