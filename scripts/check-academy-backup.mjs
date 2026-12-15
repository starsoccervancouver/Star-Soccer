// Verify a local encrypted file in a new memory-only database. No deployment,
// network client, staff session, persisted plaintext or credentials in output.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFile,stat} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import config from '../private-attendance/club-config.json' with {type:'json'};
import {validateClubConfig} from '../private-attendance/club-config.mjs';
import {deploymentIdentity} from '../private-attendance/deployment-config.mjs';
import {restoreHandler} from '../private-attendance/native-backup.mjs';

export async function verifyArchive({club,env,bytes}) {
  club=validateClubConfig(club);
  if(!env.CLUB_ID || !env.COACH_ORIGIN || !env.COACH_OWNER_EMAIL || !env.COACH_OWNER_NAME)
    throw Error('INCOMPLETE_IDENTITY');
  const identity={...deploymentIdentity(env),clubId:env.CLUB_ID,clubSite:club.siteUrl,timeZone:club.timeZone};
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    const store={
      all:(sql,...params)=>db.prepare(sql).all(...params),
      get:(sql,...params)=>db.prepare(sql).get(...params),
      run:(sql,...params)=>params.length?db.prepare(sql).run(...params):db.exec(sql),
      transaction(fn) {
        db.exec('BEGIN IMMEDIATE');
        try { const result=fn(); db.exec('COMMIT'); return result; }
        catch(error) { db.exec('ROLLBACK'); throw error; }
      }
    };
    const install=restoreHandler({store,identity,club,checkSetup:()=>{},env:{
      ACADEMY_BACKUP_KEY:env.ACADEMY_BACKUP_KEY,RESTORE_SHA256:sha256,RESTORE_UNTIL:String(Date.now()+300000)
    }});
    const response=await install(new Request(identity.origin+'/workspace/api/recovery/restore',{
      method:'POST',headers:{origin:identity.origin,'Content-Type':'application/octet-stream'},body:bytes
    }));
    if(!response.ok || !(await response.json()).restored || store.get('PRAGMA integrity_check').integrity_check!=='ok')
      throw Error('ARCHIVE_CHECK_FAILED');
    const row=store.get('SELECT digest,created FROM academy_restore_receipt');
    if(row.digest!==sha256)throw Error('ARCHIVE_CHECK_FAILED');
    const n=table=>store.get('SELECT COUNT(*) AS n FROM '+table).n;
    const mailbox=!!store.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='camp_confirmation_jobs'");
    return {sha256,createdAt:row.created,counts:{
      staff:n('coach_users'),assignments:n('coach_assignments'),sessions:n('ol_record'),families:n('camp_families'),
      players:n('camp_players'),bookings:n('camp_bookings'),bookedDates:n('camp_roster'),
      guests:n('desk_extra_seats'),activeSeats:n('academy_active_seats'),
      attendance:n('desk_attendance'),payments:n('booking_payments'),voids:n('booking_payment_voids'),
      drafts:mailbox?n('camp_confirmation_drafts'):0,
      pendingConfirmations:mailbox?n("camp_confirmation_jobs WHERE status='pending'"):0
    }};
  } finally { db.close(); }
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const file=process.argv[2];
    if(!file||process.argv.length!==3 || !(await stat(file)).isFile() || (await stat(file)).size>4*1024*1024)
      throw Error('INVALID_FILE');
    console.log(JSON.stringify(await verifyArchive({club:config,env:process.env,bytes:await readFile(file)}),null,2));
  } catch {
    console.error('Backup check failed. Check the file, academy settings, version and private backup key. No records were installed.');
    process.exitCode=1;
  }
}
