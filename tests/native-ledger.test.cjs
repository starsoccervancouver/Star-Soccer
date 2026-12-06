const test=require('node:test'),assert=require('node:assert/strict');
test('transactional import, source evidence, payment splits, access, and replay',async()=>{
 const {openStore}=await import('../private-attendance/sqlite-store.mjs');
 const {importSnapshot,ledgerQuery,nativeId}=await import('../private-attendance/native-ledger.mjs');
 const db=openStore(),base='fixture',owner={role:'owner'},day='2026-12-06';
 const field=(id,type='singleLineText',config)=>({id,name:id,type,config});
 const row=(id,values)=>({id,createdTime:day,cellValuesByFieldId:{Name:id,...values}});
 const table=(id,fields,records)=>({name:id,id,primaryFieldId:'Name',fields:[field('Name'),...fields],expected:records.length,records});
 const link=(name,linkedTableId)=>field(name,'multipleRecordLinks',{linkedTableId});
 const snapshot={base,checked:day,tables:[table('Players',[],[row('child',{})]),
 table('Payments',[field('Amount CAD','currency'),field('Verification')],[row('p',{'Amount CAD':100,Verification:'Verified'}),row('unknown',{}),row('zero',{'Amount CAD':0})]),
 table('Bookings',[link('Player','Players')],[1,2,3,4].map(i=>row('b'+i,{Player:['child']}))),
 table('Payment Allocations',[link('Payment','Payments'),link('Booking','Bookings'),field('Amount CAD','currency')],[1,2,3,4].map(i=>row('a'+i,{Payment:['p'],Booking:['b'+i],'Amount CAD':25}))) ]};
 const broken=structuredClone(snapshot);broken.tables.at(-1).expected++;
 assert.throws(()=>importSnapshot(db,broken),/Incomplete/);
 assert.equal(db.get('select count(*) n from ol_record').n,0);
 assert.equal(importSnapshot(db,snapshot).replay,false);assert.equal(importSnapshot(db,snapshot).replay,true);
 assert.equal(db.get('select sum(cents) n from ol_money join ol_record on record=id where kind=?','Payment Allocations').n,10000);
 const query=(id)=>({view:'record',id:nativeId(base,'Payments',id)});
 assert.equal(ledgerQuery(db,owner,query('zero'),day).money[0].cents,0);
 assert.equal(ledgerQuery(db,owner,query('unknown'),day).money[0].cents,null);
 assert.throws(()=>ledgerQuery(db,{role:'coach'},query('p'),day),/OWNER_ONLY/);
 const detail=ledgerQuery(db,owner,{view:'record',id:nativeId(base,'Players','child')},day);
 assert.equal(detail.items.filter(x=>x.kind==='Bookings').length,4);assert.ok(detail.items.some(x=>x.kind==='Payments'));
 assert.throws(()=>ledgerQuery(db,owner,{view:'list',kind:'Payments',after:'-1'},day));
 db.close();
});
