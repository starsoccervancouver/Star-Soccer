import {readFile,stat} from 'node:fs/promises';
import {openStore} from '../private-attendance/sqlite-store.mjs';
import {restoreLedgerBackup} from '../private-attendance/ledger-backup.mjs';

const file=process.argv[2],secret=process.env.NATIVE_LEDGER_BACKUP_KEY;
if(!file||!secret||process.argv.length!==3){
 console.error('Provide a private encrypted archive path and NATIVE_LEDGER_BACKUP_KEY.');
 process.exitCode=1;
}else{
 const db=openStore();
 try{
  if((await stat(file)).size>17*1024*1024)throw Error('Archive is too large');
  const summary=await restoreLedgerBackup({db,bytes:await readFile(file),secret});
  console.log(JSON.stringify({verified:true,...summary}));
 }catch{
  console.error('Could not verify the encrypted archive in isolated SQLite.');
  process.exitCode=1;
 }finally{
  db.close();
 }
}
