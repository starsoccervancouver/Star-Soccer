// Run locally in a private directory outside every checkout. No network or external writes.
import {readFileSync, lstatSync, existsSync, realpathSync} from 'node:fs';
import {resolve, dirname, relative, isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openStore} from '../private-attendance/sqlite-store.mjs';
import {importSnapshot,nativeId,canonical} from '../private-attendance/native-ledger.mjs';

const [folder,file='ledger.sqlite']=process.argv.slice(2);
if(!folder || !/^[a-z0-9-]+\.sqlite$/i.test(file))throw Error('Usage: node scripts/stage-native-ledger.mjs PRIVATE_FOLDER [name.sqlite]');
const root=realpathSync(folder),repo=realpathSync(fileURLToPath(new URL('../',import.meta.url)));
const rel=relative(repo,root);
if(!rel || !(rel.startsWith('..')||isAbsolute(rel)))throw Error('Private folder must be outside the repository');
for(let p=root;;p=dirname(p)){if(existsSync(resolve(p,'.git')))throw Error('Use a private non-Git directory');if(dirname(p)===p)break;}
const read=name=>JSON.parse(readFileSync(resolve(root,name),'utf8'));
const snapshot=read('manifest.json');
for(const t of snapshot.tables){
  if(!/^tbl[A-Za-z0-9]+$/.test(t.id))throw Error('Invalid table identifier');
  t.records=read(t.id+'.json');
}
const target=resolve(root,file);
if(existsSync(target)&&(!lstatSync(target).isFile()||realpathSync(target)!==target))throw Error('Use a regular private database file');
const db=openStore(target);
try{
  const result=importSnapshot(db,snapshot);
  let evidence=0,links=0,money=0;
  for(const t of snapshot.tables){
    if(db.get('SELECT count(*) n FROM ol_record WHERE kind=?',t.name).n!==t.expected)throw Error('Count difference');
    for(const r of t.records){
      const id=nativeId(snapshot.base,t.id,r.id);
      const saved=db.get('SELECT created,evidence FROM ol_record WHERE id=?',id);
      if(saved.created!==r.createdTime||canonical(JSON.parse(saved.evidence))!==canonical(r.cellValuesByFieldId))throw Error('Evidence difference');
      evidence++;
      for(const f of t.fields){
        const v=r.cellValuesByFieldId[f.id];
        if(f.type==='multipleRecordLinks'){
          const expected=(v||[]).map(x=>nativeId(snapshot.base,f.config.linkedTableId,x.id||x)).sort();
          const actual=db.all('SELECT target FROM ol_link WHERE origin=? AND field=? ORDER BY target',id,f.name).map(x=>x.target);
          if(canonical(expected)!==canonical(actual))throw Error('Link difference');links+=actual.length;
        }
        if(f.type==='currency'||/\bCAD\b/.test(f.name)&&['rollup','formula','number'].includes(f.type)){
          const actual=db.get('SELECT cents FROM ol_money WHERE record=? AND field=?',id,f.name);
          if(!actual||actual.cents!==(typeof v==='number'?Math.round(v*100):null))throw Error('Money difference');money++;
        }
      }
    }
  }
  const verifiedSplits=db.all(`SELECT p.id, m.cents, COUNT(DISTINCT bl.target) AS bookings,SUM(applied.cents) AS allocated
    FROM ol_record p JOIN ol_money m ON m.record=p.id AND m.field='Verified signed CAD'
    JOIN ol_link pl ON pl.target=p.id AND pl.field='Payment' JOIN ol_record a ON a.id=pl.origin AND a.kind='Payment Allocations' AND a.status='Verified allocation'
    JOIN ol_link bl ON bl.origin=a.id AND bl.field='Booking' JOIN ol_record b ON b.id=bl.target AND b.kind='Bookings'
    JOIN ol_money applied ON applied.record=a.id AND applied.field='Applied CAD' AND applied.cents>0
    WHERE p.kind='Payments' AND p.status='Verified' AND m.cents>0 GROUP BY p.id HAVING COUNT(DISTINCT b.id)=4 AND SUM(applied.cents)=m.cents`);
  const report={...result,tables:snapshot.tables.length,evidence,links,money,integrity:db.get('PRAGMA integrity_check').integrity_check,
    checks:db.all('SELECT reason,COUNT(*) AS count FROM ol_issue GROUP BY reason ORDER BY reason'),
    totals:db.all("SELECT kind,field,COUNT(cents) AS known,COUNT(*)-COUNT(cents) AS unknown,SUM(cents) AS cents FROM ol_money JOIN ol_record ON ol_record.id=record GROUP BY kind,field ORDER BY kind,field"),
    verifiedFourBookingPayments:verifiedSplits.length};
  console.log(JSON.stringify(report,null,2));
}finally{db.close();}
