// Rehearse recovery against a fresh, separate local backup. The imported source stays read-only.
import {DatabaseSync} from 'node:sqlite';
import {join,dirname,resolve} from 'node:path';
import {existsSync,realpathSync,copyFileSync,constants} from 'node:fs';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {openStore} from '../private-attendance/sqlite-store.mjs';
import {ledgerQuery} from '../private-attendance/native-ledger.mjs';
import {correctAttendance,stageIntake} from '../private-attendance/native-ledger-commands.mjs';
const file=realpathSync(process.argv[2]),dir=dirname(file);
for(let p=dir;;p=dirname(p)){if(existsSync(resolve(p,'.git')))throw Error('Use a private non-Git directory');if(dirname(p)===p)break;}
const suffix=randomUUID(),backup=join(dir,'backup-'+suffix+'.sqlite'),target=join(dir,'restored-'+suffix+'.sqlite');
const source=new DatabaseSync(file,{readOnly:true});
try{source.prepare('VACUUM INTO ?').run(backup);}finally{source.close();}
copyFileSync(backup,target,constants.COPYFILE_EXCL);
const original=new DatabaseSync(file,{readOnly:true}),db=openStore(target);
try{
 for(const {name} of original.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'ol_*' ORDER BY name").all()){
  if(!/^ol_[a-z_]+$/.test(name))throw Error('Unexpected table');
  const sourceRows=JSON.stringify(original.prepare('SELECT * FROM '+name+' ORDER BY rowid').all());
  const recoveredRows=JSON.stringify(db.all('SELECT * FROM '+name+' ORDER BY rowid'));
  if(sourceRows!==recoveredRows)throw Error('Restore difference in '+name);
 }
 assert.equal(db.get('PRAGMA integrity_check').integrity_check,'ok');
 assert.equal(db.all('PRAGMA foreign_key_check').length,0);
 const time=Date.now(),day=new Date(time).toISOString(),secret=randomBytes(32).toString('hex');
 const body=JSON.stringify({messageId:'rehearsal-'+suffix,receivedAt:day,subject:'Synthetic recovery rehearsal',registrationKind:'weekly'});
 const send=()=>stageIntake(new Request('https://native-ledger.internal/v1/intake',{method:'POST',headers:{'Content-Type':'application/json','X-Ledger-Time':String(time),'X-Ledger-Signature':createHmac('sha256',secret).update('intake-v1\n'+time+'\n'+body).digest('hex')},body}),db,secret,time);
 assert.equal((await send()).status,201);assert.equal((await send()).status,200);
 const attendance=db.get("SELECT id,status FROM ol_record WHERE kind='Attendance' AND status IN ('Present','Absent','Not marked') LIMIT 1");
 let corrected=false;
 if(attendance){
  const owner={role:'owner',email:'rehearsal@example.invalid'};
  const command={id:attendance.id,key:suffix,expected:attendance.status,mark:attendance.status==='Absent'?'Present':'Absent'};
  assert.equal(correctAttendance(db,owner,command).replay,false);assert.equal(correctAttendance(db,owner,command).replay,true);
  assert.equal(ledgerQuery(db,owner,{view:'record',id:attendance.id},day).record.status,command.mark);corrected=true;
 }
 assert.throws(()=>ledgerQuery(db,{role:'coach'},{view:'list',kind:'Payments'},day),/OWNER_ONLY/);
 assert.equal(original.prepare('SELECT COUNT(*) n FROM ol_event').get().n+1+Number(corrected),db.get('SELECT COUNT(*) n FROM ol_event').n);
 console.log(JSON.stringify({backup,restoredTrial:target,integrity:'ok',allTablesCompared:true,intakeReplay:true,attendanceCorrection:corrected,coachDenied:true}));
}finally{db.close();original.close();}
